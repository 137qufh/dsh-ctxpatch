import type { ConsolidationDraft, Episode, LedgerKind } from './types.js'

interface ParsedLine {
  kind: LedgerKind | 'close_loop'
  statement: string
  payload: Record<string, unknown>
  supersedes: string | null
  closeStatement: string | null
}

const RULES: Array<{ kind: ParsedLine['kind']; pattern: RegExp }> = [
  { kind: 'goal', pattern: /^(?:目标|goal)\s*[:：]\s*(.+)$/i },
  { kind: 'decision', pattern: /^(?:决定|decision)\s*[:：]\s*(.+)$/i },
  { kind: 'open_loop', pattern: /^(?:待办|未完成|open|todo)\s*[:：]\s*(.+)$/i },
  { kind: 'close_loop', pattern: /^(?:已完成待办|完成待办|done)\s*[:：]\s*(.+)$/i },
  { kind: 'hypothesis', pattern: /^(?:假设|hypothesis)\s*[:：]\s*(.+)$/i },
  { kind: 'constraint', pattern: /^(?:约束|constraint)\s*[:：]\s*(.+)$/i },
  { kind: 'glossary', pattern: /^(?:术语|term|glossary)\s*[:：]\s*(.+)$/i },
  { kind: 'resume_point', pattern: /^(?:继续点|resume)\s*[:：]\s*(.+)$/i },
  { kind: 'artifact', pattern: /^(?:产物|artifact)\s*[:：]\s*(.+)$/i },
]

function clausesOf(body: string): string[] {
  return body.split(/[。；;\n]+/).map(part => part.trim()).filter(part => part.length > 0)
}

function fieldValue(clauses: string[], labels: string[]): string | null {
  for (const clause of clauses) {
    for (const label of labels) {
      const pattern = new RegExp(`^(?:${label})\\s*[:：]\\s*(.+)$`, 'i')
      const match = pattern.exec(clause)
      const value = match?.[1]?.trim()
      if (value) return value
    }
  }
  return null
}

const CASUAL = /午饭|午餐|咖啡|奶茶|天气|周末|电影|聊天|lunch|coffee|weather|weekend|movie|dinner/i
const TECHNICAL = /数据库|迁移|重构|索引|论文|文献|参考|引用|限流|锁|死锁|schema|sqlite|postgres|mysql|grpc|wal|race|mutex|deadlock|citation|refactor|migration|api\b|ledger|hippocampus/i

/** Keep casual chat out of the ledger. A hit needs a technical token, not only a verb. */
export function isTechnicalStatement(text: string): boolean {
  const value = text.trim()
  if (value.length < 2) return false
  if (/[吗?？]\s*$/.test(value)) return false
  const hasIdentifier = /[A-Za-z][\w./:-]{2,}/.test(value)
  const hasTechnical = TECHNICAL.test(value)
  if (CASUAL.test(value) && !hasIdentifier && !hasTechnical) return false
  return hasIdentifier || hasTechnical
}

function decisionFromSwitch(previous: string, next: string): ParsedLine | null {
  const statement = next.replace(/[。．.]+$/g, '').trim()
  const superseded = previous.replace(/[。．.]+$/g, '').trim()
  if (!isTechnicalStatement(statement) || !isTechnicalStatement(superseded)) return null
  return {
    kind: 'decision',
    statement,
    payload: { statement, rationale: null, status: 'accepted', supersedes: superseded },
    supersedes: superseded,
    closeStatement: null,
  }
}

function decisionFromChoice(choice: string): ParsedLine | null {
  const statement = choice.replace(/[。．.]+$/g, '').trim()
  if (!isTechnicalStatement(statement)) return null
  return {
    kind: 'decision',
    statement,
    payload: { statement, rationale: null, status: 'accepted', supersedes: null },
    supersedes: null,
    closeStatement: null,
  }
}

function loopFrom(body: string): ParsedLine | null {
  const statement = body.replace(/[。．.]+$/g, '').trim()
  if (!isTechnicalStatement(statement)) return null
  return {
    kind: 'open_loop',
    statement,
    payload: { statement },
    supersedes: null,
    closeStatement: null,
  }
}

/** Spoken or typed developer phrasing. Prefixed ledger lines stay higher precision and win first. */
function parseNatural(line: string): ParsedLine | null {
  const text = line.trim()
  const switched = /^(?:放弃\s*(.+?)[，,]\s*改用\s*(.+)|let's switch from\s+(.+?)\s+to\s+(.+))$/i.exec(text)
  if (switched) {
    const previous = switched[1] ?? switched[3] ?? ''
    const next = switched[2] ?? switched[4] ?? ''
    return decisionFromSwitch(previous, next)
  }
  const chosen = /^(?:我们决定(?:采用|使用|用)|最终选定|we decided to (?:use|adopt))\s+(.+)$/i.exec(text)
  if (chosen?.[1]) return decisionFromChoice(chosen[1])
  const later = /^(?:之后再补|回头再补|之后再做)\s*(.+)$/.exec(text)
  if (later?.[1]) return loopFrom(later[1])
  const todo = /^TODO\s*[:：]\s*(.+)$/i.exec(text)
  if (todo?.[1]) return loopFrom(todo[1])
  return null
}

function parseLine(line: string): ParsedLine | null {
  const trimmed = line.trim().replace(/^[-*]\s*/, '')
  for (const rule of RULES) {
    const match = rule.pattern.exec(trimmed)
    const body = match?.[1]?.trim()
    if (!body) continue
    if (rule.kind === 'close_loop') {
      return {
        kind: 'close_loop',
        statement: body,
        payload: {},
        supersedes: null,
        closeStatement: body,
      }
    }
    if (rule.kind === 'glossary') {
      const parts = body.split(/\s*=\s*|\s*＝\s*/)
      const term = parts[0]?.trim() ?? body
      const definition = parts.slice(1).join('=').trim() || body
      return {
        kind: 'glossary',
        statement: `${term} = ${definition}`,
        payload: { term, definition },
        supersedes: null,
        closeStatement: null,
      }
    }
    if (rule.kind === 'artifact') {
      const path = body.split(/\s+/)[0] ?? body
      return {
        kind: 'artifact',
        statement: path,
        payload: { path, sha256: null, gitHead: null, note: body === path ? null : body },
        supersedes: null,
        closeStatement: null,
      }
    }
    if (rule.kind === 'decision') {
      const clauses = clausesOf(body)
      const rationale = fieldValue(clauses, ['理由', 'because', 'rationale'])
      const status = fieldValue(clauses, ['状态', 'status'])
      const supersedes = fieldValue(clauses, ['取代', 'supersedes'])
      const statement = clauses.find(clause => !/^(?:理由|because|rationale|状态|status|取代|supersedes)\s*[:：]/i.test(clause)) ?? body
      const rawStatus = status?.toLowerCase() ?? 'accepted'
      const normalized = rawStatus.includes('reject') || rawStatus.includes('拒绝')
        ? 'rejected'
        : rawStatus.includes('super') || rawStatus.includes('取代')
          ? 'superseded'
          : 'accepted'
      return {
        kind: 'decision',
        statement,
        payload: {
          statement,
          rationale,
          status: normalized,
          supersedes,
        },
        supersedes,
        closeStatement: null,
      }
    }
    return {
      kind: rule.kind,
      statement: body,
      payload: { statement: body },
      supersedes: null,
      closeStatement: null,
    }
  }
  return parseNatural(trimmed)
}

/** Deterministic extractor used for offline tests and as the default consolidator. */
export function extractDrafts(episodes: Episode[]): ConsolidationDraft[] {
  const drafts: ConsolidationDraft[] = []
  const ordered = [...episodes].sort((a, b) => a.timestamp - b.timestamp || a.seqStart - b.seqStart || a.id.localeCompare(b.id))
  for (const episode of ordered) {
    const lines = episode.content.split(/\r?\n/)
    for (const line of lines) {
      const parsed = parseLine(line)
      if (!parsed) continue
      if (parsed.kind === 'close_loop') {
        drafts.push({
          kind: 'open_loop',
          statement: parsed.statement,
          evidenceEpisodeIds: [episode.id],
          closeStatement: parsed.statement,
          topicId: episode.topicId,
        })
        continue
      }
      drafts.push({
        kind: parsed.kind,
        statement: parsed.statement,
        payload: parsed.payload,
        evidenceEpisodeIds: [episode.id],
        supersedes: parsed.supersedes,
        topicId: episode.topicId,
      })
    }
  }
  return drafts
}

export function topicFromStatement(statement: string): string | null {
  if (statement.includes('数据库')) return '数据库'
  if (statement.includes('限流')) return '限流'
  if (statement.includes('重构') || statement.includes('parseConfig')) return '重构'
  return null
}
