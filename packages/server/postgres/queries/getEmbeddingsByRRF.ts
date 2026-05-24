import {GraphQLError} from 'graphql'
import {sql} from 'kysely'
import {activeEmbeddingModelId} from '../../../embedder/activeEmbeddingModel'
import {getEmbeddingsTableName} from '../../../embedder/getEmbeddingsTableName'
import {getTSV} from '../../../embedder/getSupportedLanguages'
import {inferLanguage} from '../../../embedder/inferLanguage'
import {
  getVectorStore,
  matchAny,
  matchValue,
  rangeDate
} from '../../../embedder/vectorStore/getVectorStore'
import type {SearchTypeEnum} from '../../graphql/public/resolverTypes'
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
  teamIds: [string, ...string[]]
  type: Exclude<SearchTypeEnum, 'page'>
}

type MetadataSearchRow = {
  id: number
  embeddingsMetadataId: number
  chunkNumber: number | null
  refId: string
  embedText: string | null
  fullText: string | null
}

type MetadataVectorPayload = {
  embeddingsMetadataId: number
  objectType: string
  teamId: string
  refId: string
  refUpdatedAt: string
  chunkNumber: number | null
}

const SNIPPET_OPTIONS =
  'StartSel=<b>, StopSel=</b>, MaxWords=35, MaxFragments=10, FragmentDelimiter=$!$'
const MIN_RRF_SCORE = 0.004

export const getEmbeddingsByRRF = async (params: Params) => {
  const {query, queryVector, first, after, dateRange, teamIds, alpha, k, type} = params
  const pg = getKysely() as any
  const tableName = getEmbeddingsTableName(activeEmbeddingModelId)
  if (!tableName) {
    throw new GraphQLError('No embeddings table found')
  }
  const language = inferLanguage(query) || 'en'
  const tsvLanguage = getTSV(language) || 'english'
  const webQuery = sql<string>`websearch_to_tsquery(${tsvLanguage}, ${query})`

  const keywordRows = (await pg
    .selectFrom('EmbeddingsMetadata')
    .innerJoin(tableName, 'EmbeddingsMetadata.id', `${tableName}.embeddingsMetadataId`)
    .where('EmbeddingsMetadata.objectType', '=', type)
    .where('teamId', 'in', teamIds)
    .$if(!!dateRange, (qb: any) =>
      qb.where((eb: any) => eb.between('refUpdatedAt', dateRange!.startAt, dateRange!.endAt))
    )
    .$if(!!after, (qb: any) =>
      qb.where('EmbeddingsMetadata.id', 'not in', after!.afterIds as number[])
    )
    .where(sql<boolean>`${sql.ref(`${tableName}.tsv`)} @@ ${webQuery}`)
    .select([
      `${tableName}.id as id`,
      `${tableName}.embeddingsMetadataId as embeddingsMetadataId`,
      `${tableName}.chunkNumber as chunkNumber`,
      `${tableName}.embedText as embedText`,
      'EmbeddingsMetadata.refId as refId',
      'EmbeddingsMetadata.fullText as fullText'
    ])
    .select(
      sql<number>`ts_rank_cd(${sql.ref(`${tableName}.tsv`)}, ${webQuery}, 8)`.as('k_similarity')
    )
    .orderBy('k_similarity', 'desc')
    .limit(first + 100)
    .execute()) as (MetadataSearchRow & {k_similarity: number})[]

  const vectorFilter = {
    must: [matchValue('objectType', type), matchAny('teamId', teamIds)],
    must_not: after ? [matchAny('embeddingsMetadataId', after.afterIds as number[])] : undefined
  } as Record<string, unknown>
  if (dateRange) {
    ;(vectorFilter.must as unknown[]).push(
      rangeDate('refUpdatedAt', dateRange.startAt, dateRange.endAt)
    )
  }

  const vectorResults = await getVectorStore().search<MetadataVectorPayload>(tableName, {
    vector: queryVector,
    limit: first + 100,
    filter: vectorFilter
  })
  const vectorIds = vectorResults.map(({id}) => Number(id)).filter(Number.isFinite)
  const vectorScoresById = new Map(vectorResults.map(({id, score}) => [Number(id), score]))
  const vectorRows = vectorIds.length
    ? ((
        (await pg
          .selectFrom(tableName)
          .innerJoin(
            'EmbeddingsMetadata',
            'EmbeddingsMetadata.id',
            `${tableName}.embeddingsMetadataId`
          )
          .where('EmbeddingsMetadata.objectType', '=', type)
          .where('teamId', 'in', teamIds)
          .where(`${tableName}.id`, 'in', vectorIds)
          .$if(!!dateRange, (qb: any) =>
            qb.where((eb: any) => eb.between('refUpdatedAt', dateRange!.startAt, dateRange!.endAt))
          )
          .$if(!!after, (qb: any) =>
            qb.where('EmbeddingsMetadata.id', 'not in', after!.afterIds as number[])
          )
          .select([
            `${tableName}.id as id`,
            `${tableName}.embeddingsMetadataId as embeddingsMetadataId`,
            `${tableName}.chunkNumber as chunkNumber`,
            `${tableName}.embedText as embedText`,
            'EmbeddingsMetadata.refId as refId',
            'EmbeddingsMetadata.fullText as fullText'
          ])
          .execute()) as MetadataSearchRow[]
      ).map((row) => ({
        ...row,
        v_similarity: vectorScoresById.get(row.id) || 0
      })) as (MetadataSearchRow & {v_similarity: number})[])
    : []

  const mergedRows = mergeRRF(keywordRows, vectorRows, alpha, k).filter(
    ({score}) => score > MIN_RRF_SCORE
  )
  const results = takeBestBy(mergedRows, ({embeddingsMetadataId}) => embeddingsMetadataId).slice(
    0,
    first
  )
  const resultIds = results.map(({id}) => id)
  const snippetRows = resultIds.length
    ? ((await pg
        .selectFrom(tableName)
        .innerJoin(
          'EmbeddingsMetadata',
          'EmbeddingsMetadata.id',
          `${tableName}.embeddingsMetadataId`
        )
        .where(`${tableName}.id`, 'in', resultIds)
        .select(`${tableName}.id as id`)
        .select(
          sql<string>`ts_headline(${tsvLanguage}, COALESCE(${sql.ref(
            `${tableName}.embedText`
          )}, ${sql.ref('EmbeddingsMetadata.fullText')}, ''), ${webQuery}, ${SNIPPET_OPTIONS})`.as(
            'snippet'
          )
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
            .map((r) => r.embeddingsMetadataId)
            .join(','),
          maxScore: results.at(-1)?.score ?? 1
        })
      ),
      startCursor: null
    },
    edges: results.map((result) => ({
      nodeTypeName: type,
      nodeId: result.refId,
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
