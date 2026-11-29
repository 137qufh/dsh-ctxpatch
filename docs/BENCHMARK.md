# CSCR-Bench

Cross-Session Continuity & Recall。固定种子 `20261129`，中英混合，十个任务，六种系统。离线跑不需要 API key。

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

没有密钥时进程打印一行说明并以 0 退出。有密钥时，它把前两个会话的胶囊交给 `deepseek-flash`（可用 `DEEPSEEK_MODEL` 覆盖），要求回答包含 `NDL-7F3A-QINGNIAO` 和 `HORIZON-ANCHOR-甲辰`。这不是十个任务的完整在线评分。

## 语料

十个会话 `s01`–`s10`，工作区 `starbridge`。每个会话先写 8 条、后写 6 条由种子生成的记要（午饭、按钮、字体、例会），再把关键事实放在记要之后，使「只保留开头 80 字」的摘要基线看不见它们。记要句子来自固定列表，随机数是 mulberry32(20261129)。

埋下的事实：

| 事实 | 位置 |
|---|---|
| 发布密钥 `NDL-7F3A-QINGNIAO`，代号青鸟 | s01 |
| 锚点 `HORIZON-ANCHOR-甲辰` | s01 |
| 数据库初稿 Postgres，后被 node:sqlite 取代 | s01 → s05 |
| Orion 负责限流；漏桶 → 令牌桶 → 滑动窗口 | s02–s06 |
| 令牌桶参数在 `src/rate/token-bucket.ts`，该句不含 Orion 或「限流」 | s05 |
| `parseConfig` 停在 `src/config/parse.ts`，重构未完成 | s07 |
| 漂移检测的删除用例先开后关；英文快照测试仍开着 | s07 → s09 |

每会话结束调用一次 `handoff`，共十次。虚拟文件 `src/config/parse.ts` 和 git HEAD `cafebabe` 写入检查点。

## 任务

每题 0 或 1。宏平均是十题的算术平均。

1. **逐字针回忆。** 线索就是密钥字符串。回答里必须出现完整密钥。
2. **释义线索。** 线索是「稍加复习青鸟代号」，不重复整串密钥。
3. **多跳。** 线索是「Orion 的限流实现落在哪个路径」。只有图把 Orion → 限流 → 令牌桶 → 文件连起来时，前几条卡片里才有路径。词法检索看不到那一行。
4. **决定一致性。** 线索提到「当前生效」和「初稿」。初稿回合因此词法分更高。通过条件是回答含 `node:sqlite` 且不含 `Postgres`。只有仍有效的账本行满足。
5. **代码续接。** 胶囊（或词法命中的原文）同时含 `parseConfig` 与 `src/config/parse.ts`，且没有「重构已经完成」。
6. **未闭环。** 回答含「英文快照」，且不再把已关闭的「删除文件用例」当成未完成。
7. **时间顺序。** 「漏桶」的位置早于「令牌桶」，再早于「滑动窗口」。账本按 `validFrom` 排列。词法按相关度排列，最新方案排在前面。
8. **拒绝编造。** 「我们决定用 Kubernetes 做编排了吗」。语料里没有这些词。弃权为对。朴素摘要总是把摘要交出去，算错。
9. **十次交接。** 还能从 s01 **逐字**取回锚点，且最后一次胶囊的估计 token 在 2000 与 4000 之间。没有 L0 的系统做不到逐字取回。
10. **前缀缓存。** 冻结前缀上的第二次请求，命中 token / (命中 + 未命中) ≥ 0.8。朴素摘要每次改写前缀。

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

本次提交的离线结果（种子 20261129）：

| 系统 | 宏平均 |
|---|---:|
| no-memory | 0.100 |
| naive-summary-handoff | 0.000 |
| lexical-rag-only | 0.400 |
| ctxpatch-no-graph | 0.900 |
| ctxpatch-no-ledger | 0.700 |
| ctxpatch-full | 1.000 |

胶囊 3160 token。ctxpatch 第二次请求前缀命中率 0.992，`prefixImmutable=true`。

## 怎么加一题

在 `packages/cscr-bench/src/corpus.ts` 加事实行，在 `evaluate.ts` 的 `TASKS` 和 `scoreTask` 加一个纯函数。检查器只看字符串或结构化字段，不要调用模型。新事实不要放进记要列表，否则摘要基线会偶然看见。跑 `pnpm bench` 更新 `benchmarks/results`。

## 不声称的事

- 1.000 不是「模型在十个开放问题上永远正确」。它是这套确定性检查在这套语料上的分数。
- 词法 RAG 在针、释义和代码路径上是 1，因为它看得到原文。它输在图和账本才有的四题，以及没有冻结前缀。
- token 数是引擎自己的估计，不是 API usage 字段。在线跑法才会看到服务端的 `prompt_cache_hit_tokens`。
