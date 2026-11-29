import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Hippocampus, type DriftReport, type EpisodeRole, type HandoffCheckpoint } from '@dsh-ctxpatch/core'
import { CtxPatchCompaction } from './compaction.js'
import {
  eventText,
  preStepText,
  type CommandRegistration,
  type DshContext,
  type PreStepEvent,
  type SessionEvent,
  type SessionHandle,
  type ToolRegistration,
} from './host.js'
import { isHandoffPhrase } from './phrases.js'
import { HIPPOCAMPUS_SECTION, SECTION_NAME } from './prompt.js'

export interface Config {
  dbPath?: string
  crossWorkspaceSearch?: boolean
  consolidator?: 'heuristic' | 'llm'
  tokenBudget?: number
  llmModel?: string
  workspaceId?: string
}

export const name = 'dsh-ctxpatch'
export const inject = ['tools', 'commands', 'systemPrompt'] as const

/** Source kind integrators must declare on dsh MessageSourceMap. */
export const CTX_PATCH_SOURCE = { kind: 'ctxpatch' } as const

const HINT_SCORE = 1

export function defaultDbPath(): string {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'ctxpatch', 'memory.db')
}

function workspaceOf(session: SessionHandle | undefined, config: Config): string {
  return session?.workspaceId || config.workspaceId || 'default'
}

export function apply(ctx: DshContext, config: Config = {}): { engine: Hippocampus; compaction: CtxPatchCompaction } {
  const dbPath = config.dbPath || defaultDbPath()
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const engine = new Hippocampus({
    dbPath,
    crossWorkspaceSearch: config.crossWorkspaceSearch ?? false,
    consolidator: config.consolidator ?? 'heuristic',
    tokenBudget: config.tokenBudget ?? 3200,
    llmModel: config.llmModel ?? 'deepseek-flash',
  })
  const compaction = new CtxPatchCompaction(engine)
  const pending = new Map<string, string>()
  const boots = new Map<string, { capsule: string; driftText: string; prefix: string }>()
  const injected = new Set<string>()
  let lastDrift: DriftReport | null = null
  let activeWorkspace = config.workspaceId ?? 'default'

  ctx.effect(() => () => engine.close())

  ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: 640,
    text: HIPPOCAMPUS_SECTION,
    interpolate: false,
    retirement: 'Hippocampus recall instructions no longer apply.',
  })

  ctx.on('session/created', (session: SessionHandle) => {
    const workspaceId = workspaceOf(session, config)
    activeWorkspace = workspaceId
    const checkpointId = pending.get(workspaceId)
    if (!checkpointId || boots.has(session.id)) return
    const paths = engine.queryLedger({ workspaceId, kind: 'artifact', activeOnly: true })
      .map(entry => typeof entry.payload.path === 'string' ? entry.payload.path : entry.statement)
    const boot = engine.bootSession({
      sessionId: session.id,
      workspaceId,
      checkpointId,
      cwd: session.cwd,
      filePaths: paths,
    })
    const driftLines = [
      ...boot.drift.modified.map(item => `modified ${item.path}`),
      ...boot.drift.deleted.map(item => `deleted ${item.path}`),
      ...boot.drift.added.map(item => `added ${item.path}`),
    ]
    const driftText = driftLines.length > 0
      ? `[[ctxpatch-drift]]\n${driftLines.join('\n')}`
      : '[[ctxpatch-drift]] unchanged'
    boots.set(session.id, { capsule: boot.capsule, driftText, prefix: boot.prefix })
    lastDrift = boot.drift
  })

  ctx.on('session/event', (session: SessionHandle, event: SessionEvent) => {
    activeWorkspace = workspaceOf(session, config)
    const parsed = eventText(event)
    if (!parsed) return
    engine.ingestEvent({
      sessionId: session.id,
      workspaceId: workspaceOf(session, config),
      seq: parsed.seq,
      role: parsed.role as EpisodeRole,
      content: parsed.content,
      toolCalls: parsed.toolCalls,
      topicId: session.title ?? null,
    })
  })

  ctx.on('agent/pre-step', async (event: PreStepEvent, next?: () => unknown) => {
    const text = preStepText(event)
    const session = event.session
    const workspaceId = workspaceOf(session, config)
    activeWorkspace = workspaceId
    const boot = session ? boots.get(session.id) : undefined
    if (boot && session && event.agent && !injected.has(session.id)) {
      injected.add(session.id)
      event.agent.inject({
        content: [{ type: 'text', text: boot.capsule }],
        source: CTX_PATCH_SOURCE,
      })
      event.agent.inject({
        content: [{ type: 'text', text: boot.driftText }],
        source: CTX_PATCH_SOURCE,
      })
    }
    if (text && session && isHandoffPhrase(text)) {
      await engine.consolidate(workspaceId)
      const paths = engine.queryLedger({ workspaceId, kind: 'artifact', activeOnly: true })
        .map(entry => typeof entry.payload.path === 'string' ? entry.payload.path : entry.statement)
      const checkpoint = await engine.handoff({
        sessionId: session.id,
        workspaceId,
        cwd: session.cwd,
        filePaths: paths,
        tokenBudget: config.tokenBudget ?? 3200,
      })
      pending.set(workspaceId, checkpoint.id)
    } else if (text && event.agent && !isHandoffPhrase(text)) {
      const recalled = await engine.recall({
        cue: text,
        workspaceId,
        crossWorkspace: config.crossWorkspaceSearch ?? false,
        limit: 3,
      })
      const top = recalled.cards[0]
      if (!recalled.abstained && top && top.score >= HINT_SCORE) {
        event.agent.inject({
          content: [{
            type: 'text',
            text: `[[ctxpatch-hint session=${top.sessionId} seq=${top.seqStart}-${top.seqEnd} sha=${top.contentHash.slice(0, 12)}]]`,
          }],
          source: CTX_PATCH_SOURCE,
        })
      }
    }
    return typeof next === 'function' ? next() : undefined
  })

  for (const command of createCommands(engine, config, pending, () => lastDrift)) ctx.commands.register(command)
  for (const tool of createTools(engine, () => activeWorkspace, config)) ctx.tools.register(tool)
  ctx.compaction?.registerBackend(compaction)
  return { engine, compaction }
}

function createCommands(
  engine: Hippocampus,
  config: Config,
  pending: Map<string, string>,
  driftOf: () => DriftReport | null,
): CommandRegistration[] {
  return [
    {
      definitionId: 'dsh-ctxpatch/handoff',
      name: 'handoff',
      description: '把当前会话冻结成工作记忆胶囊，供下一个会话无损续接。',
      handler: async (invocation) => {
        const session = invocation.session
        if (!session) return { kind: 'error', text: '没有活动会话。' }
        const workspaceId = workspaceOf(session, config)
        const checkpoint = await engine.handoff({
          sessionId: session.id,
          workspaceId,
          cwd: session.cwd,
          tokenBudget: config.tokenBudget ?? 3200,
        })
        pending.set(workspaceId, checkpoint.id)
        return { kind: 'success', text: formatCheckpoint(checkpoint) }
      },
    },
    {
      definitionId: 'dsh-ctxpatch/recall',
      name: 'recall',
      description: '按线索或会话号做多跳联想回忆。',
      handler: async (invocation) => {
        const cue = invocation.rawInput.trim()
        if (!cue) return { kind: 'error', text: '用法：/recall <线索或会话>' }
        const workspaceId = workspaceOf(invocation.session, config)
        const bySession = engine.listSessions(config.crossWorkspaceSearch ? undefined : workspaceId)
          .find(session => session.id === cue)
        if (bySession) {
          const episodes = engine.restore({ sessionId: bySession.id })
          const lines = episodes.slice(0, 8).map(episode => `${episode.seqStart} ${episode.role} ${episode.contentHash.slice(0, 8)}`)
          return { kind: 'success', text: lines.join('\n') || '该会话还没有回合。' }
        }
        const recalled = await engine.recall({ cue, workspaceId, crossWorkspace: config.crossWorkspaceSearch ?? false })
        if (recalled.abstained) return { kind: 'success', text: '没有对应的情景记忆。' }
        return { kind: 'success', text: recalled.cards.map(card => `${card.sessionId}#${card.seqStart} ${card.snippet}`).join('\n') }
      },
    },
    {
      definitionId: 'dsh-ctxpatch/ctx-status',
      name: 'ctx-status',
      description: '记忆规模、活动检查点、工作区漂移和前缀缓存命中率。',
      handler: (invocation) => {
        const session = invocation.session
        const workspaceId = workspaceOf(session, config)
        const stats = engine.stats()
        const sessions = engine.listSessions(workspaceId)
        const checkpointId = pending.get(workspaceId) ?? 'none'
        const paths = engine.queryLedger({ workspaceId, kind: 'artifact', activeOnly: true })
          .map(entry => typeof entry.payload.path === 'string' ? entry.payload.path : entry.statement)
        const drift = checkpointId !== 'none' && session?.cwd
          ? engine.detectDrift(checkpointId, { cwd: session.cwd, filePaths: paths })
          : driftOf()
        return {
          kind: 'success',
          text: [
            `episodes: ${stats.episodes}`,
            `ledger: ${stats.activeLedger}/${stats.ledger}`,
            `sessions: ${sessions.length}`,
            `graph: ${stats.nodes} nodes, ${stats.edges} edges`,
            `checkpoint: ${checkpointId}`,
            `drift_modified: ${drift?.modified.length ?? 0}`,
            `drift_deleted: ${drift?.deleted.length ?? 0}`,
            `drift_added: ${drift?.added.length ?? 0}`,
            `cache_hit_rate: ${stats.cacheHitRate.toFixed(3)}`,
            `prefix_immutable: ${stats.prefixImmutable}`,
            `cross_workspace: ${config.crossWorkspaceSearch ?? false}`,
          ].join('\n'),
        }
      },
    },
  ]
}

function createTools(engine: Hippocampus, workspace: () => string, config: Config): ToolRegistration[] {
  return [
    {
      name: 'ctx_recall',
      description: 'Multi-hop associative recall. Returns compact episode cards, never a narrative summary.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['cue'],
        properties: {
          cue: { type: 'string', minLength: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 20 },
        },
      },
      execute: async (args) => {
        const cue = String(args.cue ?? '')
        const limit = typeof args.limit === 'number' ? args.limit : 5
        return engine.recall({
          cue,
          workspaceId: workspace(),
          crossWorkspace: config.crossWorkspaceSearch ?? false,
          limit,
        })
      },
    },
    {
      name: 'ctx_restore',
      description: 'Lossless verbatim restoration of turns by session id and inclusive seq range.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['sessionId'],
        properties: {
          sessionId: { type: 'string', minLength: 1 },
          seqStart: { type: 'integer', minimum: 0 },
          seqEnd: { type: 'integer', minimum: 0 },
        },
      },
      execute: (args) => engine.restore({
        sessionId: String(args.sessionId ?? ''),
        seqStart: typeof args.seqStart === 'number' ? args.seqStart : undefined,
        seqEnd: typeof args.seqEnd === 'number' ? args.seqEnd : undefined,
      }),
    },
    {
      name: 'ctx_ledger',
      description: 'Query the structured session ledger. Set activeOnly to hide superseded or closed rows.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['goal', 'decision', 'open_loop', 'artifact', 'hypothesis', 'constraint', 'glossary', 'resume_point'] },
          activeOnly: { type: 'boolean' },
          text: { type: 'string' },
          sessionId: { type: 'string' },
        },
      },
      execute: (args) => engine.queryLedger({
        workspaceId: workspace(),
        kind: typeof args.kind === 'string' ? args.kind as 'decision' : undefined,
        activeOnly: args.activeOnly === true,
        text: typeof args.text === 'string' ? args.text : undefined,
        sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
      }),
    },
    {
      name: 'ctx_sessions',
      description: 'List remembered sessions for this workspace.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          workspaceId: { type: 'string' },
        },
      },
      execute: (args) => engine.listSessions(typeof args.workspaceId === 'string' ? args.workspaceId : workspace()),
    },
  ]
}

function formatCheckpoint(checkpoint: HandoffCheckpoint): string {
  return [
    `checkpoint: ${checkpoint.id}`,
    `capsule_sha: ${checkpoint.capsuleHash.slice(0, 16)}`,
    `covered_seq: ${checkpoint.lastSeq}`,
    `ledger_version: ${checkpoint.ledgerVersion}`,
    `files: ${checkpoint.files.length}`,
  ].join('\n')
}
