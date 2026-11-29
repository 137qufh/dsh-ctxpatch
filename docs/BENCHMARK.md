# CSCR-Bench

Cross-Session Continuity & Recall。固定种子 `20261129`，中英混合。10 类任务，每类 4 道独立题，共 40 题。领域是后端重构、库表迁移、竞态调试和论文笔记。每题前面有与技术事实无关的干扰回合。离线跑不需要 API key，本机约 1 秒。

## 复现

```sh
pnpm install
pnpm bench
```

结果写入 `benchmarks/results/latest.md` 和 `benchmarks/results/latest.json`。`pnpm --filter @dsh-ctxpatch/cscr-bench test` 会再跑一遍并检查 `ctxpatch-full` 的宏平均高于词法 RAG，且多跳、决定、弃权、缓存、十次交接这些断言成立。

可选的在线跑法：

```sh
DEEPSEEK_API_KEY=... pnpm bench:live
```

没有密钥时进程打印一行说明并以 0 退出。有密钥时，它把一道逐字针题的胶囊交给 `deepseek-flash`（可用 `DEEPSEEK_MODEL` 覆盖），要求回答包含 `REFACTOR-KEY-7F3A`。这不是 40 题的完整在线评分。

## 语料

题目在 `packages/cscr-bench/src/probes.ts`。每题有自己的工作区，所以题与题不串味。事实写在两句干扰闲聊之后，摘要基线只保留开头 80 字，看不见后文。交接题每个会话结束都 `handoff`，最早一会话里的锚点要还能逐字 `restore`。

四类领域各覆盖：重构口令与 `parseConfig`、schema / MySQL→Postgres、锁顺序与竞态编号、论文引用格式与笔记路径。多跳题的文件那一行故意不含线索里的专名。决定题的旧方案带「初稿 / draft」，词法分因此更高。有一题释义只通过「青鸟 = 发布密钥」这种术语边才能走到密钥字符串。

## 任务

每题对错记 0 或 1。任务分是该类 4 题的准确率。宏平均是 10 个任务分的算术平均。

1. **逐字针回忆。** 线索就是那串编号。
2. **释义线索。** 「稍加复习」加代号，不重复密钥本身。其中两题代号和密钥在不同回合，靠术语边连接。
3. **多跳。** 专名 → 职责 → 方案 → 文件。文件回合不含专名。
4. **决定一致性。** 回答含仍有效的选择，且不含已被取代的名字。含中文口语「放弃 X，改用 Y」和英文 `let's switch from X to Y`。
5. **代码续接。** 胶囊里同时有符号和路径。有一题的线索和原文没有共同词，只能靠胶囊。
6. **未闭环。** 仍开放的待办在，已完成的不在。
7. **时间顺序。** 三个方案按 `validFrom` 出现。词法把带「时间顺序」的最新一条排在前面。
8. **拒绝编造。** Kubernetes、Kafka、GraphQL、Redis 都没被决定过。Redis 那题的笔记里有「队列」，但 Redis 这个标识符没出现，应当弃权。
9. **多次交接取回。** 六个会话之后仍能从第一会话逐字取回锚点，胶囊不超过 4000 token。
10. **前缀缓存。** 冻结前缀的第二次请求命中率 ≥ 0.8。朴素摘要每次改写前缀。

## 系统

| 名字 | 实现 |
|---|---|
| `no-memory` | 空回答。弃权题因此得 1 分 |
| `naive-summary-handoff` | 每个会话只留开头 80 字，拼接成「记忆」。缓存探针把 `rev:1` 改成 `rev:2` |
| `lexical-rag-only` | 同一引擎，`useGraph: false`、`useLedger: false`。没有可复用的记忆前缀 |
| `ctxpatch-no-graph` | 词法 + 账本，关掉 PageRank 和跳步完成 |
| `ctxpatch-no-ledger` | 词法 + 图，决定/待办/时间线不再读账本 |
| `ctxpatch-full` | 三层都开，交接胶囊和冻结前缀都用 |

六种系统看的是**同一次**写入。消融只改读取开关，避免「少写了一部分数据」造成的假差距。`no-memory` 和摘要基线不调用 `restore`，因为它们的设定就是没有原文库。

本次提交的离线结果（种子 20261129，40 题）：

| 系统 | 宏平均 |
|---|---:|
| no-memory | 0.100 |
| naive-summary-handoff | 0.000 |
| lexical-rag-only | 0.350 |
| ctxpatch-no-graph | 0.875 |
| ctxpatch-no-ledger | 0.700 |
| ctxpatch-full | 1.000 |

平均胶囊 287 token，最长 975。缓存题的第二次请求前缀命中率 0.987，`prefixImmutable=true`。多数题目会话很短，所以平均胶囊远低于 4000 的上限；超长账本被截断由单元测试单独检查。

## 怎么加一题

在 `packages/cscr-bench/src/probes.ts` 加一条 `probe`。检查器只看字符串或结构化字段，不要调用模型。新事实放在干扰句之后，并用独立的 `workspaceId`。跑 `pnpm bench` 更新 `benchmarks/results`。

## 不声称的事

- 1.000 是这 40 道确定性检查的宏平均，不是开放问题上的模型正确率。
- 词法 RAG 在逐字针、部分释义和部分代码路径上能得高分，因为原文还在。它没有多跳、被取代决定的过滤、时间顺序和冻结前缀。
- token 数是引擎自己的估计，不是 API usage 字段。在线跑法才会看到服务端的 `prompt_cache_hit_tokens`。
