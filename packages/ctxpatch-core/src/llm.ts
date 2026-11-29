import { extractDrafts } from './heuristic.js'
import type { ConsolidationDraft, ConsolidationInput, Consolidator, Episode } from './types.js'

/**
 * Byte-stable consolidator prompt. The digest and new episodes are appended
 * in the user message so DeepSeek can reuse this system prefix across calls.
 */
export const LLM_CONSOLIDATOR_SYSTEM = [
  'You extract a session ledger from append-only episodes.',
  'Return a JSON array only. Each item has kind, statement, evidenceEpisodeIds, and optional supersedes.',
  'kind is one of: goal, decision, open_loop, artifact, hypothesis, constraint, glossary, resume_point.',
  'Do not paraphrase away identifiers, file paths, or codes. Do not add a clock reading.',
  'A decision that replaces an earlier choice sets supersedes to a short quote of the old choice.',
  'Closing an open loop uses kind open_loop plus closeStatement equal to the loop text.',
].join('\n')

export function frozenLedgerDigest(lines: string[]): string {
  return ['# ledger-canon', ...lines].join('\n')
}

export function buildConsolidatorMessages(input: ConsolidationInput): Array<{ role: 'system' | 'user'; content: string }> {
  const episodeBlock = input.episodes.map(episode => (
    `EP ${episode.id} session=${episode.sessionId} seq=${episode.seqStart}-${episode.seqEnd} role=${episode.role}\n${episode.content}`
  )).join('\n---\n')
  return [
    { role: 'system', content: input.staticPrefix },
    { role: 'user', content: `${input.frozenLedgerDigest}\n# new-episodes\n${episodeBlock}` },
  ]
}

function draftsFromModelText(text: string, episodes: Episode[]): ConsolidationDraft[] {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end < start) return extractDrafts(episodes)
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return extractDrafts(episodes)
  }
  if (!Array.isArray(parsed)) return extractDrafts(episodes)
  const known = new Set(episodes.map(episode => episode.id))
  const drafts: ConsolidationDraft[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const kind = record.kind
    const statement = record.statement
    if (typeof kind !== 'string' || typeof statement !== 'string') continue
    const evidence = Array.isArray(record.evidenceEpisodeIds)
      ? record.evidenceEpisodeIds.filter((id): id is string => typeof id === 'string' && known.has(id))
      : []
    drafts.push({
      kind: kind as ConsolidationDraft['kind'],
      statement,
      evidenceEpisodeIds: evidence.length > 0 ? evidence : episodes.map(episode => episode.id).slice(0, 1),
      supersedes: typeof record.supersedes === 'string' ? record.supersedes : null,
      closeStatement: typeof record.closeStatement === 'string' ? record.closeStatement : null,
      payload: typeof record.payload === 'object' && record.payload ? record.payload as Record<string, unknown> : { statement },
    })
  }
  return drafts.length > 0 ? drafts : extractDrafts(episodes)
}

export interface LlmConsolidatorOptions {
  apiKey?: string
  model?: string
  apiBase?: string
  fetchImpl?: typeof fetch
}

export class LlmConsolidator implements Consolidator {
  readonly name = 'llm'
  private readonly apiKey: string
  private readonly model: string
  private readonly apiBase: string
  private readonly fetchImpl: typeof fetch

  constructor(options: LlmConsolidatorOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.DEEPSEEK_API_KEY ?? ''
    this.model = options.model ?? 'deepseek-flash'
    this.apiBase = options.apiBase ?? 'https://api.deepseek.com'
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  async consolidate(input: ConsolidationInput): Promise<ConsolidationDraft[]> {
    if (!this.apiKey) return extractDrafts(input.episodes)
    const messages = buildConsolidatorMessages({ ...input, staticPrefix: LLM_CONSOLIDATOR_SYSTEM })
    const response = await this.fetchImpl(`${this.apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        messages,
      }),
    })
    if (!response.ok) {
      throw new Error(`DeepSeek consolidator failed: HTTP ${response.status}`)
    }
    const body = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number }
    }
    const text = body.choices?.[0]?.message?.content ?? ''
    return draftsFromModelText(text, input.episodes)
  }
}

export class HeuristicConsolidator implements Consolidator {
  readonly name = 'heuristic'
  async consolidate(input: ConsolidationInput): Promise<ConsolidationDraft[]> {
    return extractDrafts(input.episodes)
  }
}
