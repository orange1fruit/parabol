import {sql} from 'kysely'
import getKysely from 'parabol-server/postgres/getKysely'
import getModelManager from '../ai_models/ModelManager'
import type {ModelId} from '../ai_models/modelIdDefinitions'
import type {JobQueueStepRun, ParentJob} from '../custom'
import {getTSV} from '../getSupportedLanguages'
import {createEmbeddingTextFrom, isEmbeddingOutdated} from '../indexing/createEmbeddingTextFrom'
import {JobQueueError} from '../JobQueueError'
import {getVectorStore} from '../vectorStore/getVectorStore'
import type {getSimilarRetroTopics} from './getSimilarRetroTopics'

const toPayloadDate = (date: Date | string) =>
  (date instanceof Date ? date : new Date(date)).toISOString()

export const embedMetadata: JobQueueStepRun<
  {
    embeddingsMetadataId: number
    modelId: ModelId
    forceBuildText?: boolean
  },
  ParentJob<typeof getSimilarRetroTopics>
> = async (context) => {
  const {data, dataLoader} = context
  const pg = getKysely()
  const {embeddingsMetadataId, modelId, forceBuildText} = data
  const modelManager = getModelManager()

  const metadata = (await dataLoader.get('embeddingsMetadata').load(embeddingsMetadataId)) as any

  if (!metadata) return new JobQueueError(`Invalid embeddingsMetadataId: ${embeddingsMetadataId}`)

  const updateFullText =
    !metadata.fullText ||
    !metadata.language ||
    forceBuildText ||
    (await isEmbeddingOutdated(metadata, dataLoader))

  if (updateFullText) {
    try {
      const {body: fullText, language} = await createEmbeddingTextFrom(metadata, dataLoader)
      metadata.fullText = fullText
      metadata.language = language!
      await pg
        .updateTable('EmbeddingsMetadata')
        .set({fullText, language})
        .where('id', '=', embeddingsMetadataId)
        .execute()
    } catch (e) {
      return new JobQueueError(e as Error, true, {
        forceBuildText: true
      })
    }
  }
  const {fullText, language} = metadata

  const embeddingModel = modelManager.getEmbedder(modelId)
  if (!embeddingModel) {
    return new JobQueueError(`embedding model ${modelId} not available`)
  }
  // Exit successfully, we don't want to fail the job because the language is not supported
  const tsvLanguage = getTSV(language)
  if (!language || !tsvLanguage || !embeddingModel.languages.includes(language)) {
    return new JobQueueError(
      `Embedding object: ${embeddingsMetadataId} is written in unsupported language: ${language}`
    )
  }
  const chunks = await embeddingModel.chunkText(fullText!)
  if (chunks instanceof Error) {
    return new JobQueueError(`unable to get tokens: ${chunks.message}`, true, {
      forceBuildText: true
    })
  }
  // Cannot use summarization strategy if generation model has same context length as embedding model
  // We must split the text & not tokens because BERT tokenizer is not trained for linebreaks e.g. \n\n
  const upsertedPointIds: number[] = []
  const errors = await Promise.all(
    chunks.map(async (chunk, chunkNumber) => {
      const embeddingVector = await embeddingModel.getEmbedding(chunk)
      if (embeddingVector instanceof Error) {
        return new JobQueueError(`unable to get embeddings: ${embeddingVector.message}`, true, {
          forceBuildText: true
        })
      }
      const pgTableName = embeddingModel.tableName as any
      const [chunkRow] = (await pg
        // cast to any because these types won't be available in CI
        .insertInto(pgTableName)
        .values({
          // TODO is the extra space of a null embedText really worth it?!
          embedText: chunks.length > 1 ? chunk : null,
          tsv: sql<string>`to_tsvector('${sql.raw(tsvLanguage)}', ${chunk})`,
          embeddingsMetadataId,
          chunkNumber: chunks.length > 1 ? chunkNumber : null
        })
        .onConflict((oc) =>
          oc.columns(['embeddingsMetadataId', 'chunkNumber'] as any).doUpdateSet((eb) => ({
            embedText: eb.ref('excluded.embedText'),
            tsv: eb.ref('excluded.tsv')
          }))
        )
        .returning('id' as any)
        .execute()) as {id: number}[]
      await getVectorStore().upsertPoint(embeddingModel.tableName, {
        id: chunkRow!.id,
        vector: embeddingVector,
        payload: {
          modelId,
          embeddingsMetadataId,
          objectType: metadata.objectType,
          teamId: metadata.teamId,
          refId: metadata.refId,
          refUpdatedAt: toPayloadDate(metadata.refUpdatedAt),
          chunkNumber: chunks.length > 1 ? chunkNumber : null
        }
      })
      upsertedPointIds.push(chunkRow!.id)
      return undefined
    })
  )
  const firstError = errors.find((error) => error instanceof JobQueueError)
  if (!firstError && upsertedPointIds.length > 0) {
    const pgTableName = embeddingModel.tableName as any
    const staleRows = (await pg
      .selectFrom(pgTableName)
      .select('id' as any)
      .where('embeddingsMetadataId', '=', embeddingsMetadataId)
      .where('id', 'not in', upsertedPointIds)
      .execute()) as {id: number}[]
    const stalePointIds = staleRows.map(({id}) => id)
    if (stalePointIds.length > 0) {
      await pg.deleteFrom(pgTableName).where('id', 'in', stalePointIds).execute()
      await getVectorStore().deletePoints(embeddingModel.tableName, stalePointIds)
    }
  }
  // Logger.log(`Embedded ${embeddingsMetadataId} -> ${model}`)
  return firstError || data
}
