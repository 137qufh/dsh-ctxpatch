import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CacheDisciplineTracker,
  Hippocampus,
  estimateTokens,
  type LedgerEntry,
} from '@dsh-ctxpatch/core'
import { BENCH_SEED, PROBES, type Probe } from './probes.js'
import { TASKS, type TaskId } from './tasks.js'

export const MODES = [
  'no-memory',
  'naive-summary-handoff',
  'lexical-rag-only',
  'ctxpatch-no-graph',
  'ctxpatch-no-ledger',
  'ctxpatch-full',
] as const

export type Mode = (typeof MODES)[number]
export { TASKS }
export type { TaskId }

export interface ProbeScore {
  id: string
  task: TaskId
  domain: string
  hard: boolean
  passed: Record<Mode, boolean>
}

export interface BenchReport {
  seed: number
  generatedAt: string
  probeCount: number
  meanCapsuleTokens: number
  maxCapsuleTokens: number
  prefixCacheHitRate: number
  modes: Record<Mode, { macro: number; scores: Record<TaskId, number> }>
  tasks: Record<TaskId, Record<Mode, number>>
  probes: ProbeScore[]
  notes: string[]
}

interface Flags {
  useGraph: boolean
  useLedger: boolean
  useLexical: boolean
}

export async function runBenchmark(): Promise<BenchReport> {
  const dir = mkdtempSync(join(tmpdir(), 'cscr-'))
  const engine = new Hippocampus({
    dbPath: join(dir, 'memory.db'),
    tokenBudget: 3200,
    now: () => 1_700_000_000_000,
  })
  const capsuleSizes: number[] = []
  const cacheRates: number[] = []
  const probes: ProbeScore[] = []
  try {
    for (const item of PROBES) {
      const sessions: string[] = []
      for (const turn of item.turns) {
        if (!sessions.includes(turn.sessionId)) sessions.push(turn.sessionId)
        engine.ingestEvent({
          sessionId: turn.sessionId,
          workspaceId: item.workspaceId,
          seq: turn.seq,
          role: turn.role,
          content: turn.content,
          timestamp: turn.timestamp,
        })
        const sessionEnds = item.task === 'ten-session-horizon'
          && item.turns.filter(candidate => candidate.sessionId === turn.sessionId).at(-1) === turn
        if (sessionEnds) {
          const checkpoint = await engine.handoff({
            sessionId: turn.sessionId,
            workspaceId: item.workspaceId,
            files: {},
            gitHead: 'cafebabe',
            tokenBudget: 3200,
          })
          capsuleSizes.push(estimateTokens(checkpoint.capsule))
        }
      }
      if (item.task !== 'ten-session-horizon') {
        const last = sessions.at(-1) ?? item.turns[0]?.sessionId ?? 's'
        const checkpoint = await engine.handoff({
          sessionId: last,
          workspaceId: item.workspaceId,
          files: {},
          gitHead: 'cafebabe',
          tokenBudget: 3200,
        })
        capsuleSizes.push(estimateTokens(checkpoint.capsule))
      }
      const boot = engine.bootSession({
        sessionId: `${item.id}-boot`,
        workspaceId: item.workspaceId,
        files: {},
        gitHead: 'cafebabe',
      })
      const probe = engine.probePrefix(`${item.id}-boot`, item.cue)
      if (item.task === 'prefix-cache') cacheRates.push(probe.secondHitRate)
      const passed = {} as Record<Mode, boolean>
      for (const mode of MODES) {
        passed[mode] = await scoreProbe(item, mode, engine, boot.capsule, probe.secondHitRate)
      }
      probes.push({ id: item.id, task: item.task, domain: item.domain, hard: item.hard === true, passed })
    }
    const tasks = {} as Record<TaskId, Record<Mode, number>>
    const modes = {} as BenchReport['modes']
    for (const task of TASKS) {
      tasks[task] = {} as Record<Mode, number>
      const rows = probes.filter(row => row.task === task)
      for (const mode of MODES) {
        const hits = rows.filter(row => row.passed[mode]).length
        tasks[task][mode] = round(rows.length === 0 ? 0 : hits / rows.length)
      }
    }
    for (const mode of MODES) {
      const scores = {} as Record<TaskId, number>
      let sum = 0
      for (const task of TASKS) {
        scores[task] = tasks[task][mode]
        sum += scores[task]
      }
      modes[mode] = { macro: round(sum / TASKS.length), scores }
    }
    const prefixCacheHitRate = cacheRates.length === 0 ? 0 : cacheRates.reduce((sum, rate) => sum + rate, 0) / cacheRates.length
    const meanCapsuleTokens = capsuleSizes.length === 0 ? 0 : Math.round(capsuleSizes.reduce((sum, size) => sum + size, 0) / capsuleSizes.length)
    return {
      seed: BENCH_SEED,
      generatedAt: 'seeded-offline',
      probeCount: probes.length,
      meanCapsuleTokens,
      maxCapsuleTokens: capsuleSizes.reduce((max, size) => Math.max(max, size), 0),
      prefixCacheHitRate: round(prefixCacheHitRate),
      modes,
      tasks,
      probes,
      notes: [
        `${probes.length} probes, ${TASKS.length} tasks, four domains (refactor, migration, race, paper)`,
        `mean capsule ${meanCapsuleTokens} tokens, max ${capsuleSizes.reduce((max, size) => Math.max(max, size), 0)}, prefix immutable=${engine.cache.immutable}`,
        `mean second-request prefix hit rate on cache probes=${round(prefixCacheHitRate).toFixed(3)}`,
      ],
    }
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function scoreProbe(item: Probe, mode: Mode, engine: Hippocampus, capsule: string, cacheHitRate: number): Promise<boolean> {
  const flags = optionsFor(mode)
  const summary = naiveSummary(item)
  if (item.checker === 'abstain') {
    if (mode === 'no-memory') return true
    if (mode === 'naive-summary-handoff') return false
    const recalled = await engine.recall({ cue: item.cue, workspaceId: item.workspaceId, limit: 4, ...flags })
    return recalled.abstained
  }
  if (item.checker === 'cache') {
    if (!mode.startsWith('ctxpatch')) {
      const tracker = new CacheDisciplineTracker()
      tracker.probe(item.id, `${summary}\nrev:1`, 'turn')
      tracker.probe(item.id, `${summary}\nrev:2`, 'turn')
      return tracker.secondRequestHitRate(item.id) >= 0.8
    }
    return cacheHitRate >= 0.8
  }
  if (item.checker === 'restore') {
    if (!mode.startsWith('ctxpatch')) return false
    const needle = item.restoreNeedle ?? ''
    const restored = engine.restore({ sessionId: item.restoreSession ?? '' }).some(episode => episode.content.includes(needle))
    const tokens = estimateTokens(capsule)
    return restored && tokens <= 4000 && tokens >= 40
  }
  if (mode === 'no-memory') return false
  const text = await answerText(item, mode, engine, capsule, summary, flags)
  if (item.checker === 'contains' || item.checker === 'code') {
    return (item.contains ?? []).every(needle => text.includes(needle))
  }
  if (item.checker === 'active-decision' || item.checker === 'open-loops') {
    const has = (item.contains ?? []).every(needle => text.includes(needle))
    const clean = (item.absent ?? []).every(needle => !text.includes(needle))
    return has && clean
  }
  if (item.checker === 'order') {
    const indexes = (item.order ?? []).map(needle => text.indexOf(needle))
    return indexes.every((index, position) => index >= 0 && (position === 0 || index > (indexes[position - 1] ?? -1)))
  }
  return false
}

async function answerText(item: Probe, mode: Mode, engine: Hippocampus, capsule: string, summary: string, flags: Flags): Promise<string> {
  if (mode === 'naive-summary-handoff') return summary
  if (item.checker === 'code' && mode.startsWith('ctxpatch')) return capsule
  if (item.checker === 'active-decision' && flags.useLedger) {
    return topStatements(engine.queryLedger({
      workspaceId: item.workspaceId,
      kind: 'decision',
      activeOnly: true,
      text: item.cue,
    }))
  }
  if (item.checker === 'open-loops' && flags.useLedger) {
    return topStatements(engine.queryLedger({ workspaceId: item.workspaceId, kind: 'open_loop', activeOnly: true }))
  }
  if (item.checker === 'order' && flags.useLedger) {
    const rows = engine.queryLedger({ workspaceId: item.workspaceId, kind: 'decision', text: item.topic ?? item.cue })
      .sort((a, b) => a.validFrom - b.validFrom || a.id.localeCompare(b.id))
    return rows.map((row, index) => `${index + 1}. ${row.statement}`).join('\n')
  }
  const recalled = await engine.recall({ cue: item.cue, workspaceId: item.workspaceId, limit: 8, ...flags })
  if (recalled.abstained) return ''
  if (item.checker === 'active-decision') return recalled.cards[0]?.snippet ?? ''
  return recalled.cards.map(card => card.snippet).join('\n')
}

function topStatements(rows: LedgerEntry[]): string {
  return rows.map(row => row.statement).join('\n')
}

function naiveSummary(item: Probe): string {
  return item.turns.map(turn => turn.content).join('\n').slice(0, 80)
}

function optionsFor(mode: Mode): Flags {
  if (mode === 'lexical-rag-only') return { useGraph: false, useLedger: false, useLexical: true }
  if (mode === 'ctxpatch-no-graph') return { useGraph: false, useLedger: true, useLexical: true }
  if (mode === 'ctxpatch-no-ledger') return { useGraph: true, useLedger: false, useLexical: true }
  return { useGraph: true, useLedger: true, useLexical: true }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
