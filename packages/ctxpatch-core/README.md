# @dsh-ctxpatch/core

不依赖 DeepSeek Harness 的记忆引擎。Node.js 内置 `node:sqlite` 与 `Intl.Segmenter('zh')`，单文件数据库。

```ts
import { Hippocampus } from '@dsh-ctxpatch/core'

const memory = new Hippocampus({ dbPath: 'memory.db' })
memory.ingestEvent({
  sessionId: 's1',
  workspaceId: 'app',
  seq: 1,
  role: 'user',
  content: '决定：数据库采用 node:sqlite。理由：零依赖。',
  timestamp: 1,
})
await memory.consolidate('app')
const hit = await memory.recall({ cue: '数据库', workspaceId: 'app' })
```

公开方法：`ingestEvent`、`consolidate`、`handoff`、`bootSession`、`recall`、`restore`、`queryLedger`、`listSessions`、`detectDrift`。设计见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)。
