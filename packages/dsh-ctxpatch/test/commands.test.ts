import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../src/index.js'
import { MockDsh } from './mock-runtime.js'

test('/recall distinguishes a session id from a cue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-cmd-'))
  const host = new MockDsh()
  const { engine } = apply(host.context(), { dbPath: join(dir, 'memory.db'), workspaceId: 'starbridge' })
  try {
    const session = { id: 'sess-alpha', workspaceId: 'starbridge', cwd: dir }
    host.emit('session/created', session)
    host.emit('session/event', session, {
      type: 'user/message',
      seq: 1,
      data: { role: 'user', content: '术语：青鸟 = NEEDLE-ALPHA-1', seq: 1 },
    })
    host.emit('session/event', { id: 'sess-beta', workspaceId: 'starbridge', cwd: dir }, {
      type: 'user/message',
      seq: 1,
      data: { role: 'user', content: '另一会话只有 OTHER-BETA-9', seq: 1 },
    })
    const byId = await host.commands.get('recall')?.handler({ rawInput: 'sess-alpha', session })
    assert.match(byId?.text ?? '', /^1 user /m)
    assert.doesNotMatch(byId?.text ?? '', /OTHER-BETA-9/)
    assert.doesNotMatch(byId?.text ?? '', /NEEDLE-ALPHA-1/)
    const byCue = await host.commands.get('recall')?.handler({ rawInput: '青鸟', session })
    assert.match(byCue?.text ?? '', /NEEDLE-ALPHA-1/)
    assert.doesNotMatch(byCue?.text ?? '', /OTHER-BETA-9/)
  } finally {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('/ctx-status reports drift and prefix-cache stats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-status-'))
  const workspace = join(dir, 'repo')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/app.ts'), 'export const port = 1\n')
  const host = new MockDsh()
  const { engine } = apply(host.context(), { dbPath: join(dir, 'memory.db'), workspaceId: 'starbridge' })
  try {
    const first = { id: 's1', workspaceId: 'starbridge', cwd: workspace }
    host.emit('session/event', first, {
      type: 'user/message',
      seq: 1,
      data: { role: 'user', content: '产物：src/app.ts\n继续点：extract parseConfig', seq: 1 },
    })
    await host.preStep({ session: first, agent: host.agent(first), userText: '这个对话满了，我们从下一个对话开始' })
    writeFileSync(join(workspace, 'src/app.ts'), 'export const port = 2\n')
    const next = { id: 's2', workspaceId: 'starbridge', cwd: workspace }
    host.emit('session/created', next)
    await host.preStep({ session: next, agent: host.agent(next), userText: '继续' })
    engine.probePrefix('s2', 'status probe')
    const status = await host.commands.get('ctx-status')?.handler({ rawInput: '', session: next })
    const text = status?.text ?? ''
    assert.match(text, /drift_modified: [1-9]/)
    assert.match(text, /drift_deleted: 0/)
    assert.match(text, /cache_hit_rate: 0\.[0-9]+/)
    assert.match(text, /prefix_immutable: true/)
    assert.match(text, /checkpoint: ck_/)
  } finally {
    host.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
