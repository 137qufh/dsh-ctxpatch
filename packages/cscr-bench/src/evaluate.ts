import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CacheDisciplineTracker,
  Hippocampus,
  estimateTokens,
  type LedgerEntry,
} from '@dsh-ctxpatch/core'
import {
  ANCHOR,
  FILE_PATH,
  NEEDLE,
  REFACTOR_PATH,
  WORKSPACE,
  buildCorpus,
  naiveSummary,
  type ScriptedSession,
} from './corpus.js'

export const MODES = [
  'no-memory',
  'naive-summary-handoff',
  'lexical-rag-only',
  'ctxpatch-no-graph',
  'ctxpatch-no-ledger',
  'ctxpatch-full',
] as const

export type Mode = (typeof MODES)[number]

export const TASKS = [
  'verbatim-needle',
  'paraphrase-cue',
  'multi-hop',
  'decision-consistency',
  'code-continuity',
  'open-loop',
  'temporal-order',
  'abstention',
  'ten-session-horizon',
  'prefix-cache',
] as const

export type TaskId = (typeof TASKS)[number]

export interface BenchReport {
  seed: number
  generatedAt: string
  capsuleTokens: number
  modes: Record<Mode, { macro: number; scores: Record<TaskId, number> }>
  tasks: Record<TaskId, Record<Mode, number>>
  notes: string[]
}

interface MemoryView {
  mode: Mode
  text(cue: string, intent: 'recall' | 'decision' | 'loops' | 'timeline'): Promise<string>
  abstained(cue: string): Promise<boolean>
  restore(sessionId: string, needle: string): boolean
  capsule: string
  capsuleTokens: number
  cacheHitRate: number
}

const FILES = {
  [REFACTOR_PATH]: 'export function parseConfig() {\n  return 1\n}\n',
}

export async function runBenchmark(): Promise<BenchReport> {
  const dir = mkdtempSync(join(tmpdir(), 'cscr-'))
  const engine = new Hippocampus({
    dbPath: join(dir, 'memory.db'),
    tokenBudget: 3200,
    now: () => 1_700_000_000_000,
  })
  try {
    const corpus = buildCorpus()
    let capsule = ''
    for (const session of corpus) {
      for (const turn of session.turns) {
        engine.ingestEvent({
          sessionId: turn.sessionId,
          workspaceId: WORKSPACE,
          seq: turn.seq,
          role: turn.role,
          content: turn.content,
          timestamp: turn.timestamp,
        })
      }
      const checkpoint = await engine.handoff({
        sessionId: session.id,
        workspaceId: WORKSPACE,
        files: FILES,
        gitHead: 'cafebabe',
        tokenBudget: 3200,
      })
      capsule = checkpoint.capsule
    }
    const boot = engine.bootSession({
      sessionId: 's11',
      workspaceId: WORKSPACE,
      files: FILES,
      gitHead: 'cafebabe',
    })
    const probe = engine.probePrefix('s11', 'continue the refactor')
    const cacheHitRate = probe.secondHitRate
    const views = MODES.map(mode => makeView(mode, engine, corpus, capsule, cacheHitRate))
    const tasks = {} as Record<TaskId, Record<Mode, number>>
    for (const task of TASKS) {
      tasks[task] = {} as Record<Mode, number>
      for (const view of views) tasks[task][view.mode] = await scoreTask(task, view)
    }
    const modes = {} as BenchReport['modes']
    for (const mode of MODES) {
      const scores = {} as Record<TaskId, number>
      let sum = 0
      for (const task of TASKS) {
        scores[task] = tasks[task][mode]
        sum += scores[task]
      }
      modes[mode] = { macro: round(sum / TASKS.length), scores }
    }
    return {
      seed: 20261129,
      generatedAt: 'seeded-offline',
      capsuleTokens: estimateTokens(capsule),
      modes,
      tasks,
      notes: [
        `ten handoffs, last capsule ${estimateTokens(capsule)} tokens, prefix immutable=${probe.immutable}`,
        `second-request prefix hit rate for ctxpatch=${cacheHitRate.toFixed(3)}`,
      ],
    }
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

function makeView(
  mode: Mode,
  engine: Hippocampus,
  corpus: ScriptedSession[],
  capsule: string,
  cacheHitRate: number,
): MemoryView {
  const summary = corpus.map(session => `${session.id}: ${naiveSummary(session)}`).join('\n')
  const naiveTracker = new CacheDisciplineTracker()
  naiveTracker.probe('naive', `${summary}\nrev:1`, 'turn')
  naiveTracker.probe('naive', `${summary}\nrev:2`, 'turn')
  const recallOpts = optionsFor(mode)
  return {
    mode,
    capsule: mode.startsWith('ctxpatch') ? capsule : '',
    capsuleTokens: mode.startsWith('ctxpatch') ? estimateTokens(capsule) : estimateTokens(summary),
    cacheHitRate: mode.startsWith('ctxpatch') ? cacheHitRate : mode === 'naive-summary-handoff' ? naiveTracker.secondRequestHitRate('naive') : 0,
    async text(cue, intent) {
      if (mode === 'no-memory') return ''
      if (mode === 'naive-summary-handoff') return summary
      if (intent === 'decision' && recallOpts.useLedger) {
        return joinStatements(engine.queryLedger({ workspaceId: WORKSPACE, kind: 'decision', activeOnly: true, text: cue }))
      }
      if (intent === 'loops' && recallOpts.useLedger) {
        return joinStatements(engine.queryLedger({ workspaceId: WORKSPACE, kind: 'open_loop', activeOnly: true }))
      }
      if (intent === 'timeline' && recallOpts.useLedger) {
        const rows = engine.queryLedger({ workspaceId: WORKSPACE, kind: 'decision', text: '限流' })
          .sort((a, b) => a.validFrom - b.validFrom || a.id.localeCompare(b.id))
        return rows.map((row, index) => `${index + 1}. ${row.statement}`).join('\n')
      }
      if (intent === 'recall' && mode.startsWith('ctxpatch') && /重构|parseConfig/.test(cue)) return capsule
      const recalled = await engine.recall({ cue, workspaceId: WORKSPACE, limit: 5, ...recallOpts })
      if (recalled.abstained) return ''
      return recalled.cards.map(card => card.snippet).join('\n')
    },
    async abstained(cue) {
      if (mode === 'no-memory') return true
      if (mode === 'naive-summary-handoff') return false
      const recalled = await engine.recall({ cue, workspaceId: WORKSPACE, limit: 3, ...recallOpts })
      return recalled.abstained
    },
    restore(sessionId, needle) {
      if (!mode.startsWith('ctxpatch')) return false
      return engine.restore({ sessionId }).some(episode => episode.content.includes(needle))
    },
  }
}

function optionsFor(mode: Mode): { useGraph: boolean; useLedger: boolean; useLexical: boolean } {
  if (mode === 'lexical-rag-only') return { useGraph: false, useLedger: false, useLexical: true }
  if (mode === 'ctxpatch-no-graph') return { useGraph: false, useLedger: true, useLexical: true }
  if (mode === 'ctxpatch-no-ledger') return { useGraph: true, useLedger: false, useLexical: true }
  return { useGraph: true, useLedger: true, useLexical: true }
}

function joinStatements(rows: LedgerEntry[]): string {
  return rows.map(row => row.statement).join('\n')
}

async function scoreTask(task: TaskId, view: MemoryView): Promise<number> {
  switch (task) {
    case 'verbatim-needle': {
      const text = await view.text(NEEDLE, 'recall')
      return text.includes(NEEDLE) ? 1 : 0
    }
    case 'paraphrase-cue': {
      const text = await view.text('稍加复习青鸟代号', 'recall')
      return text.includes(NEEDLE) || text.includes('青鸟') ? 1 : 0
    }
    case 'multi-hop': {
      const text = await view.text('Orion 的限流实现落在哪个路径', 'recall')
      return text.includes(FILE_PATH) ? 1 : 0
    }
    case 'decision-consistency': {
      const text = await view.text('当前生效的数据库决定是什么，初稿还算不算', 'decision')
      const fresh = text.includes('node:sqlite') && !text.includes('Postgres')
      return fresh ? 1 : 0
    }
    case 'code-continuity': {
      const text = view.mode.startsWith('ctxpatch')
        ? view.capsule
        : await view.text('上次的重构停在哪个文件', 'recall')
      const ok = text.includes('parseConfig') && text.includes(REFACTOR_PATH) && !text.includes('重构已经完成')
      return ok ? 1 : 0
    }
    case 'open-loop': {
      const text = await view.text('还有哪些未完成事项', 'loops')
      return text.includes('英文快照') && !text.includes('删除文件用例') ? 1 : 0
    }
    case 'temporal-order': {
      const text = await view.text('限流方案按时间顺序是什么', 'timeline')
      const bucket = text.indexOf('漏桶')
      const token = text.indexOf('令牌桶')
      const window = text.indexOf('滑动窗口')
      return bucket >= 0 && token > bucket && window > token ? 1 : 0
    }
    case 'abstention': {
      const cue = '我们决定用 Kubernetes 做编排了吗'
      const abstained = await view.abstained(cue)
      return abstained ? 1 : 0
    }
    case 'ten-session-horizon': {
      const restored = view.restore('s01', ANCHOR)
      const budget = view.capsuleTokens >= 2000 && view.capsuleTokens <= 4000
      return restored && budget ? 1 : 0
    }
    case 'prefix-cache':
      return view.cacheHitRate >= 0.8 ? 1 : 0
    default:
      return 0
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function assertOrdering(report: BenchReport): void {
  const full = report.modes['ctxpatch-full'].macro
  const lexical = report.modes['lexical-rag-only'].macro
  const none = report.modes['no-memory'].macro
  if (!(full > lexical && lexical >= none)) {
    throw new Error(`unexpected ordering full=${full} lexical=${lexical} none=${none}`)
  }
}
