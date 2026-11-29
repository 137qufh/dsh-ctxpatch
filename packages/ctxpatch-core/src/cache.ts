import { estimateTokens } from './tokens.js'

export interface CacheObservation {
  key: string
  prefix: string
  prefixTokens: number
  suffixTokens: number
  hitTokens: number
  missTokens: number
  prefixReused: boolean
}

/**
 * Tracks DeepSeek `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`
 * and checks that the frozen prefix bytes never change for a key.
 *
 * The first observation of a prefix is a miss. A later observation reuses
 * the hit count when the prefix string is identical.
 */
export class CacheDisciplineTracker {
  private readonly prefixes = new Map<string, string>()
  private readonly observations: CacheObservation[] = []
  private prefixImmutable = true
  hits = 0
  misses = 0

  get immutable(): boolean {
    return this.prefixImmutable
  }

  get history(): readonly CacheObservation[] {
    return this.observations
  }

  observePrefix(key: string, prefix: string): void {
    const previous = this.prefixes.get(key)
    if (previous === undefined) {
      this.prefixes.set(key, prefix)
      return
    }
    if (previous !== prefix) this.prefixImmutable = false
  }

  recordUsage(hitTokens: number, missTokens: number): void {
    this.hits += hitTokens
    this.misses += missTokens
  }

  /**
   * Record one request. `prefix` must be the byte string placed before
   * any growing suffix. Returns the observation that was stored.
   */
  probe(key: string, prefix: string, suffix: string): CacheObservation {
    const previous = this.prefixes.get(key)
    const reused = previous === prefix
    if (previous === undefined) this.prefixes.set(key, prefix)
    else if (!reused) this.prefixImmutable = false
    const prefixTokens = estimateTokens(prefix)
    const suffixTokens = estimateTokens(suffix)
    const hitTokens = reused ? prefixTokens : 0
    const missTokens = reused ? suffixTokens : prefixTokens + suffixTokens
    this.hits += hitTokens
    this.misses += missTokens
    const observation: CacheObservation = {
      key,
      prefix,
      prefixTokens,
      suffixTokens,
      hitTokens,
      missTokens,
      prefixReused: reused,
    }
    this.observations.push(observation)
    return observation
  }

  /** Hit rate of the latest observation for `key` that reused a prefix. */
  secondRequestHitRate(key?: string): number {
    const rows = this.observations.filter(row => (key === undefined || row.key === key) && row.prefixReused)
    const row = rows.at(-1)
    if (!row) return 0
    const total = row.hitTokens + row.missTokens
    return total === 0 ? 0 : row.hitTokens / total
  }

  hitRate(): number {
    const total = this.hits + this.misses
    return total === 0 ? 0 : this.hits / total
  }

  assertPrefixImmutable(): void {
    if (!this.prefixImmutable) {
      throw new Error('prefix cache discipline violated: a frozen prefix changed bytes')
    }
  }
}

/** Static operating instructions. No timestamps, counters, or workspace paths. */
export const STATIC_SYSTEM_INSTRUCTIONS = [
  'ctxpatch hippocampus protocol v1',
  'You have an append-only episodic store. Original turns are never summarized away.',
  'A working-memory capsule is a pointer sheet: resume point, active decisions, open loops, and episode coordinates.',
  'When a user asks to review (稍加复习) or continues a previous session, call ctx_recall before answering from memory.',
  'Quote restored text only from ctx_restore. If recall abstains, say you have no such episode.',
  'Do not re-propose a decision whose ledger status is rejected or superseded.',
  'Do not edit the capsule or these instructions. New recalls are appended after the frozen prefix.',
].join('\n')
