import {QdrantClient} from '@qdrant/js-client-rest'

type PointId = number | string

export type VectorPayload = Record<string, boolean | number | string | null | undefined>

export interface VectorSearchResult<TPayload extends VectorPayload = VectorPayload> {
  id: PointId
  score: number
  payload: TPayload
}

export interface VectorStore {
  ensureCollection(collectionName: string, dimensions: number): Promise<void>
  upsertPoint(
    collectionName: string,
    point: {
      id: PointId
      vector: number[] | Float32Array
      payload: VectorPayload
    }
  ): Promise<void>
  deletePoints(collectionName: string, pointIds: PointId[]): Promise<void>
  search<TPayload extends VectorPayload = VectorPayload>(
    collectionName: string,
    params: {
      vector: number[] | Float32Array
      limit: number
      filter?: Record<string, unknown>
      scoreThreshold?: number
    }
  ): Promise<VectorSearchResult<TPayload>[]>
}

export const matchValue = (key: string, value: boolean | number | string) => ({
  key,
  match: {value}
})

export const matchAny = (key: string, values: (number | string)[]) => ({
  key,
  match: {any: values}
})

export const rangeDate = (key: string, startAt: Date, endAt: Date) => ({
  key,
  range: {
    gte: startAt.toISOString(),
    lte: endAt.toISOString()
  }
})

export const hasIds = (ids: PointId[]) => ({
  has_id: ids
})

class QdrantVectorStore implements VectorStore {
  private client: QdrantClient
  private prefix: string

  constructor() {
    this.client = new QdrantClient({
      url: process.env.QDRANT_URL || 'http://localhost:6333',
      apiKey: process.env.QDRANT_API_KEY || undefined
    })
    this.prefix = process.env.QDRANT_COLLECTION_PREFIX || 'parabol'
  }

  private getCollectionName(collectionName: string) {
    return `${this.prefix}_${collectionName}`.replaceAll(/[^a-zA-Z0-9_-]/g, '_')
  }

  async ensureCollection(collectionName: string, dimensions: number) {
    const qdrantCollectionName = this.getCollectionName(collectionName)
    const collections = await this.client.getCollections()
    const exists = collections.collections.some(({name}) => name === qdrantCollectionName)
    if (!exists) {
      await this.client.createCollection(qdrantCollectionName, {
        vectors: {
          size: dimensions,
          distance: 'Cosine'
        }
      })
      return
    }

    const collection = await this.client.getCollection(qdrantCollectionName)
    const vectors = collection.config?.params?.vectors as {size?: number} | undefined
    if (vectors?.size && vectors.size !== dimensions) {
      throw new Error(
        `Qdrant collection ${qdrantCollectionName} has ${vectors.size} dimensions, expected ${dimensions}`
      )
    }
  }

  async upsertPoint(
    collectionName: string,
    point: {
      id: PointId
      vector: number[] | Float32Array
      payload: VectorPayload
    }
  ) {
    await this.client.upsert(this.getCollectionName(collectionName), {
      wait: true,
      points: [
        {
          id: point.id,
          vector: Array.from(point.vector),
          payload: point.payload
        }
      ]
    })
  }

  async deletePoints(collectionName: string, pointIds: PointId[]) {
    if (pointIds.length === 0) return
    await this.client.delete(this.getCollectionName(collectionName), {
      wait: true,
      points: pointIds
    })
  }

  async search<TPayload extends VectorPayload = VectorPayload>(
    collectionName: string,
    params: {
      vector: number[] | Float32Array
      limit: number
      filter?: Record<string, unknown>
      scoreThreshold?: number
    }
  ) {
    const results = await this.client.search(this.getCollectionName(collectionName), {
      vector: Array.from(params.vector),
      limit: params.limit,
      filter: params.filter,
      score_threshold: params.scoreThreshold,
      with_payload: true
    })
    return results.map((result) => ({
      id: result.id,
      score: result.score,
      payload: (result.payload || {}) as TPayload
    }))
  }
}

let vectorStore: VectorStore | undefined

export const getVectorStore = () => {
  const provider = process.env.VECTOR_STORE_PROVIDER || 'qdrant'
  if (provider !== 'qdrant') {
    throw new Error(`Unsupported VECTOR_STORE_PROVIDER: ${provider}`)
  }
  if (!vectorStore) {
    vectorStore = new QdrantVectorStore()
  }
  return vectorStore
}

export const setVectorStoreForTesting = (store: VectorStore | undefined) => {
  vectorStore = store
}
