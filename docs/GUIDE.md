# 使用指南

面向已经在用 DeepSeek Harness 的中文开发。插件名 `dsh-ctxpatch`，兼容声明 `engines.dsh: >=0.2.2 <0.3.0`。

## 装上

已发布到 registry 时：

```sh
dsh plugin add dsh-ctxpatch
```

本仓库：

```sh
pnpm install
pnpm --filter dsh-ctxpatch build
dsh plugin --profile demo add ./packages/dsh-ctxpatch
```

`cordis.patch.yml` 插入一行 `id: ctxpatch`。配置项：

| 字段 | 默认 | 含义 |
|---|---|---|
| `crossWorkspaceSearch` | `false` | 回忆是否跨工作区。默认只看当前工作区 |
| `consolidator` | `heuristic` | `heuristic` 或 `llm` |
| `tokenBudget` | `3200` | 胶囊上限，夹在 512 和 4000 之间 |
| `llmModel` | `deepseek-flash` | 仅 `consolidator: llm` 时使用 |
| `dbPath` | `$DSH_HOME/ctxpatch/memory.db` | SQLite 文件。测试可指向临时路径 |

`llm` 读取 `DEEPSEEK_API_KEY`。没有密钥时巩固自动退回规则，会话不会因此中断。

本仓库的 `pnpm install` 会先编译 `@dsh-ctxpatch/core`（它自己的 `prepare`），插件的 `prepare` 在核心的 `dist/` 还不存在时也会先编核心再编自己。从 git 安装插件时，pnpm 10 默认不跑依赖的 `prepare`。把包名写进 profile 的 `pnpm-workspace.yaml`：

```yaml
allowBuilds:
  dsh-ctxpatch: true
```

这等于允许在你的机器上执行该包的编译脚本。请固定 commit。

## 交接

三种方式等价，都会写检查点：

- `/handoff`
- 「这个对话满了，我们从下一个对话开始」
- 「上下文满了，开新对话继续」
- `session is full, continue in next session`

检查点包含来源会话、最后 seq、账本版本、跟踪文件的 SHA-256、`git HEAD`，以及胶囊正文的哈希。原文仍在 L0。

新会话第一次进入 `agent/pre-step` 时注入两段，且只注入一次：

1. 冻结胶囊
2. `[[ctxpatch-drift]]`，列出相对检查点被修改、删除或新增的文件

系统提示里的海马体说明在整个进程里是同一段字节。不要把日期或计数器写进自定义的 section 文本。

## 回忆与还原

```text
/recall 青鸟
/recall s01
/ctx-status
```

模型侧工具：

- `ctx_recall`：`{ "cue": "稍加复习青鸟", "limit": 5 }`，返回卡片和是否弃权
- `ctx_restore`：`{ "sessionId": "s01", "seqStart": 3, "seqEnd": 3 }`，原文
- `ctx_ledger`：`{ "kind": "decision", "activeOnly": true, "text": "数据库" }`
- `ctx_sessions`：当前工作区的会话列表

线索和旧回合对上，且分数足够，插件会在**当前用户消息之后**追加一行：

```text
[[ctxpatch-hint session=s01 seq=3-3 sha=…………]]
```

这行不含正文，也不改写已经冻结的前缀。正文交给 `ctx_restore`。没有命中时不要编。系统说明要求模型在弃权时直说没有这件往事。

`/ctx-status` 打印回合数、有效账本/全部账本、会话数、图的点边数、当前检查点 id、缓存命中率和 `prefix_immutable`。

## 工作区

回合带 `workspaceId`。默认搜索不跨工作区，所以另一个目录里的「青鸟」不会冒出来。需要时在 patch 里把 `crossWorkspaceSearch` 设为 `true`。数据库文件仍是一个；隔离靠列过滤，不靠多文件。

跟踪哪些文件：交接时读取账本里的 `artifact` 路径，相对会话的 `cwd` 做哈希。请把关键文件写成：

```text
产物：src/config/parse.ts
```

交接之后若只改了这个文件，下一会话的漂移报告会出现 `modified src/config/parse.ts`。删掉文件则是 `deleted`。胶囊里的哈希不变。

## 账本怎么写才稳

规则巩固器认显式行首，也认下面这些说法（必须带技术词，闲聊不会入库）：

```text
我们决定用 node:sqlite 做本地存储。
最终选定 APA 作为引用格式。
放弃 Postgres，改用 node:sqlite。
之后再补 wal 检查点测试。
回头再补参考文献核对。
we decided to use gRPC for the public API.
let's switch from REST to gRPC for the API.
TODO: add the lock-order regression
```

显式行首仍然可用：

```text
目标：……
决定：数据库采用 node:sqlite。理由：零依赖。状态：accepted。取代：Postgres。
待办：给胶囊编译器补英文快照测试
已完成待办：补上漂移检测的删除文件用例
假设：……
约束：……
术语：青鸟 = NDL-7F3A-QINGNIAO
继续点：extract parseConfig，停在函数签名。
产物：src/config/parse.ts
```

口语决定可以留给 `consolidator: llm`。LLM 的系统提示是固定字符串，已有账本作为冻结前缀，新回合追加在后面。

## 可选向量

实现 `EmbeddingProvider`（`model` 字段加 `embed(texts): Promise<number[][]>`），传给 `Hippocampus` 的 `embeddingProvider`。默认零依赖，只有词法、trigram 和图。向量只重排前 20 条，不替换弃权阈值。

## 压缩

`CtxPatchCompaction` 提供和 dsh 压缩缝相同的三个方法。它把旧区间换成指针和账本 id。和自带的 `dsh-compaction-basic` 一起开会抢 `compaction` 这个服务名；要用无损指针，就不要再挂摘要后端。细节和其余 API 差异在 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 本地开发

```sh
pnpm test          # 三个包：核心 9，插件 2，基准 1
pnpm typecheck
pnpm bench         # 重写 benchmarks/results
```

Node 22 上 `node:sqlite` 可能打印 ExperimentalWarning，测试仍然使用该内置模块，不另装 native 绑定。
