# CSCR-Bench latest

Seed `20261129`. Offline heuristic consolidator, no API key. Capsule tokens: **3160**.

| 任务 | no-memory | naive-summary-handoff | lexical-rag-only | ctxpatch-no-graph | ctxpatch-no-ledger | ctxpatch-full |
|---|---:|---:|---:|---:|---:|---:|
| 逐字针回忆 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 释义线索（稍加复习） | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 跨会话多跳 | 0.00 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 |
| 决定一致性 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 代码续接 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 未闭环 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 时间顺序 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 拒绝编造 | 1.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 十次交接 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 |
| 前缀缓存 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 |
| **宏平均** | 0.100 | 0.000 | 0.400 | 0.900 | 0.700 | 1.000 |

- ten handoffs, last capsule 3160 tokens, prefix immutable=true
- second-request prefix hit rate for ctxpatch=0.992

Scores are 0 or 1 per task. `ctxpatch-full` keeps L0 verbatim episodes, the L1 ledger, and L2 PageRank. Ablations drop the graph or the ledger. Baselines have no lossless store.
