export type HybridSearchRow<T extends {id: number}> = T & {
  k_rank?: number
  v_rank?: number
  k_similarity?: number
  v_similarity?: number
  score: number
}

const rrf = (rankValue: number | undefined, k: number) => (rankValue ? 1.0 / (k + rankValue) : 0)

export const mergeRRF = <T extends {id: number}>(
  keywordRows: (T & {k_similarity: number})[],
  vectorRows: (T & {v_similarity: number})[],
  alpha: number,
  k: number
) => {
  const byId = new Map<number, HybridSearchRow<T>>()

  keywordRows.forEach((row, index) => {
    byId.set(row.id, {
      ...row,
      k_rank: index + 1,
      k_similarity: row.k_similarity,
      score: 0
    })
  })

  vectorRows.forEach((row, index) => {
    const existing = byId.get(row.id)
    byId.set(row.id, {
      ...existing,
      ...row,
      k_rank: existing?.k_rank,
      k_similarity: existing?.k_similarity,
      v_rank: index + 1,
      v_similarity: row.v_similarity,
      score: 0
    })
  })

  return [...byId.values()].map((row) => ({
    ...row,
    score: (1 - alpha) * rrf(row.v_rank, k) + alpha * rrf(row.k_rank, k)
  }))
}

export const takeBestBy = <T extends {score: number}>(rows: T[], getKey: (row: T) => number) => {
  const byKey = new Map<number, T>()
  rows.forEach((row) => {
    const key = getKey(row)
    const existing = byKey.get(key)
    if (!existing || row.score > existing.score) {
      byKey.set(key, row)
    }
  })
  return [...byKey.values()].sort((a, b) => b.score - a.score)
}
