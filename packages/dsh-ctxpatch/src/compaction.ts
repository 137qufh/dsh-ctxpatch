import type { Hippocampus } from '@dsh-ctxpatch/core'
import type { CompactionBackend, CompactionOutcome, CompactionRequest } from './host.js'

/**
 * Lossless compaction: replace a seq range with restorable L0 pointers and
 * L1 ledger ids. The summary text never copies the turn body.
 */
export class CtxPatchCompaction implements CompactionBackend {
  constructor(private readonly engine: Hippocampus) {}

  async compactIfNeeded(request: CompactionRequest): Promise<CompactionOutcome | null> {
    const limit = request.limit ?? 8000
    const tokens = request.tokenCount ?? 0
    if (tokens < limit) return null
    return this.compactNow(request)
  }

  async compactNow(request: CompactionRequest): Promise<CompactionOutcome | null> {
    const episodes = this.engine.restore({ sessionId: request.sessionId })
    if (episodes.length < 3) return null
    const head = episodes.slice(0, -2)
    const start = head[0]?.seqStart ?? 0
    const end = head.at(-1)?.seqEnd ?? start
    return this.compactRegion({ ...request, seqStart: start, seqEnd: end })
  }

  async compactRegion(request: CompactionRequest): Promise<CompactionOutcome> {
    const episodes = this.engine.restore({
      sessionId: request.sessionId,
      seqStart: request.seqStart,
      seqEnd: request.seqEnd,
    })
    const ledger = this.engine.queryLedger({ sessionId: request.sessionId })
      .filter(entry => entry.evidenceEpisodeIds.some(id => episodes.some(episode => episode.id === id)))
    const pointers = episodes.map(episode => (
      `[[ctxpatch-pointer session=${episode.sessionId} seq=${episode.seqStart}-${episode.seqEnd} sha=${episode.contentHash.slice(0, 12)}]]`
    ))
    const refs = ledger.map(entry => `[[ctxpatch-ledger id=${entry.id} kind=${entry.kind}]]`)
    return {
      summaryText: [...pointers, ...refs].join('\n'),
      shadowedSeqs: episodes.map(episode => episode.seqStart),
      ledgerIds: ledger.map(entry => entry.id),
    }
  }
}
