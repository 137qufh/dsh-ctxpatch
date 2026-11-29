import { frozenPrefix, compileCapsule } from './capsule.js'
import { CacheDisciplineTracker, STATIC_SYSTEM_INSTRUCTIONS } from './cache.js'
import { diffFiles, hashSnapshot, readFilesFromDisk, readGitHead } from './drift.js'
import { contentHash, sha256 } from './hash.js'
import { topicFromStatement } from './heuristic.js'
import { completeNeighbors, cosine, personalizedPageRank } from './ppr.js'
import { entityNodeId, ledgerId, MemoryStore } from './store.js'
import { jaccard, overlapScore, snippet, tokenize } from './tokens.js'
import { frozenLedgerDigest, HeuristicConsolidator, LLM_CONSOLIDATOR_SYSTEM, LlmConsolidator } from './llm.js'
import type { Consolidator } from './types.js'
import type {
  BootInput,
  BootResult,
  DriftReport,
  EmbeddingProvider,
  Episode,
  EpisodeCard,
  FileSnapshot,
  HandoffCheckpoint,
  HandoffInput,
  HippocampusOptions,
  IngestEventInput,
  LedgerEntry,
  LedgerQuery,
  MemoryStats,
  RecallQuery,
  RecallResult,
  RestoreQuery,
} from './types.js'

const RECONSOLIDATION = 1.05

function resolveFiles(input: { cwd?: string; files?: FileSnapshot; filePaths?: string[] }): FileSnapshot {
  if (input.files) return input.files
  if (input.cwd && input.filePaths && input.filePaths.length > 0) return readFilesFromDisk(input.cwd, input.filePaths)
  return {}
}

function resolveGit(input: { cwd?: string; gitHead?: string | null }): string | null {
  if (input.gitHead !== undefined) return input.gitHead
  if (input.cwd) return readGitHead(input.cwd)
  return null
}

export class Hippocampus {
  readonly store: MemoryStore
  readonly cache = new CacheDisciplineTracker()
  readonly options: HippocampusOptions
  private closed = false
  private readonly consolidator: Consolidator
  private readonly embeddings: EmbeddingProvider | null
  private readonly now: () => number

  constructor(options: HippocampusOptions) {
    this.options = options
    this.store = new MemoryStore(options.dbPath)
    this.embeddings = options.embeddingProvider ?? null
    this.now = options.now ?? Date.now
    if (options.consolidator && typeof options.consolidator !== 'string') {
      this.consolidator = options.consolidator
    } else if (options.consolidator === 'llm') {
      this.consolidator = new LlmConsolidator({
        apiKey: options.apiKey,
        model: options.llmModel ?? 'deepseek-flash',
        apiBase: options.apiBase,
        fetchImpl: options.fetchImpl,
      })
    } else {
      this.consolidator = new HeuristicConsolidator()
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.store.close()
  }

  ingestEvent(input: IngestEventInput): Episode {
    const seqStart = input.seqStart ?? input.seq ?? 0
    const seqEnd = input.seqEnd ?? input.seq ?? seqStart
    const toolCalls = input.toolCalls ?? null
    const hash = contentHash(input.role, input.content, toolCalls)
    const existing = this.store.findEpisode(input.sessionId, seqStart, seqEnd, hash)
    if (existing) return existing
    const tokens = tokenize(input.content).tokens
    const episode: Episode = {
      id: `ep_${sha256(`${input.sessionId}|${seqStart}|${seqEnd}|${hash}`).slice(0, 24)}`,
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      seqStart,
      seqEnd,
      role: input.role,
      content: input.content,
      toolCalls,
      contentHash: hash,
      timestamp: input.timestamp ?? this.now(),
      topicId: input.topicId ?? null,
    }
    this.store.transaction(() => {
      this.store.ensureSession({
        id: input.sessionId,
        workspaceId: input.workspaceId,
        topicId: input.topicId ?? null,
        createdAt: episode.timestamp,
      })
      this.store.insertEpisode(episode, tokens)
      this.linkEpisode(episode, tokens)
    })
    return episode
  }

  private linkEpisode(episode: Episode, tokens: string[]): void {
    const sessionNode = `ses:${episode.sessionId}`
    const episodeNode = `epn:${episode.id}`
    this.store.upsertNode({
      id: sessionNode,
      workspaceId: episode.workspaceId,
      kind: 'session',
      label: episode.sessionId,
      sessionId: episode.sessionId,
      refId: episode.sessionId,
      tokens: [],
    })
    this.store.upsertNode({
      id: episodeNode,
      workspaceId: episode.workspaceId,
      kind: 'episode',
      label: snippet(episode.content, 40),
      sessionId: episode.sessionId,
      refId: episode.id,
      tokens,
    })
    this.store.upsertEdge({ src: sessionNode, dst: episodeNode, kind: 'mentions', weight: 1 })
    const previous = this.store.listEpisodes({ sessionId: episode.sessionId })
      .filter(item => item.id !== episode.id)
      .at(-1)
    if (previous) {
      this.store.upsertEdge({ src: `epn:${previous.id}`, dst: episodeNode, kind: 'follows', weight: 0.2 })
    }
    const entityIds: string[] = []
    for (const token of tokens.slice(0, 24)) {
      const id = entityNodeId(episode.workspaceId, token)
      entityIds.push(id)
      this.store.upsertNode({
        id,
        workspaceId: episode.workspaceId,
        kind: 'entity',
        label: token,
        sessionId: null,
        refId: token,
        tokens: [token],
      })
      this.store.upsertEdge({ src: id, dst: episodeNode, kind: 'mentions', weight: 1 })
    }
    const limited = entityIds.slice(0, 12)
    for (let i = 0; i < limited.length; i += 1) {
      for (let j = i + 1; j < limited.length; j += 1) {
        const src = limited[i]
        const dst = limited[j]
        if (src && dst) this.store.upsertEdge({ src, dst, kind: 'co_occurs', weight: 1 })
      }
    }
  }

  async consolidate(workspaceId?: string): Promise<{ created: number; invalidated: number; ledgerVersion: number }> {
    const pending = this.store.listEpisodes({ workspaceId, pendingOnly: true })
    if (pending.length === 0) {
      return { created: 0, invalidated: 0, ledgerVersion: this.store.ledgerVersion() }
    }
    const active = this.store.listLedger({ workspaceId, activeOnly: true })
    const digest = frozenLedgerDigest(active.map(entry => `${entry.kind}\t${entry.statement}`))
    const drafts = await this.consolidator.consolidate({
      staticPrefix: LLM_CONSOLIDATOR_SYSTEM,
      frozenLedgerDigest: digest,
      episodes: pending,
    })
    let created = 0
    let invalidated = 0
    this.store.transaction(() => {
      for (const draft of drafts) {
        if (draft.closeStatement) {
          invalidated += this.closeLoops(draft.closeStatement, workspaceId, draft.evidenceEpisodeIds[0])
          continue
        }
        const evidence = draft.evidenceEpisodeIds
          .map(id => this.store.getEpisode(id))
          .filter((episode): episode is Episode => episode !== null)
        const source = evidence[0]
        if (!source) continue
        const entry: LedgerEntry = {
          id: ledgerId(source.workspaceId, draft.kind, draft.statement),
          workspaceId: source.workspaceId,
          sessionId: source.sessionId,
          topicId: draft.topicId ?? source.topicId ?? topicFromStatement(draft.statement),
          kind: draft.kind,
          statement: draft.statement,
          payload: draft.payload ?? { statement: draft.statement },
          evidenceEpisodeIds: evidence.map(episode => episode.id),
          validFrom: source.timestamp,
          invalidAt: null,
        }
        const before = this.store.ledgerById(entry.id)
        this.store.insertLedger(entry)
        if (!before) {
          created += 1
          this.linkLedger(entry)
        }
        if (draft.supersedes) invalidated += this.applySupersedes(entry, draft.supersedes)
        if (draft.kind === 'glossary') this.linkGlossary(entry)
        if (draft.kind === 'artifact') this.linkArtifact(entry)
      }
      this.store.markConsolidated(pending.map(episode => episode.id))
      this.store.bumpLedgerVersion()
    })
    return { created, invalidated, ledgerVersion: this.store.ledgerVersion() }
  }

  private linkLedger(entry: LedgerEntry): void {
    const nodeId = `ldn:${entry.id}`
    const tokens = tokenize(entry.statement).tokens
    this.store.upsertNode({
      id: nodeId,
      workspaceId: entry.workspaceId,
      kind: 'ledger',
      label: entry.statement,
      sessionId: entry.sessionId,
      refId: entry.id,
      tokens,
    })
    for (const episodeId of entry.evidenceEpisodeIds) {
      this.store.upsertEdge({ src: nodeId, dst: `epn:${episodeId}`, kind: 'mentions', weight: 1 })
    }
    for (const token of tokens.slice(0, 12)) {
      const entity = entityNodeId(entry.workspaceId, token)
      this.store.upsertNode({
        id: entity,
        workspaceId: entry.workspaceId,
        kind: 'entity',
        label: token,
        sessionId: null,
        refId: token,
        tokens: [token],
      })
      this.store.upsertEdge({ src: entity, dst: nodeId, kind: 'mentions', weight: 1 })
    }
  }

  private linkGlossary(entry: LedgerEntry): void {
    const term = typeof entry.payload.term === 'string' ? entry.payload.term : ''
    const definition = typeof entry.payload.definition === 'string' ? entry.payload.definition : ''
    const left = tokenize(term).tokens
    const right = tokenize(definition).tokens
    for (const a of left) {
      for (const b of right) {
        if (a === b) continue
        this.store.upsertEdge({
          src: entityNodeId(entry.workspaceId, a),
          dst: entityNodeId(entry.workspaceId, b),
          kind: 'synonym',
          weight: 1.4,
        })
      }
    }
  }

  private linkArtifact(entry: LedgerEntry): void {
    const path = typeof entry.payload.path === 'string' ? entry.payload.path : entry.statement
    const artifactNode = `ldn:${entry.id}`
    const fileNode = entityNodeId(entry.workspaceId, path.toLowerCase())
    this.store.upsertNode({
      id: fileNode,
      workspaceId: entry.workspaceId,
      kind: 'entity',
      label: path.toLowerCase(),
      sessionId: null,
      refId: path,
      tokens: tokenize(path).tokens,
    })
    this.store.upsertEdge({ src: artifactNode, dst: fileNode, kind: 'implements', weight: 1.6 })
  }

  private applySupersedes(entry: LedgerEntry, needle: string): number {
    const active = this.store.listLedger({
      workspaceId: entry.workspaceId,
      kind: 'decision',
      activeOnly: true,
    })
    let count = 0
    const probe = needle.toLowerCase()
    for (const previous of active) {
      if (previous.id === entry.id) continue
      if (!previous.statement.toLowerCase().includes(probe)) continue
      this.store.invalidateLedger(previous.id, entry.validFrom, 'superseded')
      this.store.upsertEdge({ src: `ldn:${entry.id}`, dst: `ldn:${previous.id}`, kind: 'supersedes', weight: 1.5 })
      count += 1
    }
    return count
  }

  private closeLoops(statement: string, workspaceId: string | undefined, evidenceId: string | undefined): number {
    const loops = this.store.listLedger({ workspaceId, kind: 'open_loop', activeOnly: true })
    const probe = statement.trim()
    let count = 0
    const evidence = evidenceId ? this.store.getEpisode(evidenceId) : null
    for (const loop of loops) {
      if (loop.statement.trim() !== probe && !loop.statement.includes(probe) && !probe.includes(loop.statement)) continue
      this.store.invalidateLedger(loop.id, evidence?.timestamp ?? this.now(), 'closed')
      count += 1
    }
    return count
  }

  async handoff(input: HandoffInput): Promise<HandoffCheckpoint> {
    await this.consolidate(input.workspaceId)
    const episodes = this.store.listEpisodes({ workspaceId: input.workspaceId })
    const sessionEpisodes = episodes.filter(episode => episode.sessionId === input.sessionId)
    const lastSeq = sessionEpisodes.reduce((max, episode) => Math.max(max, episode.seqEnd), 0)
    const decisions = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'decision', activeOnly: true })
    const openLoops = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'open_loop', activeOnly: true })
    const constraints = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'constraint', activeOnly: true })
    const glossary = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'glossary', activeOnly: true })
    const artifacts = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'artifact', activeOnly: true })
    const resumes = this.store.listLedger({ workspaceId: input.workspaceId, kind: 'resume_point', activeOnly: true })
    const files = hashSnapshot(resolveFiles(input))
    const gitHead = resolveGit(input)
    this.stampArtifacts(input.workspaceId, files, gitHead)
    const compiled = compileCapsule({
      workspaceId: input.workspaceId,
      sourceSession: input.sessionId,
      lastSeq,
      ledgerVersion: this.store.ledgerVersion(),
      gitHead,
      decisions,
      openLoops,
      resume: resumes.at(-1) ?? null,
      constraints,
      glossary,
      artifacts,
      episodes,
      tokenBudget: input.tokenBudget ?? this.options.tokenBudget ?? 3200,
    })
    const checkpoint: HandoffCheckpoint = {
      id: `ck_${sha256(`${input.workspaceId}|${input.sessionId}|${lastSeq}|${compiled.hash}`).slice(0, 20)}`,
      workspaceId: input.workspaceId,
      sourceSession: input.sessionId,
      lastSeq,
      ledgerVersion: this.store.ledgerVersion(),
      gitHead,
      capsule: compiled.text,
      capsuleHash: compiled.hash,
      files,
    }
    const existing = this.store.getCheckpoint(checkpoint.id)
    if (!existing) this.store.saveCheckpoint(checkpoint, this.now())
    return existing ?? checkpoint
  }

  private stampArtifacts(workspaceId: string, files: Array<{ path: string; sha256: string }>, gitHead: string | null): void {
    const byPath = new Map(files.map(file => [file.path, file.sha256]))
    const artifacts = this.store.listLedger({ workspaceId, kind: 'artifact', activeOnly: true })
    for (const artifact of artifacts) {
      const path = typeof artifact.payload.path === 'string' ? artifact.payload.path : artifact.statement
      const digest = byPath.get(path)
      if (!digest && !gitHead) continue
      const payload = {
        ...artifact.payload,
        sha256: digest ?? artifact.payload.sha256 ?? null,
        gitHead,
      }
      this.store.updateLedgerPayload(artifact.id, payload)
    }
  }

  bootSession(input: BootInput): BootResult {
    const checkpoint = input.checkpointId
      ? this.store.getCheckpoint(input.checkpointId)
      : this.store.latestCheckpoint(input.workspaceId)
    if (!checkpoint) throw new Error(`no handoff checkpoint for workspace ${input.workspaceId}`)
    const prior = this.store.getBoot(input.sessionId)
    const prefix = prior?.prefix ?? frozenPrefix(checkpoint.capsule)
    if (!prior) this.store.saveBoot(input.sessionId, checkpoint.id, checkpoint.capsuleHash, prefix)
    this.cache.observePrefix(input.sessionId, prefix)
    const liveFiles = hashSnapshot(resolveFiles(input))
    const drift = diffFiles(
      checkpoint.id,
      checkpoint.files,
      liveFiles,
      checkpoint.gitHead,
      resolveGit(input),
    )
    return {
      checkpoint,
      capsule: checkpoint.capsule,
      capsuleHash: checkpoint.capsuleHash,
      prefix,
      drift,
    }
  }

  detectDrift(checkpointId: string, live: { cwd?: string; files?: FileSnapshot; filePaths?: string[]; gitHead?: string | null }): DriftReport {
    const checkpoint = this.store.getCheckpoint(checkpointId)
    if (!checkpoint) throw new Error(`unknown checkpoint ${checkpointId}`)
    return diffFiles(
      checkpoint.id,
      checkpoint.files,
      hashSnapshot(resolveFiles(live)),
      checkpoint.gitHead,
      resolveGit(live),
    )
  }

  async recall(query: RecallQuery): Promise<RecallResult> {
    const cue = query.cue.trim()
    const workspaceId = query.workspaceId ?? this.options.workspaceId
    const cross = query.crossWorkspace ?? this.options.crossWorkspaceSearch ?? false
    const scoped = cross ? undefined : workspaceId
    const limit = query.limit ?? 5
    const useGraph = query.useGraph ?? true
    const useLedger = query.useLedger ?? true
    const useLexical = query.useLexical ?? true
    const parsed = tokenize(cue)
    const lexical = useLexical ? this.lexicalHits(parsed.tokens, parsed.identifiers, scoped) : new Map<string, number>()

    const graph = this.store.loadGraph(scoped)
    const seeds = new Map<string, number>()
    if (useGraph) {
      for (const node of graph.nodes) {
        if (node.kind === 'entity' && parsed.tokens.includes(node.label)) {
          const weight = scoped ? this.store.idf(node.workspaceId, node.label) : 2
          seeds.set(node.id, (seeds.get(node.id) ?? 0) + weight)
        }
        if (node.kind === 'episode' && node.refId && lexical.has(node.refId)) {
          seeds.set(node.id, (seeds.get(node.id) ?? 0) + (lexical.get(node.refId) ?? 0))
        }
      }
    }
    let rank = new Map<string, number>()
    if (useGraph && seeds.size > 0) {
      rank = completeNeighbors(graph, personalizedPageRank(graph, seeds), 12)
      rank = this.separatePatterns(graph, rank, parsed.tokens)
    }

    const episodeScore = new Map<string, number>()
    for (const [id, score] of lexical) episodeScore.set(id, score)
    const maxPpr = Math.max(0, ...rank.values())
    for (const node of graph.nodes) {
      if (node.kind !== 'episode' || !node.refId) continue
      const graphScore = maxPpr > 0 ? ((rank.get(node.id) ?? 0) / maxPpr) * 4 : 0
      if (!useGraph) continue
      episodeScore.set(node.refId, (useLexical ? episodeScore.get(node.refId) ?? 0 : 0) + graphScore)
    }

    if (useGraph && seeds.size > 0) {
      const bonus = associativeHopBonus(graph, seeds, lexical)
      for (const [episodeId, score] of bonus) {
        episodeScore.set(episodeId, Math.max(episodeScore.get(episodeId) ?? 0, score))
      }
    }

    let ranked = [...episodeScore.entries()]
      .map(([episodeId, score]) => ({ episodeId, score }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || a.episodeId.localeCompare(b.episodeId))

    if (this.embeddings && ranked.length > 1) {
      ranked = await this.rerank(cue, ranked)
    }

    const best = ranked[0]?.score ?? 0
    const named = parsed.identifiers.map(token => token.toLowerCase()).filter(token => token.length >= 3)
    const scopedWorkspace = cross ? undefined : workspaceId
    const namedMiss = scopedWorkspace !== undefined && named.length > 0
      && named.every(token => this.store.tokenDocumentFrequency(scopedWorkspace, token) === 0)
    const abstained = namedMiss || ranked.length === 0 || best < 0.35
    const decisions = useLedger ? this.matchLedger(scoped, 'decision', parsed.tokens, true) : []
    const openLoops = useLedger ? this.matchLedger(scoped, 'open_loop', parsed.tokens, true) : []
    if (abstained) {
      return { cue, abstained: true, topScore: best, cards: [], decisions, openLoops }
    }

    const cards: EpisodeCard[] = []
    for (const hit of ranked.slice(0, limit)) {
      const episode = this.store.getEpisode(hit.episodeId)
      if (!episode) continue
      if (query.sessionId && episode.sessionId !== query.sessionId) continue
      const ledgerIds = useLedger
        ? this.store.listLedger({ workspaceId: episode.workspaceId }).filter(entry => entry.evidenceEpisodeIds.includes(episode.id)).map(entry => entry.id)
        : []
      cards.push({
        episodeId: episode.id,
        sessionId: episode.sessionId,
        workspaceId: episode.workspaceId,
        seqStart: episode.seqStart,
        seqEnd: episode.seqEnd,
        role: episode.role,
        snippet: snippet(episode.content, 96),
        contentHash: episode.contentHash,
        score: Number(hit.score.toFixed(4)),
        hops: useGraph ? this.hopsFromSeeds(graph, seeds, `epn:${episode.id}`) : 0,
        ledgerIds,
      })
    }
    this.reconsolidate(cards, graph)
    return { cue, abstained: false, topScore: cards[0]?.score ?? best, cards, decisions, openLoops }
  }

  private lexicalHits(tokens: string[], identifiers: string[], workspaceId: string | undefined): Map<string, number> {
    const hits = new Map<string, number>()
    const ids = new Set<string>()
    if (tokens.length > 0) {
      for (const id of this.store.searchFts(tokens.map(token => `"${token.replaceAll('"', '""')}"`).join(' OR '), workspaceId, 60)) {
        ids.add(id)
      }
    }
    for (const identifier of identifiers) {
      if (identifier.length < 3) continue
      for (const id of this.store.searchTrigram(identifier, workspaceId, 20)) ids.add(id)
    }
    for (const id of ids) {
      const episode = this.store.getEpisode(id)
      if (!episode) continue
      const docTokens = this.store.episodeTokens(id)
      let score = overlapScore(tokens, docTokens, token => this.store.idf(episode.workspaceId, token))
      const raw = episode.content.toLowerCase()
      for (const identifier of identifiers) {
        if (identifier.length >= 3 && raw.includes(identifier.toLowerCase())) score += 2.5
      }
      if (score > 0) hits.set(id, score)
    }
    return hits
  }

  /**
   * Pattern separation: similar decisions from different sessions stay
   * distinct nodes. The cue boosts the decision whose tokens are more
   * specific to it and dampens the near-duplicate from another session.
   */
  private separatePatterns(
    graph: { nodes: import('./types.js').GraphNode[] },
    rank: Map<string, number>,
    cueTokens: string[],
  ): Map<string, number> {
    const decisions = graph.nodes.filter(node => node.kind === 'ledger' && node.sessionId)
    const adjusted = new Map(rank)
    for (const node of decisions) {
      const rivals = decisions.filter(other => (
        other.id !== node.id
        && other.sessionId !== node.sessionId
        && jaccard(node.tokens, other.tokens) >= 0.45
      ))
      if (rivals.length === 0) continue
      const spec = overlapScore(cueTokens, node.tokens, () => 1) / Math.sqrt(node.tokens.length + 1)
      const rivalSpec = Math.max(...rivals.map(rival => (
        overlapScore(cueTokens, rival.tokens, () => 1) / Math.sqrt(rival.tokens.length + 1)
      )))
      const factor = spec >= rivalSpec ? 1.3 : 0.4
      adjusted.set(node.id, (adjusted.get(node.id) ?? 0) * factor)
      if (!node.refId) continue
      const entry = this.store.ledgerById(node.refId)
      for (const episodeId of entry?.evidenceEpisodeIds ?? []) {
        const episodeNode = `epn:${episodeId}`
        adjusted.set(episodeNode, (adjusted.get(episodeNode) ?? 0) * factor)
      }
    }
    return adjusted
  }

  private hopsFromSeeds(
    graph: { edges: import('./types.js').GraphEdge[] },
    seeds: Map<string, number>,
    target: string,
  ): number {
    if (seeds.has(target)) return 0
    const adj = new Map<string, string[]>()
    for (const edge of graph.edges) {
      const left = adj.get(edge.src) ?? []
      left.push(edge.dst)
      adj.set(edge.src, left)
      const right = adj.get(edge.dst) ?? []
      right.push(edge.src)
      adj.set(edge.dst, right)
    }
    const queue = [...seeds.keys()].map(id => ({ id, hops: 0 }))
    const seen = new Set(seeds.keys())
    for (const current of queue) {
      if (current.hops >= 6) continue
      for (const next of adj.get(current.id) ?? []) {
        if (seen.has(next)) continue
        if (next === target) return current.hops + 1
        seen.add(next)
        queue.push({ id: next, hops: current.hops + 1 })
      }
    }
    return 0
  }

  private async rerank(
    cue: string,
    ranked: Array<{ episodeId: string; score: number }>,
  ): Promise<Array<{ episodeId: string; score: number }>> {
    if (!this.embeddings) return ranked
    const head = ranked.slice(0, 20)
    const episodes = head.map(item => this.store.getEpisode(item.episodeId)?.content ?? '')
    const vectors = await this.embeddings.embed([cue, ...episodes])
    const query = vectors[0] ?? []
    const max = Math.max(...head.map(item => item.score), 1e-9)
    return head.map((item, index) => {
      const similarity = cosine(query, vectors[index + 1] ?? [])
      return { episodeId: item.episodeId, score: 0.6 * (item.score / max) + 0.4 * similarity }
    }).sort((a, b) => b.score - a.score || a.episodeId.localeCompare(b.episodeId))
  }

  private matchLedger(
    workspaceId: string | undefined,
    kind: 'decision' | 'open_loop',
    tokens: string[],
    activeOnly: boolean,
  ): LedgerEntry[] {
    return this.store.listLedger({ workspaceId, kind, activeOnly }).filter(entry => {
      const doc = tokenize(entry.statement).tokens
      return overlapScore(tokens, doc, () => 1) > 0
    })
  }

  private reconsolidate(cards: EpisodeCard[], graph: { edges: import('./types.js').GraphEdge[] }): void {
    const nodes = cards.slice(0, 3).map(card => `epn:${card.episodeId}`)
    const pairs: Array<{ src: string; dst: string }> = []
    for (const edge of graph.edges) {
      if (nodes.includes(edge.src) || nodes.includes(edge.dst)) pairs.push({ src: edge.src, dst: edge.dst })
    }
    if (pairs.length > 0) this.store.bumpEdges(pairs.slice(0, 40), RECONSOLIDATION)
  }

  restore(query: RestoreQuery): Episode[] {
    return this.store.listEpisodes({ sessionId: query.sessionId }).filter(episode => {
      if (query.seqStart !== undefined && episode.seqEnd < query.seqStart) return false
      if (query.seqEnd !== undefined && episode.seqStart > query.seqEnd) return false
      return true
    })
  }

  queryLedger(query: LedgerQuery = {}): LedgerEntry[] {
    const rows = this.store.listLedger({
      workspaceId: query.workspaceId,
      sessionId: query.sessionId,
      kind: query.kind,
      activeOnly: query.activeOnly,
      topicId: query.topicId,
    })
    if (!query.text) return rows
    const tokens = tokenize(query.text).tokens
    return rows.filter(entry => overlapScore(tokens, tokenize(entry.statement).tokens, () => 1) > 0)
  }

  listSessions(workspaceId?: string) {
    return this.store.listSessions(workspaceId)
  }

  stats(): MemoryStats {
    const counts = this.store.counts()
    return {
      ...counts,
      ledgerVersion: this.store.ledgerVersion(),
      cacheHits: this.cache.hits,
      cacheMisses: this.cache.misses,
      cacheHitRate: this.cache.hitRate(),
      prefixImmutable: this.cache.immutable,
    }
  }

  /** Probe two turns against the frozen boot prefix. The second turn should hit. */
  probePrefix(sessionId: string, suffix: string): { firstMiss: number; secondHitRate: number; immutable: boolean } {
    const boot = this.store.getBoot(sessionId)
    if (!boot) throw new Error(`session ${sessionId} has no frozen prefix`)
    this.cache.probe(sessionId, boot.prefix, suffix)
    this.cache.probe(sessionId, boot.prefix, `${suffix}\nnext`)
    return {
      firstMiss: this.cache.history.find(row => row.key === sessionId)?.missTokens ?? 0,
      secondHitRate: this.cache.secondRequestHitRate(sessionId),
      immutable: this.cache.immutable,
    }
  }
}

const ASSOCIATIVE = new Set(['mentions', 'co_occurs', 'synonym', 'implements', 'supersedes'])

/**
 * Pattern completion along rare edges.
 * High-degree entities are hubs (function words that survived the stoplist)
 * and are not expanded, so a short cue can still reach a file two or three
 * hops away without dragging in every episode that shares a common verb.
 */
function associativeHopBonus(
  graph: { nodes: import('./types.js').GraphNode[]; edges: import('./types.js').GraphEdge[] },
  seeds: Map<string, number>,
  lexical: Map<string, number>,
): Map<string, number> {
  const degree = new Map<string, number>()
  const kindOf = new Map(graph.nodes.map(node => [node.id, node.kind]))
  const adj = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (!ASSOCIATIVE.has(edge.kind)) continue
    if (kindOf.get(edge.src) === 'session' || kindOf.get(edge.dst) === 'session') continue
    const left = adj.get(edge.src) ?? []
    left.push(edge.dst)
    adj.set(edge.src, left)
    const right = adj.get(edge.dst) ?? []
    right.push(edge.src)
    adj.set(edge.dst, right)
    if (edge.kind === 'mentions') {
      degree.set(edge.src, (degree.get(edge.src) ?? 0) + 1)
      degree.set(edge.dst, (degree.get(edge.dst) ?? 0) + 1)
    }
  }
  const seedStrength = Math.max(1, ...lexical.values(), ...seeds.values())
  const bonus = new Map<string, number>()
  const seen = new Set<string>()
  const queue: Array<{ id: string; hops: number }> = []
  for (const id of seeds.keys()) {
    if (kindOf.get(id) === 'entity' && (degree.get(id) ?? 0) > 12) continue
    queue.push({ id, hops: 0 })
    seen.add(id)
  }
  for (const current of queue) {
    if (current.hops >= 4) continue
    for (const next of adj.get(current.id) ?? []) {
      if (seen.has(next)) continue
      const nextKind = kindOf.get(next)
      if (nextKind === 'entity' && (degree.get(next) ?? 0) > 12) continue
      seen.add(next)
      const hops = current.hops + 1
      if (nextKind === 'episode' && next.startsWith('epn:')) {
        const episodeId = next.slice(4)
        const score = seedStrength * (0.85 ** hops)
        bonus.set(episodeId, Math.max(bonus.get(episodeId) ?? 0, score))
      }
      queue.push({ id: next, hops })
    }
  }
  return bonus
}

export { STATIC_SYSTEM_INSTRUCTIONS }
