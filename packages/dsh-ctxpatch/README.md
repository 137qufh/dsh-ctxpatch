# dsh-ctxpatch

DeepSeek Harness 插件。海马体式情景记忆：L0 原文不丢、L1 账本、L2 PageRank、冻结工作记忆胶囊。

```sh
dsh plugin add dsh-ctxpatch
```

`engines.dsh`：`>=0.2.2 <0.3.0`。配置与命令见仓库根目录的 [使用指南](../../docs/GUIDE.md)。

入口导出 `name`、`inject`、`apply`。`cordis.patch.yml` 由 `package.json` 的 `dsh.bundle.patch` 指向。
