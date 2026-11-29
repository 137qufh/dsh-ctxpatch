import { sha256 } from './hash.js'
import { ftsQuery } from './tokens.js'
import { openDatabase, type DatabaseSync } from './sqlite.js'
import type {
  Episode,
  EpisodeRole,
  GraphEdge,
  GraphNode,
  HandoffCheckpoint,
  LedgerEntry,
  LedgerKind,
  SessionInfo,
  ToolCallRecord,
} from './types.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  topic_id TEXT,
  created_at INTEGER NOT NULL,
  title TEXT
);
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq_start INTEGER NOT NULL,
  seq_end INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls TEXT,
  content_hash TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  topic_id TEXT,
  consolidated INTEGER NOT NULL DEFAULT 0,
  tokens TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS episodes_identity
  ON episodes(session_id, seq_start, seq_end, content_hash);
CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  topic_id TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  evidence TEXT NOT NULL,
  valid_from INTEGER NOT NULL,
  invalid_at INTEGER,
  statement TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  session_id TEXT,
  ref_id TEXT,
  tokens TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS edges (
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  kind TEXT NOT NULL,
  weight REAL NOT NULL,
  PRIMARY KEY (src, dst, kind)
);
CREATE TABLE IF NOT EXISTS token_df (
  workspace_id TEXT NOT NULL,
  token TEXT NOT NULL,
  df INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, token)
);
CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_session TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  ledger_version INTEGER NOT NULL,
  git_head TEXT,
  capsule TEXT NOT NULL,
  capsule_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoint_files (
  checkpoint_id TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (checkpoint_id, path)
);
CREATE TABLE IF NOT EXISTS boots (
  session_id TEXT PRIMARY KEY,
  checkpoint_id TEXT NOT NULL,
  capsule_hash TEXT NOT NULL,
  prefix TEXT NOT NULL
);
`

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '')
}

function num(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0)
}

export class MemoryStore {
  readonly db: DatabaseSync
  readonly trigram: boolean

  constructor(dbPath: string) {
    this.db = openDatabase(dbPath)
    this.db.exec(SCHEMA)
    this.trigram = this.prepareFts()
    if (!this.meta('ledger_version')) this.setMeta('ledger_version', '0')
  }

  close(): void {
    this.db.close()
  }

  private prepareFts(): boolean {
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
        episode_id UNINDEXED,
        workspace_id UNINDEXED,
        body,
        tokenize = 'unicode61 remove_diacritics 0'
      );
    `)
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS episodes_tri USING fts5(
          episode_id UNINDEXED,
          workspace_id UNINDEXED,
          body,
          tokenize = 'trigram'
        );
      `)
      return true
    } catch {
      return false
    }
  }

  meta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row ? text(row.value) : null
  }

  setMeta(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO meta(key, value) VALUES(?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value)
  }

  ledgerVersion(): number {
    return Number(this.meta('ledger_version') ?? '0')
  }

  bumpLedgerVersion(): number {
    const next = this.ledgerVersion() + 1
    this.setMeta('ledger_version', String(next))
    return next
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  ensureSession(input: { id: string; workspaceId: string; topicId: string | null; createdAt: number; title?: string | null }): void {
    this.db.prepare(`
      INSERT INTO sessions(id, workspace_id, topic_id, created_at, title)
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(input.id, input.workspaceId, input.topicId, input.createdAt, input.title ?? null)
  }

  findEpisode(sessionId: string, seqStart: number, seqEnd: number, contentHash: string): Episode | null {
    const row = this.db.prepare(`
      SELECT * FROM episodes
      WHERE session_id = ? AND seq_start = ? AND seq_end = ? AND content_hash = ?
    `).get(sessionId, seqStart, seqEnd, contentHash)
    return row ? this.episodeFrom(row) : null
  }

  insertEpisode(episode: Episode, tokens: string[]): void {
    this.db.prepare(`
      INSERT INTO episodes(
        id, session_id, workspace_id, seq_start, seq_end, role, content,
        tool_calls, content_hash, timestamp, topic_id, consolidated, tokens
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(
      episode.id,
      episode.sessionId,
      episode.workspaceId,
      episode.seqStart,
      episode.seqEnd,
      episode.role,
      episode.content,
      episode.toolCalls ? JSON.stringify(episode.toolCalls) : null,
      episode.contentHash,
      episode.timestamp,
      episode.topicId,
      JSON.stringify(tokens),
    )
    this.db.prepare('INSERT INTO episodes_fts(episode_id, workspace_id, body) VALUES(?, ?, ?)').run(
      episode.id,
      episode.workspaceId,
      tokens.join(' '),
    )
    if (this.trigram) {
      this.db.prepare('INSERT INTO episodes_tri(episode_id, workspace_id, body) VALUES(?, ?, ?)').run(
        episode.id,
        episode.workspaceId,
        episode.content,
      )
    }
    for (const token of new Set(tokens)) {
      this.db.prepare(`
        INSERT INTO token_df(workspace_id, token, df) VALUES(?, ?, 1)
        ON CONFLICT(workspace_id, token) DO UPDATE SET df = df + 1
      `).run(episode.workspaceId, token)
    }
  }

  tokenDocumentFrequency(workspaceId: string, token: string): number {
    return num(this.db.prepare('SELECT df FROM token_df WHERE workspace_id = ? AND token = ?').get(workspaceId, token)?.df)
  }

  idf(workspaceId: string, token: string): number {
    const n = num(this.db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE workspace_id = ?').get(workspaceId)?.n)
    const df = num(this.db.prepare('SELECT df FROM token_df WHERE workspace_id = ? AND token = ?').get(workspaceId, token)?.df)
    return Math.log((n + 1) / (df + 1)) + 1
  }

  episodeCount(workspaceId?: string): number {
    if (!workspaceId) return num(this.db.prepare('SELECT COUNT(*) AS n FROM episodes').get()?.n)
    return num(this.db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE workspace_id = ?').get(workspaceId)?.n)
  }

  lastEpisode(sessionId: string): Episode | null {
    const row = this.db.prepare(`
      SELECT * FROM episodes WHERE session_id = ?
      ORDER BY seq_end DESC LIMIT 1
    `).get(sessionId)
    return row ? this.episodeFrom(row) : null
  }

  listEpisodes(filter: { sessionId?: string; workspaceId?: string; pendingOnly?: boolean }): Episode[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (filter.sessionId) {
      clauses.push('session_id = ?')
      params.push(filter.sessionId)
    }
    if (filter.workspaceId) {
      clauses.push('workspace_id = ?')
      params.push(filter.workspaceId)
    }
    if (filter.pendingOnly) clauses.push('consolidated = 0')
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`SELECT * FROM episodes ${where} ORDER BY timestamp ASC, seq_start ASC, id ASC`).all(...params)
    return rows.map(row => this.episodeFrom(row))
  }

  markConsolidated(ids: string[]): void {
    const stmt = this.db.prepare('UPDATE episodes SET consolidated = 1 WHERE id = ?')
    for (const id of ids) stmt.run(id)
  }

  episodeTokens(id: string): string[] {
    const row = this.db.prepare('SELECT tokens FROM episodes WHERE id = ?').get(id)
    if (!row) return []
    return JSON.parse(text(row.tokens)) as string[]
  }

  searchFts(match: string, workspaceId: string | undefined, limit: number): string[] {
    if (!match.trim()) return []
    try {
      const rows = workspaceId
        ? this.db.prepare(`
            SELECT episode_id FROM episodes_fts
            WHERE episodes_fts MATCH ? AND workspace_id = ?
            LIMIT ?
          `).all(match, workspaceId, limit)
        : this.db.prepare(`
            SELECT episode_id FROM episodes_fts
            WHERE episodes_fts MATCH ?
            LIMIT ?
          `).all(match, limit)
      return rows.map(row => text(row.episode_id))
    } catch {
      return []
    }
  }

  searchTrigram(needle: string, workspaceId: string | undefined, limit: number): string[] {
    if (!this.trigram || needle.length < 3) return []
    const query = `"${needle.replaceAll('"', '""')}"`
    try {
      const rows = workspaceId
        ? this.db.prepare(`
            SELECT episode_id FROM episodes_tri
            WHERE episodes_tri MATCH ? AND workspace_id = ?
            LIMIT ?
          `).all(query, workspaceId, limit)
        : this.db.prepare(`
            SELECT episode_id FROM episodes_tri
            WHERE episodes_tri MATCH ?
            LIMIT ?
          `).all(query, limit)
      return rows.map(row => text(row.episode_id))
    } catch {
      return []
    }
  }

  getEpisode(id: string): Episode | null {
    const row = this.db.prepare('SELECT * FROM episodes WHERE id = ?').get(id)
    return row ? this.episodeFrom(row) : null
  }

  upsertNode(node: GraphNode): void {
    this.db.prepare(`
      INSERT INTO nodes(id, workspace_id, kind, label, session_id, ref_id, tokens)
      VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        label = excluded.label,
        tokens = excluded.tokens
    `).run(node.id, node.workspaceId, node.kind, node.label, node.sessionId, node.refId, JSON.stringify(node.tokens))
  }

  upsertEdge(edge: GraphEdge): void {
    this.db.prepare(`
      INSERT INTO edges(src, dst, kind, weight) VALUES(?, ?, ?, ?)
      ON CONFLICT(src, dst, kind) DO NOTHING
    `).run(edge.src, edge.dst, edge.kind, edge.weight)
  }

  loadGraph(workspaceId?: string): { nodes: GraphNode[]; edges: GraphEdge[] } {
    const nodes = (workspaceId
      ? this.db.prepare('SELECT * FROM nodes WHERE workspace_id = ?').all(workspaceId)
      : this.db.prepare('SELECT * FROM nodes').all()
    ).map(row => ({
      id: text(row.id),
      workspaceId: text(row.workspace_id),
      kind: text(row.kind) as GraphNode['kind'],
      label: text(row.label),
      sessionId: row.session_id === null ? null : text(row.session_id),
      refId: row.ref_id === null ? null : text(row.ref_id),
      tokens: JSON.parse(text(row.tokens)) as string[],
    }))
    const ids = new Set(nodes.map(node => node.id))
    const edges = this.db.prepare('SELECT * FROM edges').all()
      .map(row => ({
        src: text(row.src),
        dst: text(row.dst),
        kind: text(row.kind) as GraphEdge['kind'],
        weight: num(row.weight),
      }))
      .filter(edge => ids.has(edge.src) && ids.has(edge.dst))
    return { nodes, edges }
  }

  bumpEdges(pairs: Array<{ src: string; dst: string }>, factor: number): number {
    let changed = 0
    const stmt = this.db.prepare(`
      UPDATE edges SET weight = MIN(5.0, weight * ?)
      WHERE (src = ? AND dst = ?) OR (src = ? AND dst = ?)
    `)
    for (const pair of pairs) {
      const result = stmt.run(factor, pair.src, pair.dst, pair.dst, pair.src)
      changed += Number(result.changes)
    }
    return changed
  }

  edgeWeight(src: string, dst: string, kind: string): number | null {
    const row = this.db.prepare(`
      SELECT weight FROM edges
      WHERE kind = ? AND ((src = ? AND dst = ?) OR (src = ? AND dst = ?))
    `).get(kind, src, dst, dst, src)
    return row ? num(row.weight) : null
  }

  insertLedger(entry: LedgerEntry): void {
    this.db.prepare(`
      INSERT INTO ledger(
        id, workspace_id, session_id, topic_id, kind, payload, evidence, valid_from, invalid_at, statement
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(
      entry.id,
      entry.workspaceId,
      entry.sessionId,
      entry.topicId,
      entry.kind,
      JSON.stringify(entry.payload),
      JSON.stringify(entry.evidenceEpisodeIds),
      entry.validFrom,
      entry.invalidAt,
      entry.statement,
    )
  }

  ledgerById(id: string): LedgerEntry | null {
    const row = this.db.prepare('SELECT * FROM ledger WHERE id = ?').get(id)
    return row ? this.ledgerFrom(row) : null
  }

  listLedger(filter: {
    workspaceId?: string
    sessionId?: string
    kind?: LedgerKind
    activeOnly?: boolean
    topicId?: string
  }): LedgerEntry[] {
    const clauses: string[] = []
    const params: Array<string | number> = []
    if (filter.workspaceId) {
      clauses.push('workspace_id = ?')
      params.push(filter.workspaceId)
    }
    if (filter.sessionId) {
      clauses.push('session_id = ?')
      params.push(filter.sessionId)
    }
    if (filter.kind) {
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    if (filter.topicId) {
      clauses.push('topic_id = ?')
      params.push(filter.topicId)
    }
    if (filter.activeOnly) clauses.push('invalid_at IS NULL')
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    return this.db.prepare(`SELECT * FROM ledger ${where} ORDER BY valid_from ASC, id ASC`).all(...params)
      .map(row => this.ledgerFrom(row))
  }

  updateLedgerPayload(id: string, payload: Record<string, unknown>): void {
    this.db.prepare('UPDATE ledger SET payload = ? WHERE id = ?').run(JSON.stringify(payload), id)
  }

  invalidateLedger(id: string, invalidAt: number, status: string): void {
    const current = this.ledgerById(id)
    if (!current || current.invalidAt !== null) return
    const payload = { ...current.payload, status }
    this.db.prepare('UPDATE ledger SET invalid_at = ?, payload = ? WHERE id = ?').run(invalidAt, JSON.stringify(payload), id)
  }

  listSessions(workspaceId?: string): SessionInfo[] {
    const rows = workspaceId
      ? this.db.prepare('SELECT * FROM sessions WHERE workspace_id = ? ORDER BY created_at ASC, id ASC').all(workspaceId)
      : this.db.prepare('SELECT * FROM sessions ORDER BY created_at ASC, id ASC').all()
    return rows.map(row => {
      const id = text(row.id)
      return {
        id,
        workspaceId: text(row.workspace_id),
        topicId: row.topic_id === null ? null : text(row.topic_id),
        createdAt: num(row.created_at),
        title: row.title === null ? null : text(row.title),
        episodeCount: num(this.db.prepare('SELECT COUNT(*) AS n FROM episodes WHERE session_id = ?').get(id)?.n),
      }
    })
  }

  saveCheckpoint(checkpoint: HandoffCheckpoint, createdAt: number): void {
    this.db.prepare(`
      INSERT INTO checkpoints(
        id, workspace_id, source_session, last_seq, ledger_version, git_head, capsule, capsule_hash, created_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      checkpoint.id,
      checkpoint.workspaceId,
      checkpoint.sourceSession,
      checkpoint.lastSeq,
      checkpoint.ledgerVersion,
      checkpoint.gitHead,
      checkpoint.capsule,
      checkpoint.capsuleHash,
      createdAt,
    )
    const stmt = this.db.prepare('INSERT INTO checkpoint_files(checkpoint_id, path, sha256) VALUES(?, ?, ?)')
    for (const file of checkpoint.files) stmt.run(checkpoint.id, file.path, file.sha256)
  }

  getCheckpoint(id: string): HandoffCheckpoint | null {
    const row = this.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(id)
    if (!row) return null
    const files = this.db.prepare('SELECT path, sha256 FROM checkpoint_files WHERE checkpoint_id = ? ORDER BY path ASC').all(id)
    return {
      id: text(row.id),
      workspaceId: text(row.workspace_id),
      sourceSession: text(row.source_session),
      lastSeq: num(row.last_seq),
      ledgerVersion: num(row.ledger_version),
      gitHead: row.git_head === null ? null : text(row.git_head),
      capsule: text(row.capsule),
      capsuleHash: text(row.capsule_hash),
      files: files.map(file => ({ path: text(file.path), sha256: text(file.sha256) })),
    }
  }

  latestCheckpoint(workspaceId: string): HandoffCheckpoint | null {
    const row = this.db.prepare(`
      SELECT id FROM checkpoints WHERE workspace_id = ?
      ORDER BY created_at DESC, id DESC LIMIT 1
    `).get(workspaceId)
    return row ? this.getCheckpoint(text(row.id)) : null
  }

  saveBoot(sessionId: string, checkpointId: string, capsuleHash: string, prefix: string): void {
    this.db.prepare(`
      INSERT INTO boots(session_id, checkpoint_id, capsule_hash, prefix) VALUES(?, ?, ?, ?)
      ON CONFLICT(session_id) DO NOTHING
    `).run(sessionId, checkpointId, capsuleHash, prefix)
  }

  getBoot(sessionId: string): { checkpointId: string; capsuleHash: string; prefix: string } | null {
    const row = this.db.prepare('SELECT * FROM boots WHERE session_id = ?').get(sessionId)
    if (!row) return null
    return {
      checkpointId: text(row.checkpoint_id),
      capsuleHash: text(row.capsule_hash),
      prefix: text(row.prefix),
    }
  }

  counts(): { episodes: number; ledger: number; activeLedger: number; sessions: number; nodes: number; edges: number; checkpoints: number } {
    const count = (sql: string) => num(this.db.prepare(sql).get()?.n)
    return {
      episodes: count('SELECT COUNT(*) AS n FROM episodes'),
      ledger: count('SELECT COUNT(*) AS n FROM ledger'),
      activeLedger: count('SELECT COUNT(*) AS n FROM ledger WHERE invalid_at IS NULL'),
      sessions: count('SELECT COUNT(*) AS n FROM sessions'),
      nodes: count('SELECT COUNT(*) AS n FROM nodes'),
      edges: count('SELECT COUNT(*) AS n FROM edges'),
      checkpoints: count('SELECT COUNT(*) AS n FROM checkpoints'),
    }
  }

  private episodeFrom(row: Record<string, unknown>): Episode {
    return {
      id: text(row.id),
      sessionId: text(row.session_id),
      workspaceId: text(row.workspace_id),
      seqStart: num(row.seq_start),
      seqEnd: num(row.seq_end),
      role: text(row.role) as EpisodeRole,
      content: text(row.content),
      toolCalls: row.tool_calls ? JSON.parse(text(row.tool_calls)) as ToolCallRecord[] : null,
      contentHash: text(row.content_hash),
      timestamp: num(row.timestamp),
      topicId: row.topic_id === null ? null : text(row.topic_id),
    }
  }

  private ledgerFrom(row: Record<string, unknown>): LedgerEntry {
    return {
      id: text(row.id),
      workspaceId: text(row.workspace_id),
      sessionId: text(row.session_id),
      topicId: row.topic_id === null ? null : text(row.topic_id),
      kind: text(row.kind) as LedgerKind,
      statement: text(row.statement),
      payload: JSON.parse(text(row.payload)) as Record<string, unknown>,
      evidenceEpisodeIds: JSON.parse(text(row.evidence)) as string[],
      validFrom: num(row.valid_from),
      invalidAt: row.invalid_at === null ? null : num(row.invalid_at),
    }
  }
}

export function ledgerId(workspaceId: string, kind: string, statement: string): string {
  return `led_${sha256(`${workspaceId}|${kind}|${statement}`).slice(0, 20)}`
}

export function entityNodeId(workspaceId: string, label: string): string {
  return `ent:${workspaceId}:${label}`
}

export { ftsQuery }
