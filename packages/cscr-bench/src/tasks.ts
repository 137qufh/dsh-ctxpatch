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
