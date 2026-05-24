import {GraphQLError} from 'graphql'
import {sql} from 'kysely'
import {activeEmbeddingModelId} from '../../../embedder/activeEmbeddingModel'
import {getEmbeddingsPagesTableName} from '../../../embedder/getEmbeddingsTableName'
import {getTSV} from '../../../embedder/getSupportedLanguages'
import {inferLanguage} from '../../../embedder/inferLanguage'
import {getVectorStore, matchAny, rangeDate} from '../../../embedder/vectorStore/getVectorStore'
import {CipherId} from '../../utils/CipherId'
import getKysely from '../getKysely'
import {mergeRRF, takeBestBy} from './rrfVectorSearchHelpers'

interface Params {
  query: string
  queryVector: Float32Array
  alpha: number
  k: number
  first: number
  after: {
    afterIds: (number | string)[]
    maxScore: number
  } | null
  dateRange: {
    startAt: Date
    endAt: Date
    dateField: 'createdAt' | 'updatedAt'
  } | null
  teamIds: [string, ...string[]] | undefined
  viewerId: string
}

type PageSearchRow = {
  id: number
  pageId: number
  chunkNumber: number | null
  embedText: string
}

type PageVectorPayload = {
  pageId: number
  pageUpdatedAt: string
  chunkNumber: number | null
}

const SNIPPET_OPTIONS =
  'StartSel=<b>, StopSel=</b>, MaxWords=35, MaxFragments=10, FragmentDelimiter=$!$'
const MIN_RRF_SCORE = 0.004

export const getPagesByRRF = async (params: Params) => {
  const {query, queryVector, first, after, dateRange, teamIds, alpha, k, viewerId} = params
  const pg = getKysely() as any
  const tableName = getEmbeddingsPagesTableName(activeEmbeddingModelId)
  if (!tableName) {
    throw new GraphQLError('No embeddings pages table found')
  }
  const language = inferLanguage(query) || 'en'
  const tsvLanguage = getTSV(language) || 'english'
  const webQuery = sql<string>`websearch_to_tsquery(${tsvLanguage}, ${query})`

  const keywordRows = (await pg
    .selectFrom('PageAccess')
    .where('PageAccess.userId', '=', viewerId)
    .innerJoin('Page', 'Page.id', 'PageAccess.pageId')
    .where('Page.deletedAt', 'is', null)
    .innerJoin(tableName, 'PageAccess.pageId', `${tableName}.pageId`)
    .$if(!!dateRange, (qb: any) =>
      qb.where((eb: any) => eb.between(dateRange!.dateField, dateRange!.startAt, dateRange!.endAt))
    )
    .$if(!!teamIds, (qb: any) =>
      qb
        .innerJoin('PageTeamAccess', 'PageTeamAccess.pageId', `${tableName}.pageId`)
        .where('PageTeamAccess.teamId', 'in', teamIds!)
    )
    .$if(!!after, (qb: any) =>
      qb.where(`${tableName}.pageId`, 'not in', after!.afterIds as number[])
    )
    .where(sql<boolean>`${sql.ref(`${tableName}.tsv`)} @@ ${webQuery}`)
    .select([
      `${tableName}.id as id`,
      `${tableName}.pageId as pageId`,
      `${tableName}.chunkNumber as chunkNumber`,
      `${tableName}.embedText as embedText`
    ])
    .select(
      sql<number>`ts_rank_cd(${sql.ref(`${tableName}.tsv`)}, ${webQuery}, 8)`.as('k_similarity')
    )
    .orderBy('k_similarity', 'desc')
    .limit(first + 100)
    .execute()) as (PageSearchRow & {k_similarity: number})[]

  const vectorFilter = {
    must_not: after ? [matchAny('pageId', after.afterIds as number[])] : undefined
  } as Record<string, unknown>
  if (dateRange?.dateField === 'updatedAt') {
    vectorFilter.must = [rangeDate('pageUpdatedAt', dateRange.startAt, dateRange.endAt)]
  }

  const vectorResults = await getVectorStore().search<PageVectorPayload>(tableName, {
    vector: queryVector,
    limit: Math.max(first * 20, first + 100),
    filter: vectorFilter
  })
  const vectorIds = vectorResults.map(({id}) => Number(id)).filter(Number.isFinite)
  const vectorScoresById = new Map(vectorResults.map(({id, score}) => [Number(id), score]))
  const vectorRows = vectorIds.length
    ? ((
        (await pg
          .selectFrom('PageAccess')
          .where('PageAccess.userId', '=', viewerId)
          .innerJoin('Page', 'Page.id', 'PageAccess.pageId')
          .where('Page.deletedAt', 'is', null)
          .innerJoin(tableName, 'PageAccess.pageId', `${tableName}.pageId`)
          .where(`${tableName}.id`, 'in', vectorIds)
          .$if(!!dateRange, (qb: any) =>
            qb.where((eb: any) =>
              eb.between(dateRange!.dateField, dateRange!.startAt, dateRange!.endAt)
            )
          )
          .$if(!!teamIds, (qb: any) =>
            qb
              .innerJoin('PageTeamAccess', 'PageTeamAccess.pageId', `${tableName}.pageId`)
              .where('PageTeamAccess.teamId', 'in', teamIds!)
          )
          .select([
            `${tableName}.id as id`,
            `${tableName}.pageId as pageId`,
            `${tableName}.chunkNumber as chunkNumber`,
            `${tableName}.embedText as embedText`
          ])
          .execute()) as PageSearchRow[]
      ).map((row) => ({
        ...row,
        v_similarity: vectorScoresById.get(row.id) || 0
      })) as (PageSearchRow & {v_similarity: number})[])
    : []

  const mergedRows = mergeRRF(keywordRows, vectorRows, alpha, k).filter(
    ({score}) => score > MIN_RRF_SCORE
  )
  const results = takeBestBy(mergedRows, ({pageId}) => pageId).slice(0, first)
  const resultIds = results.map(({id}) => id)
  const snippetRows = resultIds.length
    ? ((await pg
        .selectFrom(tableName)
        .innerJoin('Page', 'Page.id', `${tableName}.pageId`)
        .where(`${tableName}.id`, 'in', resultIds)
        .select(`${tableName}.id as id`)
        .select(
          sql<string>`ts_headline(${tsvLanguage}, COALESCE(${sql.ref(
            'Page.plaintextContent'
          )}, ''), ${webQuery}, ${SNIPPET_OPTIONS})`.as('snippet')
        )
        .execute()) as {id: number; snippet: string | null}[])
    : []
  const snippetsById = new Map(snippetRows.map(({id, snippet}) => [id, snippet]))

  return {
    pageInfo: {
      hasNextPage: results.length > 0,
      hasPreviousPage: false,
      endCursor: btoa(
        JSON.stringify({
          codes: results
            .filter((r) => r.k_similarity && r.v_similarity)
            .map((r) => CipherId.encrypt(r.pageId))
            .join(','),
          maxScore: results.at(-1)?.score ?? 1
        })
      ),
      startCursor: ''
    },
    edges: results.map((result) => ({
      nodeTypeName: 'page' as const,
      nodeId: result.pageId,
      score: {
        keyword: result.k_similarity || 0,
        vector: result.v_similarity || 0,
        vectorRank: result.v_rank,
        keywordRank: result.k_rank,
        combined: result.score
      },
      snippets: snippetsById.get(result.id)?.split('$!$') ?? []
    }))
  }
}
