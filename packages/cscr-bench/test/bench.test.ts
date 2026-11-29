import assert from 'node:assert/strict'
import test from 'node:test'
import { PROBES } from '../src/probes.js'
import { runBenchmark } from '../src/evaluate.js'

test('multi-probe bench ranks full memory above lexical retrieval', async () => {
  assert.ok(PROBES.length >= 40, `expected at least 40 probes, got ${PROBES.length}`)
  const started = Date.now()
  const report = await runBenchmark()
  const elapsed = Date.now() - started
  assert.ok(elapsed < 15_000, `bench took ${elapsed}ms`)
  assert.equal(report.probeCount, PROBES.length)
  const full = report.modes['ctxpatch-full']
  const lexical = report.modes['lexical-rag-only']
  const naive = report.modes['naive-summary-handoff']
  const none = report.modes['no-memory']
  const noLedger = report.modes['ctxpatch-no-ledger']
  assert.ok(full.macro > lexical.macro, `full ${full.macro} vs lexical ${lexical.macro}`)
  assert.ok(full.macro > naive.macro)
  assert.ok(full.scores['multi-hop'] >= 0.75)
  assert.ok(lexical.scores['multi-hop'] <= 0.25)
  assert.ok(full.scores['decision-consistency'] > noLedger.scores['decision-consistency'])
  assert.equal(none.scores.abstention, 1)
  assert.equal(naive.scores.abstention, 0)
  assert.ok(full.scores['prefix-cache'] >= 0.75)
  assert.equal(naive.scores['prefix-cache'], 0)
  assert.ok(full.scores['ten-session-horizon'] >= 0.75)
  assert.ok(report.meanCapsuleTokens > 0)
  assert.ok(report.prefixCacheHitRate > 0.8)
})
