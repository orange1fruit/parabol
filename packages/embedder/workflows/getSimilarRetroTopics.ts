import getKysely from 'parabol-server/postgres/getKysely'
import getModelManager from '../ai_models/ModelManager'
import type {ModelId} from '../ai_models/modelIdDefinitions'
import type {JobQueueStepRun, ParentJob} from '../custom'
import {getEmbeddingsTableName} from '../getEmbeddingsTableName'
import {createEmbeddingTextFrom} from '../indexing/createEmbeddingTextFrom'
import {getVectorStore, matchValue} from '../vectorStore/getVectorStore'
import type {rerankRetroTopics} from './rerankRetroTopics'

export const getSimilarRetroTopics: JobQueueStepRun<
  {
    embeddingsMetadataId: number
    modelId: ModelId
  },
  ParentJob<typeof rerankRetroTopics>
> = async (context) => {
  const {data, dataLoader} = context
  const {embeddingsMetadataId, modelId} = data
  const MAX_CANDIDATES = 10
  const SIMILARITY_THRESHOLD = 0.67
  const pg = getKysely()
  const metadata = (await dataLoader
    .get('embeddingsMetadata')
    .loadNonNull(embeddingsMetadataId)) as any
  const {teamId, refId: discussionId} = metadata
  const discussion = (await dataLoader.get('discussions').loadNonNull(discussionId)) as any
  const {meetingId} = discussion
  const tableName = getEmbeddingsTableName(modelId)
  const pgTableName = tableName as any
  const embeddingModel = getModelManager().getEmbedder(modelId)
  const fullText =
    metadata.fullText || (await createEmbeddingTextFrom(metadata, dataLoader, true)).body
  const chunks = await embeddingModel.chunkText(fullText)
  if (chunks instanceof Error) return false
  const embeddingVector = await embeddingModel.getEmbedding(chunks[0]!)
  if (embeddingVector instanceof Error) return false
  const vectorResults = await getVectorStore().search<{
    embeddingsMetadataId: number
  }>(tableName, {
    vector: embeddingVector,
    limit: MAX_CANDIDATES * 5,
    scoreThreshold: SIMILARITY_THRESHOLD,
    filter: {
      must: [
        matchValue('teamId', teamId),
        matchValue('objectType', 'retrospectiveDiscussionTopic')
      ],
      must_not: [matchValue('embeddingsMetadataId', embeddingsMetadataId)]
    }
  })
  const candidateMetadataIds = [
    ...new Set(vectorResults.map(({payload}) => payload.embeddingsMetadataId).filter(Boolean))
  ]
  if (candidateMetadataIds.length === 0) return false
  const allowedMetadataRows = await pg
    .selectFrom('EmbeddingsMetadata')
    .innerJoin('Discussion', 'Discussion.id', 'EmbeddingsMetadata.refId')
    .select('EmbeddingsMetadata.id')
    .where('EmbeddingsMetadata.id', 'in', candidateMetadataIds)
    .where('Discussion.meetingId', '!=', meetingId)
    .execute()
  const allowedMetadataIds = new Set(allowedMetadataRows.map(({id}) => id))
  const similarEmbeddings = vectorResults
    .filter(({payload}) => allowedMetadataIds.has(payload.embeddingsMetadataId))
    .map(({id, score, payload}) => ({
      embeddingId: Number(id),
      embeddingsMetadataId: payload.embeddingsMetadataId,
      similarity: score
    }))
    .slice(0, MAX_CANDIDATES)

  const existingChunkIds = similarEmbeddings.map(({embeddingId}) => embeddingId)
  const existingChunks =
    existingChunkIds.length === 0
      ? []
      : ((await pg
          .selectFrom(pgTableName)
          .select('id' as any)
          .where('id', 'in', existingChunkIds)
          .execute()) as {id: number}[])
  const existingChunkIdSet = new Set(existingChunks.map(({id}) => id))
  const filteredSimilarEmbeddings = similarEmbeddings.filter(({embeddingId}) =>
    existingChunkIdSet.has(embeddingId)
  )
  if (filteredSimilarEmbeddings.length === 0) return false
  return {
    embeddingsMetadataId,
    modelId,
    similarEmbeddings: filteredSimilarEmbeddings
  }
}
