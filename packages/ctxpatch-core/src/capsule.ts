import { sha256 } from './hash.js'
import { estimateTokens, snippet } from './tokens.js'
import { STATIC_SYSTEM_INSTRUCTIONS } from './cache.js'
import type { Episode, LedgerEntry } from './types.js'

export interface CapsuleParts {
  workspaceId: string
  sourceSession: string
  lastSeq: number
  ledgerVersion: number
  gitHead: string | null
  decisions: LedgerEntry[]
  openLoops: LedgerEntry[]
  resume: LedgerEntry | null
  constraints: LedgerEntry[]
  glossary: LedgerEntry[]
  artifacts: LedgerEntry[]
  episodes: Episode[]
  tokenBudget: number
}

function lineOf(entry: LedgerEntry): string {
  const evidence = entry.evidenceEpisodeIds[0] ?? 'none'
  return `- ${entry.statement} (evidence:${evidence})`
}

function pointer(episode: Episode): string {
  return `- ${episode.sessionId}#${episode.seqStart} ${episode.role} ${episode.contentHash.slice(0, 12)} ${snippet(episode.content, 48)}`
}

/**
 * Deterministic working-memory capsule.
 * Sections are pointers and typed ledger lines. Nothing in the text is a
 * narrative rewrite of the dialogue, and nothing reads the clock.
 */
export function compileCapsule(parts: CapsuleParts): { text: string; hash: string; tokens: number } {
  const header = [
    '# ctxpatch-capsule v1',
    `workspace: ${parts.workspaceId}`,
    `source_session: ${parts.sourceSession}`,
    `covered_seq: ${parts.lastSeq}`,
    `ledger_version: ${parts.ledgerVersion}`,
    `git_head: ${parts.gitHead ?? 'none'}`,
    '',
    '## resume',
    parts.resume ? parts.resume.statement : 'none',
    '',
    '## decisions',
    ...(parts.decisions.length > 0 ? parts.decisions.map(lineOf) : ['- none']),
    '',
    '## open_loops',
    ...(parts.openLoops.length > 0 ? parts.openLoops.map(lineOf) : ['- none']),
  ]
  const optional: string[] = [
    '',
    '## artifacts',
    ...(parts.artifacts.length > 0 ? parts.artifacts.map(lineOf) : ['- none']),
    '',
    '## constraints',
    ...(parts.constraints.length > 0 ? parts.constraints.map(lineOf) : ['- none']),
    '',
    '## glossary',
    ...(parts.glossary.length > 0 ? parts.glossary.map(lineOf) : ['- none']),
  ]
  const indexHeader = ['', '## index']
  const indexLines = parts.episodes.map(pointer)
  const required = header.join('\n')
  let text = required
  const budget = Math.min(4000, Math.max(512, parts.tokenBudget))
  if (estimateTokens(text) > budget) {
    text = truncateToBudget(text, budget)
    return { text, hash: sha256(text), tokens: estimateTokens(text) }
  }
  const withOptional = `${text}\n${optional.join('\n')}`
  if (estimateTokens(withOptional) <= budget) text = withOptional
  const room = budget - estimateTokens(`${text}\n${indexHeader.join('\n')}\n`)
  if (room > 20) {
    const kept: string[] = []
    for (const line of indexLines) {
      const next = [...kept, line].join('\n')
      if (estimateTokens(next) > room) break
      kept.push(line)
    }
    text = `${text}\n${indexHeader.join('\n')}\n${kept.length > 0 ? kept.join('\n') : '- none'}`
  }
  text = `${text}\n`
  return { text, hash: sha256(text), tokens: estimateTokens(text) }
}

function truncateToBudget(text: string, budget: number): string {
  const lines = text.split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const next = [...kept, line].join('\n')
    if (estimateTokens(next) > budget) break
    kept.push(line)
  }
  return `${kept.join('\n')}\n`
}

export function frozenPrefix(capsule: string): string {
  return `${STATIC_SYSTEM_INSTRUCTIONS}\n---\n${capsule}`
}
