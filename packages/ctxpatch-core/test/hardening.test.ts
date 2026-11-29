import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Hippocampus,
  estimateTokens,
  extractDrafts,
  personalizedPageRank,
} from '../src/index.js'
import type { Episode, GraphNode } from '../src/types.js'

function episode(content: string, id = 'ep'): Episode {
  return {
    id,
    sessionId: 's',
    workspaceId: 'w',
    seqStart: 1,
    seqEnd: 1,
    role: 'user',
    content,
    toolCalls: null,
    contentHash: 'h',
    timestamp: 1,
    topicId: null,
  }
}

test('natural Chinese and English decisions are extracted', () => {
  const drafts = extractDrafts([
    episode('我们决定用 node:sqlite 做本地存储。', 'a'),
    episode('最终选定 libsql 作为嵌入式引擎。', 'b'),
    episode('we decided to use gRPC for the public API.', 'c'),
  ])
  assert.equal(drafts.length, 3)
  assert.match(drafts[0]?.statement ?? '', /node:sqlite/)
  assert.match(drafts[1]?.statement ?? '', /libsql/)
  assert.match(drafts[2]?.statement ?? '', /gRPC/)
  assert.equal(drafts.every(draft => draft.kind === 'decision'), true)
})

test('switch phrasing records what was abandoned', () => {
  const chinese = extractDrafts([episode('放弃 Postgres，改用 node:sqlite。')])
  assert.equal(chinese[0]?.supersedes, 'Postgres')
  assert.match(chinese[0]?.statement ?? '', /node:sqlite/)
  const english = extractDrafts([episode("let's switch from REST to gRPC for the API.")])
  assert.equal(english[0]?.supersedes, 'REST')
  assert.match(english[0]?.statement ?? '', /gRPC/)
})

test('natural open loops stay open items', () => {
  const drafts = extractDrafts([
    episode('之后再补 wal 检查点测试。'),
    episode('回头再补索引迁移脚本。'),
    episode('TODO: add the lock-order regression'),
  ])
  assert.deepEqual(drafts.map(draft => draft.kind), ['open_loop', 'open_loop', 'open_loop'])
  assert.match(drafts[0]?.statement ?? '', /wal/)
  assert.match(drafts[2]?.statement ?? '', /lock-order/)
})

test('casual chat does not become ledger noise', () => {
  const drafts = extractDrafts([
    episode('我们决定午饭吃面。天气不错，周末看电影。'),
    episode('we decided to grab lunch. The weather is lovely.'),
    episode('回头再补一杯咖啡。'),
    episode('今天只是聊天，没有技术结论。'),
  ])
  assert.equal(drafts.length, 0)
})

test('questions are not stored as decisions', () => {
  const drafts = extractDrafts([
    episode('我们决定用 Kubernetes 了吗'),
    episode('did we adopt GraphQL?'),
  ])
  assert.equal(drafts.length, 0)
})

test('a spoken switch invalidates the earlier choice in the ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-switch-'))
  const engine = new Hippocampus({ dbPath: join(dir, 'memory.db'), now: () => 3 })
  try {
    engine.ingestEvent({ sessionId: 's', workspaceId: 'w', seq: 1, role: 'user', timestamp: 1, content: '我们决定用 MySQL 做在线库。这是初稿。' })
    engine.ingestEvent({ sessionId: 's', workspaceId: 'w', seq: 2, role: 'user', timestamp: 2, content: '放弃 MySQL，改用 Postgres 做在线库。' })
    await engine.consolidate('w')
    const active = engine.queryLedger({ workspaceId: 'w', kind: 'decision', activeOnly: true })
    assert.equal(active.length, 1)
    assert.match(active[0]?.statement ?? '', /Postgres/)
    assert.equal(engine.queryLedger({ workspaceId: 'w', kind: 'decision' }).some(entry => entry.invalidAt !== null), true)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a cue with no stored tokens abstains', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-abs-'))
  const engine = new Hippocampus({ dbPath: join(dir, 'memory.db'), now: () => 4 })
  try {
    engine.ingestEvent({ sessionId: 's', workspaceId: 'w', seq: 1, role: 'user', timestamp: 1, content: '决定：数据库采用 node:sqlite。' })
    const missing = await engine.recall({ cue: 'GraphQL federation gateway', workspaceId: 'w' })
    assert.equal(missing.abstained, true)
    assert.equal(missing.cards.length, 0)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prefixed ledger lines still win over prose', () => {
  const drafts = extractDrafts([
    episode('决定：数据库采用 node:sqlite。理由：零依赖。取代：Postgres。'),
  ])
  assert.equal(drafts[0]?.kind, 'decision')
  assert.equal(drafts[0]?.supersedes, 'Postgres')
  assert.match(drafts[0]?.statement ?? '', /node:sqlite/)
})

test('interleaved workspaces do not leak episodes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-ws-'))
  const engine = new Hippocampus({ dbPath: join(dir, 'memory.db'), now: () => 10 })
  try {
    engine.ingestEvent({ sessionId: 'a1', workspaceId: 'alpha', seq: 1, role: 'user', timestamp: 1, content: '术语：青鸟 = NEEDLE-ALPHA-1' })
    engine.ingestEvent({ sessionId: 'b1', workspaceId: 'beta', seq: 1, role: 'user', timestamp: 2, content: '术语：青鸟 = NEEDLE-BETA-2' })
    engine.ingestEvent({ sessionId: 'a1', workspaceId: 'alpha', seq: 2, role: 'assistant', timestamp: 3, content: 'alpha 继续讨论 NEEDLE-ALPHA-1' })
    engine.ingestEvent({ sessionId: 'b1', workspaceId: 'beta', seq: 2, role: 'assistant', timestamp: 4, content: 'beta 只保留 NEEDLE-BETA-2' })
    const alpha = await engine.recall({ cue: '青鸟', workspaceId: 'alpha' })
    const beta = await engine.recall({ cue: '青鸟', workspaceId: 'beta' })
    const crossed = await engine.recall({ cue: 'NEEDLE-BETA-2', workspaceId: 'alpha', crossWorkspace: true })
    assert.equal(alpha.cards.every(card => card.workspaceId === 'alpha'), true)
    assert.equal(alpha.cards.some(card => card.snippet.includes('NEEDLE-BETA-2')), false)
    assert.equal(beta.cards.some(card => card.snippet.includes('NEEDLE-ALPHA-1')), false)
    assert.equal(crossed.abstained, false)
    assert.equal(engine.listSessions('alpha').length, 1)
    assert.equal(engine.listSessions('beta').length, 1)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cyclic pagerank stays finite, deterministic, and normalized', () => {
  const ids = ['a', 'b', 'c', 'd']
  const nodes: GraphNode[] = ids.map(id => ({
    id,
    workspaceId: 'w',
    kind: 'entity',
    label: id,
    sessionId: null,
    refId: id,
    tokens: [id],
  }))
  const edges = [
    { src: 'a', dst: 'b', kind: 'mentions' as const, weight: 1 },
    { src: 'b', dst: 'c', kind: 'mentions' as const, weight: 1 },
    { src: 'c', dst: 'a', kind: 'co_occurs' as const, weight: 2 },
    { src: 'c', dst: 'd', kind: 'synonym' as const, weight: 1 },
    { src: 'd', dst: 'b', kind: 'implements' as const, weight: 1 },
    { src: 'a', dst: 'a', kind: 'follows' as const, weight: 1 },
  ]
  const seeds = new Map([['a', 1]])
  const once = personalizedPageRank({ nodes, edges }, seeds)
  const twice = personalizedPageRank({ nodes, edges }, seeds)
  let sum = 0
  for (const id of ids) {
    const value = once.get(id) ?? Number.NaN
    assert.equal(Number.isFinite(value), true)
    assert.equal(value, twice.get(id))
    sum += value
  }
  assert.ok(Math.abs(sum - 1) < 1e-6, `rank sum ${sum}`)
  assert.ok((once.get('a') ?? 0) > (once.get('d') ?? 0))
})

test('capsule token budget truncates an oversized ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-budget-'))
  const engine = new Hippocampus({ dbPath: join(dir, 'memory.db'), now: () => 5, tokenBudget: 900 })
  try {
    engine.ingestEvent({
      sessionId: 's',
      workspaceId: 'w',
      seq: 1,
      role: 'user',
      timestamp: 1,
      content: '继续点：stop at parseConfig',
    })
    for (let i = 0; i < 40; i += 1) {
      engine.ingestEvent({
        sessionId: 's',
        workspaceId: 'w',
        seq: i + 2,
        role: 'assistant',
        timestamp: i + 2,
        content: `决定：保留编号 POLICY-${i} ${'细节'.repeat(80)}。`,
      })
    }
    const checkpoint = await engine.handoff({ sessionId: 's', workspaceId: 'w', files: {}, gitHead: null, tokenBudget: 900 })
    const again = await engine.handoff({ sessionId: 's', workspaceId: 'w', files: {}, gitHead: null, tokenBudget: 900 })
    assert.ok(estimateTokens(checkpoint.capsule) <= 900)
    assert.match(checkpoint.capsule, /parseConfig/)
    assert.equal(checkpoint.capsule, again.capsule)
    const restored = engine.restore({ sessionId: 's' })
    assert.equal(restored.length, 41)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
