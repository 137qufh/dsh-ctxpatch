# 架构

上下文修补器把「跨会话还记得」拆成四层存储加一次冻结交接。它借用海马体的两个词：模式分离（相似的决定留在各自的会话里，不并成一条）、模式完成（很短的线索走几跳把原来的回合找回来）。工程上这两件事分别是「节点不合并」和「带权图上的 Personalized PageRank，再加一次按稀有度截断的邻域完成」。

## 对照 DeepSeek Harness

插件按 `dsh` 0.2.x 的包约定写：

- `package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`
- `engines.dsh` 为 `>=0.2.2 <0.3.0`
- `keywords` 含 `dsh-plugin`
- `prepare` 用 `tsc` 从源码编译，便于 `dsh plugin add github:...`
- Cordis 入口是具名导出：`name`、`inject`、`apply(ctx, config)`

`apply` 接上的缝：

| 缝 | 行为 |
|---|---|
| `session/created` | 若该工作区有待注入的检查点，则 `bootSession`：读出冻结胶囊，对照文件哈希 |
| `session/event` | 把 `user/message`、`assistant/message`、工具消息写入 L0 并更新 L3 |
| `agent/pre-step` | 识别交接用语；否则在强匹配时**追加**一条指针，不改系统段 |
| `ctx.commands` | `/handoff`、`/recall`、`/ctx-status` |
| `ctx.tools.register` | `ctx_recall`、`ctx_restore`、`ctx_ledger`、`ctx_sessions`，`additionalProperties: false` |
| `ctx.systemPrompt.section` | 字节稳定的操作说明，`interpolate: false` |
| 压缩后端 | `compactIfNeeded` / `compactNow` / `compactRegion`，用 L0 指针和 L1 id 替换旧区间 |

系统段里**不放**胶囊。胶囊在新会话第一次 `pre-step` 注入一次。漂移报告是第二条注入。之后只有新的 hint，前缀不再改写。

## L0 情景库

每条回合是不可变行：`sessionId`、`seqStart`、`seqEnd`、`role`、`content`、`toolCalls`、`contentHash`、`timestamp`、`topicId`、`workspaceId`。`contentHash` 是 `sha256(role + content + 稳定序列化的 toolCalls)`。同一身份重复写入直接返回原行。没有任何路径会把原文换成摘要或删掉。

`restore(sessionId, seqStart, seqEnd)` 按区间把原文交回去。压缩后端写出的是：

```text
[[ctxpatch-pointer session=s1 seq=3-3 sha=ab12cd34ef56]]
[[ctxpatch-ledger id=led_… kind=decision]]
```

指针里没有正文。要正文就再 `restore`。

## L1 账本

种类：`goal`、`decision`、`open_loop`、`artifact`、`hypothesis`、`constraint`、`glossary`、`resume_point`。

每条账本引用证据回合 id，并有 `validFrom` / `invalidAt`。决定还带理由、状态和 `supersedes`。新决定若写明「取代：Postgres」，旧的、陈述里包含该片段且仍有效的决定会被标上 `invalidAt`，并加一条 `supersedes` 边。`已完成待办：` 关闭同文案的 open loop，而不是删掉它。

产物在交接时写入文件 SHA-256 和当时的 `git HEAD`。

默认巩固器是确定性规则。显式行首（`决定：`、`待办：`、`取代：`、`Decision:`、`TODO:`）仍然优先。此外识别开发者口语：`我们决定用…`、`最终选定…`、`放弃 X，改用 Y`、`之后再补…`、`回头再补…`、`we decided to use…`、`let's switch from X to Y`。抽取出的句子必须带技术标记（标识符、路径，或数据库、迁移、锁、文献这类词）。午饭、咖啡、天气不会进账本。问句（以「吗」或 `?` 结尾）也不记成决定。可选的 LLM 巩固器走 DeepSeek Chat Completions，默认模型 `deepseek-flash`。系统提示是常量 `LLM_CONSOLIDATOR_SYSTEM`，已有账本放在用户消息的冻结摘要里，新回合追加在分隔线之后，方便前缀缓存。没有 API key 时 LLM 巩固器退回规则抽取。离线评测只用规则抽取，所以分数可复现。

## L2 图与 PageRank

节点：实体、回合、账本、会话。边：

| 边 | 含义 |
|---|---|
| `mentions` | 实体或账本指向回合 |
| `co_occurs` | 同一回合里的实体共现（每回合最多取 12 个实体，避免团爆炸） |
| `follows` | 会话内相邻回合，权重 0.2，只表示顺序 |
| `supersedes` | 新决定指向被取代的决定 |
| `synonym` | 术语行 `甲 = 乙` 的两侧 |
| `implements` | 产物指向路径实体 |

Personalized PageRank：

\[
r_{t+1} = (1-\alpha)\,W r_t + \alpha s, \quad \alpha = 0.15
\]

\(s\) 是线索种子：命中的实体按 IDF 加权，命中的回合按词法分加权。\(W\) 把边当成无向带权边，所以线索可以从任一侧走回去。迭代 30 次或 L1 变化小于 \(10^{-8}\)。

纯 PageRank 在一百多条回合的图上会把质量留在种子附近，两跳之外的文件分数被词法分（可以到十几）淹没。因此在 `useGraph` 打开时还有一次**模式完成**：

- 只走 `mentions` / `co_occurs` / `synonym` / `implements` / `supersedes`
- 不经过会话节点（否则一个会话里的记要把整段历史吸进来）
- 实体的 mentions 度数大于 12 就不再扩展（高频词是枢纽）
- 最多 4 跳，第 \(h\) 跳的回合得分至少为 \(\mathrm{seed}\times 0.85^{h}\)

`ctxpatch-no-graph` 关掉 PageRank 和这次完成，多跳任务因此失败。这是消融，不是另一套检索。

模式分离：两条来自不同会话、Jaccard ≥ 0.45 的决定保持不同节点。线索更贴的那条乘 1.3，另一条乘 0.4，并乘到它们的证据回合上。成功回忆后，碰到的边权重乘 1.05，上限 5。这是再巩固，不是改写原文。

## L3 索引

`Intl.Segmenter('zh', { granularity: 'word' })` 做分词。ICU 会把「密钥」切成「密|钥」、「青鸟」切成「青|鸟」，所以连续汉字再贡献重叠 bigram。这是中文检索里常见的分词加 bigram，不是第二套分词器。拉丁标识符、路径、`NDL-7F3A` 这类代码另记。停用词（的、我们、决定、采用……）不进索引，避免「我们决定用 Kubernetes」只因为「决定」两个字命中旧回合。

- FTS5 `unicode61`：空格分开的词，候选生成
- FTS5 `trigram`：原始正文，长度 ≥ 3 的标识符子串（`QINGNIAO` 能打中 `NDL-7F3A-QINGNIAO`）
- 排序在进程内用 IDF 重叠，不依赖 bm25 的文档长度偶然性
- 可选 `EmbeddingProvider`。默认没有。配置之后对前 20 条做 \(0.6\) 归一化词法/图分 \(+ 0.4\) 余弦。`HashingEmbedder` 是测试用的 32 维哈希袋，不上网。

召回分数低于 0.35，或没有任何命中时，`abstained: true`，卡片为空。若线索里的标识符（如 Redis、GraphQL）在当前工作区的词表里一个都没出现，即使旁边有「队列」这类普通词，也弃权。评测里的 Kubernetes / Kafka / GraphQL / Redis 四题因此被拒绝。

## 胶囊与漂移

胶囊是确定性文本，没有时钟，也没有「第 n 次生成」这类计数器。节顺序固定：继续点、仍有效的决定、未关闭待办、产物路径、约束、术语、回合指针（`session#seq role hash12 摘录`）。指针从新到旧填进预算，默认 3200，上限 4000。装不下时先保继续点和有效决定。CSCR-Bench 十次交接后的胶囊是 3160 token。

检查点另存每个跟踪文件的 SHA-256 和 `git HEAD`。`bootSession` 把**已存的胶囊字节**原样交回，再用当前文件和 `git rev-parse HEAD` 算漂移（修改、删除、新增、HEAD 是否变化）。漂移不写回胶囊。同一会话第二次 boot 复用第一次的前缀字符串。

前缀定义为：

```text
STATIC_SYSTEM_INSTRUCTIONS
---
<冻结胶囊>
```

`CacheDisciplineTracker` 记录每次请求的 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`。同一 key 的前缀第一次是 miss，之后前缀字节相同则 hit 等于前缀 token 数。字节一旦变化，`prefixImmutable` 变 false。评测里 ctxpatch 的第二次请求命中率是 0.992；朴素摘要每次改 `rev:n`，命中率为 0。

## 存储

单文件 SQLite，`node:sqlite` 的 `DatabaseSync`。可用时打开 WAL（文件库）。`checkRuntime()` 会试建 FTS5 和 trigram 表，并跑一次中文分词。Node 22.13+ 能加载该模块，但运行时仍可能打印 ExperimentalWarning；Node 24+ 是更合适的目标。trigram 不可用时标识符检索退化为无法使用 trigram 表，词法 FTS 仍在。

工作区 id 写在行上。默认回忆不跨工作区；`crossWorkspaceSearch` 或单次 `crossWorkspace: true` 才放行。

## 与 dsh 0.2.3-alpha 的差异

这些是对照 `deepseek-ai/deepseek-harness` master 文档和 `packages/util/package-manifest/src/types.ts` 之后记下的，避免把本仓库说成已经链进上游类型。

1. **`dsh.catalog` 不在公开的 `DshManifest` 里。** 当前公开字段是 `manifestVersion`、`bundle`、`profile`、`client`。市场索引和插件卡片的双语文案走 `LocalizedText` / 包描述，未知 JSON 字段会被忽略。本包仍然写了 `dsh.catalog`（中英标题、描述、tags），因为这是我们要对外展示的目录信息；安装器今天不会因为它拒绝包，也不会自动把它画出来。`engines.dsh` 则是 [插件发布教程](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md) 里的安装期范围检查。`@deepseek-ai/dsh-package-manifest` 的 README 仍写着「声明了也不强制」，以发布教程的安装行为为准。
2. **压缩是一个名为 `compaction` 的服务，不是 `registerBackend`。** 上游要子类化 `CompactionEngine`，由基类写 `compaction/start`、摘要、`user/message` 替换和 `compaction/end`。本插件实现了同样的三个操作，集成测试里的宿主用 `registerBackend` 接上。和 `dsh-compaction-basic` 同时装会抢同一个服务名。要用指针压缩，就不要再挂基础摘要后端。
3. **工具 schema。** 一手工具用 `defineTool` 的参数 DSL；`ctx.tools.register` 也接受原始 JSON Schema（MCP 工具走这条）。我们用的是严格 JSON Schema。若某个宿主只认 DSL，需要一层很薄的适配，执行体不用改。
4. **`agent.inject` 的 source。** Session format V4 拒绝旧的 `{ kind: 'plugin', plugin }`。`kind: 'ctxpatch'` 必须在 `@deepseek-ai/dsh-llm` 的 `MessageSourceMap` 上做声明合并，否则宿主拒绝写入。本仓库不依赖该包，所以只把常量留在 `CTX_PATCH_SOURCE`。
5. **`agent/pre-step` 的用户文本位置**在不同预设里可能是 `userText`、`turn.userText` 或 `turn.messages`。插件按这个顺序读。读不到就不会误触发交接。
6. **没有 Schemastery `Config` 导出。** Cordis 习惯用同名 schema 填默认并在加载时失败。这里的默认在 `apply` 里填（启发式巩固、预算 3200、`deepseek-flash`、工作区隔离）。非法组合不会靠 schema 在启动时拒绝。
7. **本仓库能单独 `tsc`，不安装 `@deepseek-ai/*`。** 类型是按文档写的结构类型。真机上的事件字段若再改名，先改 `packages/dsh-ctxpatch/src/host.ts`。

## 已知限制

- 规则巩固器只认约定行首（`决定：`、`待办：`、`取代：`……）。口语里的决定要等 LLM 巩固器，或先写成这种行。
- 图完成的度数阈值和 0.85 衰减是在 CSCR-Bench 的十会话语料上定的。更密的共现图可能把稀有文件挤出前五，或把不该出现的邻居带进来。阈值是代码里的常数，不是学习出来的。
- 向量提供者不会自动选模型，也不做持久化向量索引；每次回忆现算前 20 条。
- 胶囊预算用的是字符级估计（汉字约 1 token，其他约 0.28），不是 DeepSeek 分词器的精确计数。
- 离线基准的「回答」是结构化字段拼出来的，不是模型生成。它衡量记忆有没有把对的证据交到手上。`pnpm bench:live` 才把胶囊交给 `deepseek-flash`。
