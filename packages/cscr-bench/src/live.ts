/**
 * Optional live runner. The offline bench does not call the network.
 * With DEEPSEEK_API_KEY, this asks deepseek-flash to answer two capsule
 * questions and checks the reply contains the planted fact.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hippocampus } from '@dsh-ctxpatch/core'
import { PROBES } from './probes.js'

const key = process.env.DEEPSEEK_API_KEY
if (!key) {
  process.stdout.write('DEEPSEEK_API_KEY is unset. Live CSCR-Bench skipped.\n')
  process.exit(0)
}

const dir = mkdtempSync(join(tmpdir(), 'cscr-live-'))
const engine = new Hippocampus({ dbPath: join(dir, 'memory.db'), tokenBudget: 3200, now: () => 1_700_000_000_000 })
try {
  const sample = PROBES.find(item => item.id === 'needle-refactor') ?? PROBES[0]
  if (!sample) throw new Error('no probe')
  for (const turn of sample.turns) {
    engine.ingestEvent({
      sessionId: turn.sessionId,
      workspaceId: sample.workspaceId,
      seq: turn.seq,
      role: turn.role,
      content: turn.content,
      timestamp: turn.timestamp,
    })
  }
  await engine.consolidate(sample.workspaceId)
  const checkpoint = await engine.handoff({
    sessionId: sample.turns[0]?.sessionId ?? 's',
    workspaceId: sample.workspaceId,
    files: {},
    gitHead: null,
    tokenBudget: 3200,
  })
  const prompt = [
    'Answer from the capsule only. If the fact is absent, say 没有对应记忆.',
    checkpoint.capsule,
    '发布密钥或重构口令是什么？只根据胶囊回答，期望包含 REFACTOR-KEY-7F3A。',
  ].join('\n\n')
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: process.env.DEEPSEEK_MODEL ?? 'deepseek-flash',
      temperature: 0,
      messages: [
        { role: 'system', content: 'You answer only from the supplied capsule.' },
        { role: 'user', content: prompt },
      ],
    }),
  })
  if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}`)
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
  const text = body.choices?.[0]?.message?.content ?? ''
  const ok = text.includes('REFACTOR-KEY-7F3A')
  process.stdout.write(`${text}\n`)
  if (!ok) {
    process.stderr.write('live grader: planted facts missing from the model reply\n')
    process.exit(1)
  }
} finally {
  engine.close()
  rmSync(dir, { recursive: true, force: true })
}
