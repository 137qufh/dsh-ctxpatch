import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Hippocampus,
  LLM_CONSOLIDATOR_SYSTEM,
  buildConsolidatorMessages,
  checkRuntime,
  estimateTokens,
  extractDrafts,
} from '../src/index.js'
import type { Episode } from '../src/index.js'

function tempEngine(now = 1_700_000_000_000): { engine: Hippocampus; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ctxpatch-'))
  const engine = new Hippocampus({
    dbPath: join(dir, 'memory.db'),
    now: () => now,
    tokenBudget: 3200,
  })
  return { engine, dir }
}

test('runtime exposes sqlite, fts5, trigram, and the Chinese segmenter', () => {
  const check = checkRuntime()
  assert.equal(check.ok, true, check.message)
  assert.equal(check.trigram, true)
  assert.equal(check.segmenter, true)
})

test('episodes are append-only and ingest is idempotent', () => {
  const { engine, dir } = tempEngine()
  try {
    const first = engine.ingestEvent({
      sessionId: 's1',
      workspaceId: 'ws',
      seq: 1,
      role: 'user',
      content: '术语：青鸟 = NDL-7F3A-QINGNIAO',
      timestamp: 10,
    })
    const second = engine.ingestEvent({
      sessionId: 's1',
      workspaceId: 'ws',
      seq: 1,
      role: 'user',
      content: '术语：青鸟 = NDL-7F3A-QINGNIAO',
      timestamp: 10,
    })
    assert.equal(first.id, second.id)
    assert.equal(engine.stats().episodes, 1)
    const restored = engine.restore({ sessionId: 's1', seqStart: 1, seqEnd: 1 })
    assert.equal(restored[0]?.content, '术语：青鸟 = NDL-7F3A-QINGNIAO')
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('paraphrased cue recalls the code via bigram and trigram index', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's1', workspaceId: 'ws', seq: 1, role: 'user', timestamp: 1,
      content: '今天只讨论发布流程和检查单，没有密钥。',
    })
    engine.ingestEvent({
      sessionId: 's1', workspaceId: 'ws', seq: 2, role: 'assistant', timestamp: 2,
      content: '术语：青鸟 = NDL-7F3A-QINGNIAO',
    })
    const byName = await engine.recall({ cue: '稍加复习青鸟', workspaceId: 'ws' })
    assert.equal(byName.abstained, false)
    assert.match(byName.cards[0]?.snippet ?? '', /青鸟/)
    const byFragment = await engine.recall({ cue: 'QINGNIAO', workspaceId: 'ws' })
    assert.equal(byFragment.abstained, false)
    assert.match(byFragment.cards[0]?.snippet ?? '', /QINGNIAO/)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('multi-hop graph recall reaches a file the cue never names', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's4', workspaceId: 'ws', seq: 1, role: 'user', timestamp: 1,
      content: '模块 Orion 负责限流。',
    })
    engine.ingestEvent({
      sessionId: 's7', workspaceId: 'ws', seq: 1, role: 'user', timestamp: 2,
      content: '限流算法定为令牌桶。',
    })
    engine.ingestEvent({
      sessionId: 's9', workspaceId: 'ws', seq: 1, role: 'assistant', timestamp: 3,
      content: '令牌桶参数写在 src/rate/token-bucket.ts。',
    })
    const cue = 'Orion 的限流实现落在哪个路径'
    const full = await engine.recall({ cue, workspaceId: 'ws', limit: 5 })
    const lexical = await engine.recall({ cue, workspaceId: 'ws', limit: 5, useGraph: false })
    assert.equal(full.cards.some(card => card.snippet.includes('token-bucket.ts')), true)
    assert.equal(lexical.cards.some(card => card.snippet.includes('token-bucket.ts')), false)
    assert.ok((full.cards.find(card => card.snippet.includes('token-bucket.ts'))?.hops ?? 0) >= 1)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ledger supersedes an older database decision and refuses unknown memories', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's1', workspaceId: 'ws', seq: 1, role: 'user', timestamp: 1,
      content: '决定：数据库采用 Postgres。理由：团队熟悉 SQL。状态：accepted。',
    })
    engine.ingestEvent({
      sessionId: 's5', workspaceId: 'ws', seq: 4, role: 'user', timestamp: 5,
      content: '决定：数据库采用 node:sqlite。理由：零依赖。状态：accepted。取代：Postgres。',
    })
    const report = await engine.consolidate('ws')
    assert.ok(report.invalidated >= 1)
    const active = engine.queryLedger({ workspaceId: 'ws', kind: 'decision', activeOnly: true, text: '数据库' })
    assert.equal(active.length, 1)
    assert.match(active[0]?.statement ?? '', /node:sqlite/)
    const history = engine.queryLedger({ workspaceId: 'ws', kind: 'decision', text: '数据库' })
    assert.equal(history.length, 2)
    assert.ok(history.some(entry => entry.invalidAt !== null))
    const missing = await engine.recall({ cue: '我们决定用 Kubernetes 做编排了吗', workspaceId: 'ws' })
    assert.equal(missing.abstained, true)
    assert.equal(missing.cards.length, 0)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handoff capsule is byte-stable, budgeted, and drift does not rewrite it', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's8', workspaceId: 'ws', seq: 3, role: 'assistant', timestamp: 8,
      content: '继续点：extract parseConfig，停在函数签名。\n产物：src/config/parse.ts',
    })
    const files = { 'src/config/parse.ts': 'export function parseConfig(){ return 1 }\n' }
    const first = await engine.handoff({
      sessionId: 's8',
      workspaceId: 'ws',
      files,
      gitHead: 'abc123',
      tokenBudget: 3200,
    })
    const second = await engine.handoff({
      sessionId: 's8',
      workspaceId: 'ws',
      files,
      gitHead: 'abc123',
      tokenBudget: 3200,
    })
    assert.equal(first.capsule, second.capsule)
    assert.equal(first.capsuleHash, second.capsuleHash)
    assert.match(first.capsule, /parseConfig/)
    assert.match(first.capsule, /src\/config\/parse\.ts/)
    assert.doesNotMatch(first.capsule, /\d{13}/)
    assert.ok(estimateTokens(first.capsule) <= 4000)
    const artifact = engine.queryLedger({ workspaceId: 'ws', kind: 'artifact' })[0]
    assert.equal(artifact?.payload.sha256 === null, false)
    assert.equal(artifact?.payload.gitHead, 'abc123')
    const booted = engine.bootSession({
      sessionId: 's9',
      workspaceId: 'ws',
      files: { 'src/config/parse.ts': 'export function parseConfig(){ return 2 }\n' },
      gitHead: 'def456',
    })
    assert.equal(booted.capsule, first.capsule)
    assert.equal(booted.drift.modified.length, 1)
    assert.equal(booted.drift.gitChanged, true)
    const again = engine.bootSession({
      sessionId: 's9',
      workspaceId: 'ws',
      files,
      gitHead: 'abc123',
    })
    assert.equal(again.prefix, booted.prefix)
    const probe = engine.probePrefix('s9', 'user continues')
    assert.equal(probe.immutable, true)
    assert.ok(probe.secondHitRate > 0.5)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('open loops close, and recall boosts reconsolidation weight', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's6', workspaceId: 'ws', seq: 1, role: 'user', timestamp: 1,
      content: '待办：补上漂移检测的删除文件用例',
    })
    engine.ingestEvent({
      sessionId: 's10', workspaceId: 'ws', seq: 2, role: 'user', timestamp: 2,
      content: '已完成待办：补上漂移检测的删除文件用例',
    })
    engine.ingestEvent({
      sessionId: 's10', workspaceId: 'ws', seq: 3, role: 'user', timestamp: 3,
      content: '待办：给胶囊编译器补英文快照测试',
    })
    await engine.consolidate('ws')
    const open = engine.queryLedger({ workspaceId: 'ws', kind: 'open_loop', activeOnly: true })
    assert.equal(open.length, 1)
    assert.match(open[0]?.statement ?? '', /英文快照/)
    const entity = 'ent:ws:青鸟'
    engine.ingestEvent({
      sessionId: 's1', workspaceId: 'ws', seq: 9, role: 'user', timestamp: 9,
      content: '术语：青鸟 = 只此一条',
    })
    const before = engine.store.edgeWeight(entity, `epn:${engine.restore({ sessionId: 's1' }).at(-1)?.id}`, 'mentions')
    await engine.recall({ cue: '青鸟', workspaceId: 'ws' })
    const episodeId = engine.restore({ sessionId: 's1' }).at(-1)?.id
    const after = engine.store.edgeWeight(entity, `epn:${episodeId}`, 'mentions')
    assert.ok((before ?? 0) > 0)
    assert.ok((after ?? 0) > (before ?? 0))
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('heuristic drafts and the llm prompt stay prefix-cache friendly', () => {
  const episode = {
    id: 'ep_test',
    sessionId: 's',
    workspaceId: 'ws',
    seqStart: 1,
    seqEnd: 1,
    role: 'user',
    content: '决定：数据库采用 node:sqlite。理由：零依赖。取代：Postgres。',
    toolCalls: null,
    contentHash: 'h',
    timestamp: 1,
    topicId: null,
  } satisfies Episode
  const drafts = extractDrafts([episode])
  assert.equal(drafts[0]?.supersedes, 'Postgres')
  assert.match(drafts[0]?.statement ?? '', /node:sqlite/)
  const messages = buildConsolidatorMessages({
    staticPrefix: LLM_CONSOLIDATOR_SYSTEM,
    frozenLedgerDigest: '# ledger-canon',
    episodes: [episode],
  })
  assert.equal(messages[0]?.content, LLM_CONSOLIDATOR_SYSTEM)
  assert.doesNotMatch(messages[0]?.content ?? '', /\d{4}-\d{2}-\d{2}|Date\.now|timestamp/)
  assert.match(messages[1]?.content ?? '', /ep_test/)
})

test('deleted files are drift, and sessions stay workspace scoped', async () => {
  const { engine, dir } = tempEngine()
  try {
    engine.ingestEvent({
      sessionId: 's1', workspaceId: 'ws-a', seq: 1, role: 'user', timestamp: 1,
      content: '目标：完成星桥的上下文修补器',
    })
    engine.ingestEvent({
      sessionId: 's2', workspaceId: 'ws-b', seq: 1, role: 'user', timestamp: 2,
      content: '目标：另一个工作区的目标',
    })
    await engine.handoff({
      sessionId: 's1',
      workspaceId: 'ws-a',
      files: { 'README.md': 'hello', 'gone.ts': 'x' },
      gitHead: null,
    })
    const drift = engine.detectDrift(engine.bootSession({
      sessionId: 'boot',
      workspaceId: 'ws-a',
      files: { 'README.md': 'hello' },
      gitHead: null,
    }).checkpoint.id, { files: { 'README.md': 'hello' }, gitHead: null })
    assert.equal(drift.deleted.map(item => item.path).join(','), 'gone.ts')
    const visible = await engine.recall({ cue: '另一个工作区', workspaceId: 'ws-a' })
    assert.equal(visible.abstained, true)
    const crossed = await engine.recall({ cue: '另一个工作区', workspaceId: 'ws-a', crossWorkspace: true })
    assert.equal(crossed.abstained, false)
    assert.equal(engine.listSessions('ws-a').length, 1)
  } finally {
    engine.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
