import { tokenize } from './tokens.js'
import type { EmbeddingProvider } from './types.js'

/** Zero-dependency bag-of-tokens embedder for tests and offline hybrid rerank. */
export class HashingEmbedder implements EmbeddingProvider {
  readonly model = 'hashing-bow-32'
  constructor(private readonly dims = 32) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(text => {
      const vector = new Array<number>(this.dims).fill(0)
      for (const token of tokenize(text).tokens) {
        let hash = 2166136261
        for (const char of token) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
        const bucket = Math.abs(hash) % this.dims
        vector[bucket] = (vector[bucket] ?? 0) + 1
      }
      const norm = Math.hypot(...vector) || 1
      return vector.map(value => value / norm)
    })
  }
}
