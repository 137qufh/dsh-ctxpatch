/** Ledger kinds stored in L1. Original episode text is never rewritten into these rows. */
export type LedgerKind =
  | 'goal'
  | 'decision'
  | 'open_loop'
  | 'artifact'
  | 'hypothesis'
  | 'constraint'
  | 'glossary'
  | 'resume_point'

export type EpisodeRole = 'user' | 'assistant' | 'system' | 'tool'

export type EdgeKind =
  | 'mentions'
  | 'co_occurs'
  | 'supersedes'
  | 'follows'
  | 'synonym'
  | 'implements'

export interface ToolCallRecord {
  id?: string
  name: string
  arguments?: unknown
}

export interface Episode {
  id: string
  sessionId: string
  workspaceId: string
  seqStart: number
  seqEnd: number
  role: EpisodeRole
  content: string
  toolCalls: ToolCallRecord[] | null
  contentHash: string
  timestamp: number
  topicId: string | null
}

export interface IngestEventInput {
  sessionId: string
  workspaceId: string
  seq?: number
  seqStart?: number
  seqEnd?: number
  role: EpisodeRole
  content: string
  toolCalls?: ToolCallRecord[] | null
  timestamp?: number
  topicId?: string | null
}

export interface DecisionPayload {
  statement: string
  rationale: string | null
  status: 'accepted' | 'rejected' | 'superseded'
  supersedes: string | null
}

export interface ArtifactPayload {
  path: string
  sha256: string | null
  gitHead: string | null
  note: string | null
}

export interface GlossaryPayload {
  term: string
  definition: string
}

export interface LedgerEntry {
  id: string
  workspaceId: string
  sessionId: string
  topicId: string | null
  kind: LedgerKind
  statement: string
  payload: Record<string, unknown>
  evidenceEpisodeIds: string[]
  validFrom: number
  invalidAt: number | null
}

export interface SessionInfo {
  id: string
  workspaceId: string
  topicId: string | null
  createdAt: number
  title: string | null
  episodeCount: number
}

export interface EpisodeCard {
  episodeId: string
  sessionId: string
  workspaceId: string
  seqStart: number
  seqEnd: number
  role: EpisodeRole
  /** Short excerpt. The card is a pointer, not a replacement for L0. */
  snippet: string
  contentHash: string
  score: number
  hops: number
  ledgerIds: string[]
}

export interface RecallQuery {
  cue: string
  workspaceId?: string
  crossWorkspace?: boolean
  limit?: number
  useGraph?: boolean
  useLedger?: boolean
  useLexical?: boolean
  sessionId?: string
}

export interface RecallResult {
  cue: string
  abstained: boolean
  topScore: number
  cards: EpisodeCard[]
  /** Active ledger rows that overlap the cue. Empty when the ledger is disabled. */
  decisions: LedgerEntry[]
  openLoops: LedgerEntry[]
}

export interface FileSnapshot {
  [path: string]: string
}

export interface HandoffInput {
  sessionId: string
  workspaceId: string
  cwd?: string
  /** Virtual file map used in tests, or omitted to hash `files` from `cwd`. */
  files?: FileSnapshot
  filePaths?: string[]
  gitHead?: string | null
  tokenBudget?: number
  topicId?: string | null
}

export interface DriftItem {
  path: string
  checkpointSha256: string | null
  liveSha256: string | null
}

export interface DriftReport {
  checkpointId: string
  gitHeadCheckpoint: string | null
  gitHeadLive: string | null
  gitChanged: boolean
  modified: DriftItem[]
  deleted: DriftItem[]
  added: DriftItem[]
  unchanged: string[]
}

export interface HandoffCheckpoint {
  id: string
  workspaceId: string
  sourceSession: string
  lastSeq: number
  ledgerVersion: number
  gitHead: string | null
  capsule: string
  capsuleHash: string
  files: Array<{ path: string; sha256: string }>
}

export interface BootInput {
  sessionId: string
  workspaceId: string
  checkpointId?: string
  cwd?: string
  files?: FileSnapshot
  filePaths?: string[]
  gitHead?: string | null
}

export interface BootResult {
  checkpoint: HandoffCheckpoint
  capsule: string
  capsuleHash: string
  /** Byte-stable prefix: static instructions plus the frozen capsule. */
  prefix: string
  drift: DriftReport
}

export interface RestoreQuery {
  sessionId: string
  seqStart?: number
  seqEnd?: number
}

export interface LedgerQuery {
  workspaceId?: string
  sessionId?: string
  kind?: LedgerKind
  activeOnly?: boolean
  text?: string
  topicId?: string
}

export interface RuntimeCheck {
  ok: boolean
  node: string
  sqlite: boolean
  fts5: boolean
  trigram: boolean
  segmenter: boolean
  message: string
}

export interface EmbeddingProvider {
  readonly model: string
  embed(texts: string[]): Promise<number[][]>
}

export interface Consolidator {
  readonly name: string
  consolidate(input: ConsolidationInput): Promise<ConsolidationDraft[]>
}

export interface ConsolidationInput {
  /** Byte-stable system prompt. Must not contain timestamps. */
  staticPrefix: string
  /** Frozen digest of ledger rows already admitted. */
  frozenLedgerDigest: string
  episodes: Episode[]
}

export interface ConsolidationDraft {
  kind: LedgerKind
  statement: string
  payload?: Record<string, unknown>
  evidenceEpisodeIds: string[]
  topicId?: string | null
  supersedes?: string | null
  closeStatement?: string | null
}

export interface HippocampusOptions {
  dbPath: string
  workspaceId?: string
  crossWorkspaceSearch?: boolean
  consolidator?: 'heuristic' | 'llm' | Consolidator
  embeddingProvider?: EmbeddingProvider | null
  tokenBudget?: number
  /** DeepSeek model id used by the LLM consolidator. */
  llmModel?: string
  apiKey?: string
  apiBase?: string
  fetchImpl?: typeof fetch
  /** Override the clock. Defaults to Date.now. Tests pass a fixed function. */
  now?: () => number
}

export interface MemoryStats {
  episodes: number
  ledger: number
  activeLedger: number
  sessions: number
  nodes: number
  edges: number
  checkpoints: number
  ledgerVersion: number
  cacheHits: number
  cacheMisses: number
  cacheHitRate: number
  prefixImmutable: boolean
}

export interface GraphNode {
  id: string
  workspaceId: string
  kind: 'entity' | 'episode' | 'ledger' | 'session'
  label: string
  sessionId: string | null
  refId: string | null
  tokens: string[]
}

export interface GraphEdge {
  src: string
  dst: string
  kind: EdgeKind
  weight: number
}
