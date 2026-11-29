# CSCR-Bench latest

Seed `20261129`. 40 probes. Mean capsule **287** tokens (max 975). Prefix-cache hit rate **0.987**.

| 任务 | no-memory | naive-summary-handoff | lexical-rag-only | ctxpatch-no-graph | ctxpatch-no-ledger | ctxpatch-full |
|---|---:|---:|---:|---:|---:|---:|
| 逐字针回忆 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 释义线索（稍加复习） | 0.00 | 0.00 | 0.75 | 0.75 | 1.00 | 1.00 |
| 跨会话多跳 | 0.00 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 |
| 决定一致性 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 代码续接 | 0.00 | 0.00 | 0.75 | 1.00 | 1.00 | 1.00 |
| 未闭环 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 时间顺序 | 0.00 | 0.00 | 0.00 | 1.00 | 0.00 | 1.00 |
| 拒绝编造 | 1.00 | 0.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| 多次交接取回 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 |
| 前缀缓存 | 0.00 | 0.00 | 0.00 | 1.00 | 1.00 | 1.00 |
| **宏平均** | 0.100 | 0.000 | 0.350 | 0.875 | 0.700 | 1.000 |

- 40 probes, 10 tasks, four domains (refactor, migration, race, paper)
- mean capsule 287 tokens, max 975, prefix immutable=true
- mean second-request prefix hit rate on cache probes=0.987

Each cell is accuracy over the probes in that task (not a single 0/1). `ctxpatch-full` keeps L0 episodes, the L1 ledger, and L2 PageRank. Ablations drop the graph or the ledger. Baselines have no lossless store.
