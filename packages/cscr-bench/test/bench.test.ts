import assert from 'node:assert/strict'
import test from 'node:test'
import { runBenchmark } from '../src/evaluate.js'

test('ctxpatch-full beats lexical retrieval and keeps the hard tasks', async () => {
  const report = await runBenchmark()
  const full = report.modes['ctxpatch-full']
  const lexical = report.modes['lexical-rag-only']
  const naive = report.modes['naive-summary-handoff']
  const none = report.modes['no-memory']
  assert.ok(full.macro > lexical.macro, `full ${full.macro} vs lexical ${lexical.macro}`)
  assert.ok(full.macro > naive.macro)
  assert.ok(lexical.macro >= none.macro)
  assert.equal(full.scores['multi-hop'], 1)
  assert.equal(lexical.scores['multi-hop'], 0)
  assert.equal(full.scores['decision-consistency'], 1)
  assert.equal(report.modes['ctxpatch-no-ledger'].scores['decision-consistency'], 0)
  assert.equal(full.scores.abstention, 1)
  assert.equal(none.scores.abstention, 1)
  assert.equal(naive.scores.abstention, 0)
  assert.equal(full.scores['prefix-cache'], 1)
  assert.equal(naive.scores['prefix-cache'], 0)
  assert.equal(full.scores['ten-session-horizon'], 1)
  assert.ok(report.capsuleTokens >= 2000 && report.capsuleTokens <= 4000)
})
