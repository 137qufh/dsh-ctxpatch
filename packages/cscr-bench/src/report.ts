import { MODES, TASKS, type BenchReport, type Mode, type TaskId } from './evaluate.js'

const TASK_LABELS: Record<TaskId, string> = {
  'verbatim-needle': '逐字针回忆',
  'paraphrase-cue': '释义线索（稍加复习）',
  'multi-hop': '跨会话多跳',
  'decision-consistency': '决定一致性',
  'code-continuity': '代码续接',
  'open-loop': '未闭环',
  'temporal-order': '时间顺序',
  'abstention': '拒绝编造',
  'ten-session-horizon': '多次交接取回',
  'prefix-cache': '前缀缓存',
}

export function renderMarkdown(report: BenchReport): string {
  const header = ['| 任务 |', ...MODES.map(mode => ` ${mode} |`)].join('')
  const rule = ['|---|', ...MODES.map(() => '---:|')].join('')
  const lines = [header, rule]
  for (const task of TASKS) {
    const cells = MODES.map(mode => report.tasks[task][mode].toFixed(2))
    lines.push(`| ${TASK_LABELS[task]} | ${cells.join(' | ')} |`)
  }
  const macros = MODES.map(mode => report.modes[mode].macro.toFixed(3))
  lines.push(`| **宏平均** | ${macros.join(' | ')} |`)
  return [
    '# CSCR-Bench latest',
    '',
    `Seed \`${report.seed}\`. ${report.probeCount} probes. Mean capsule **${report.meanCapsuleTokens}** tokens (max ${report.maxCapsuleTokens}). Prefix-cache hit rate **${report.prefixCacheHitRate.toFixed(3)}**.`,
    '',
    ...lines,
    '',
    ...report.notes.map(note => `- ${note}`),
    '',
    'Each cell is accuracy over the probes in that task (not a single 0/1). `ctxpatch-full` keeps L0 episodes, the L1 ledger, and L2 PageRank. Ablations drop the graph or the ledger. Baselines have no lossless store.',
    '',
  ].join('\n')
}

export function macroOf(report: BenchReport, mode: Mode): number {
  return report.modes[mode].macro
}
