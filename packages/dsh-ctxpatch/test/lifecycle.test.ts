import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply, isHandoffPhrase } from '../src/index.js'
import { MockDsh } from './mock-runtime.js'

test('handoff phrases cover the Chinese and English forms', () => {
  assert.equal(isHandoffPhrase('这个对话满了，我们从下一个对话开始'), true)
  assert.equal(isHandoffPhrase('上下文满了，开新对话继续'), true)
  assert.equal(isHandoffPhrase('session is full, continue in next session'), true)
  assert.equal(isHandoffPhrase('请继续实现解析器'), false)
})

test('end-to-end handoff, boot, recall, restore, cache, and compaction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxpatch-plugin-'))
  const workspace = join(dir, 'repo')
  const dbPath = join(dir, 'memory.db')
  mkdirWorkspace(workspace)
  const host = new MockDsh()
  const { engine } = apply(host.context(), { dbPath, tokenBudget: 3200, workspaceId: 'starbridge' })
  const sectionAtStart = host.sectionText()
  try {
    const session = { id: 's1', workspaceId: 'starbridge', cwd: workspace, title: '星桥' }
    host.emit('session/created', session)
    const turns = [
      '今天先把接口对齐。',
      '决定：数据库采用 Postgres。理由：团队熟悉 SQL。状态：accepted。这是数据库初稿。',
      '术语：青鸟 = NDL-7F3A-QINGNIAO',
      '决定：数据库采用 node:sqlite。理由：零依赖。状态：accepted。取代：Postgres。',
      '产物：src/app.ts\n继续点：extract parseConfig，停在函数签名。',
    ]
    turns.forEach((content, index) => {
      host.emit('session/event', session, {
        type: 'user/message',
        seq: index + 1,
        data: { role: 'user', content, seq: index + 1 },
      })
    })

    await host.preStep({
      session,
      agent: host.agent(session),
      userText: '这个对话满了，我们从下一个对话开始',
    })

    writeFileSync(join(workspace, 'src/app.ts'), 'export const port = 2\n')
    const next = { id: 's2', workspaceId: 'starbridge', cwd: workspace, title: '星桥' }
    host.emit('session/created', next)
    const agent = host.agent(next)
    await host.preStep({ session: next, agent, userText: '稍加复习青鸟' })
    const injected = host.injected.filter(item => item.sessionId === 's2').map(item => item.text)
    assert.ok(injected.some(text => text.includes('# ctxpatch-capsule v1')))
    assert.ok(injected.some(text => text.includes('src/app.ts') || text.includes('parseConfig')))
    assert.ok(injected.some(text => text.includes('[[ctxpatch-drift]]') && text.includes('modified src/app.ts')))
    assert.ok(injected.some(text => text.includes('[[ctxpatch-hint')))
    const capsule = injected.find(text => text.includes('# ctxpatch-capsule v1')) ?? ''
    await host.preStep({ session: next, agent, userText: '继续看代码' })
    const capsules = host.injected.filter(item => item.text.includes('# ctxpatch-capsule v1'))
    assert.equal(capsules.length, 1)
    assert.equal(capsules[0]?.text, capsule)
    assert.equal(host.sectionText(), sectionAtStart)
    assert.doesNotMatch(sectionAtStart, /\d{4}-\d{2}-\d{2}/)

    const recall = await host.tools.get('ctx_recall')?.execute({ cue: '青鸟' }, { agent })
    assert.equal((recall as { abstained: boolean }).abstained, false)
    const restored = await host.tools.get('ctx_restore')?.execute({ sessionId: 's1', seqStart: 3, seqEnd: 3 }) as Array<{ content: string }>
    assert.equal(restored[0]?.content, '术语：青鸟 = NDL-7F3A-QINGNIAO')
    const ledger = await host.tools.get('ctx_ledger')?.execute({ kind: 'decision', activeOnly: true, text: '数据库' }) as Array<{ statement: string }>
    assert.equal(ledger.length, 1)
    assert.match(ledger[0]?.statement ?? '', /node:sqlite/)
    const sessions = await host.tools.get('ctx_sessions')?.execute({}) as Array<{ id: string }>
    assert.ok(sessions.some(item => item.id === 's1'))

    const status = await host.commands.get('ctx-status')?.handler({ rawInput: '', session: next })
    assert.match(status?.text ?? '', /prefix_immutable: true/)
    const recallCommand = await host.commands.get('recall')?.handler({ rawInput: 'QINGNIAO', session: next })
    assert.match(recallCommand?.text ?? '', /QINGNIAO|青鸟/)

    const compacted = await host.backend?.compactRegion({ sessionId: 's1', seqStart: 1, seqEnd: 4 })
    assert.match(compacted?.summaryText ?? '', /ctxpatch-pointer/)
    assert.doesNotMatch(compacted?.summaryText ?? '', /NDL-7F3A-QINGNIAO/)
    const again = engine.restore({ sessionId: 's1', seqStart: 3, seqEnd: 3 })
    assert.equal(again[0]?.content, '术语：青鸟 = NDL-7F3A-QINGNIAO')
    const probe = engine.probePrefix('s2', 'next turn')
    assert.equal(probe.immutable, true)
    assert.ok(probe.secondHitRate > 0.5)
  } finally {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

function mkdirWorkspace(root: string): void {
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/app.ts'), 'export const port = 1\n')
}
