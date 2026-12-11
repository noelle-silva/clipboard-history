> 归属：[通用验证原子](../README.md)

# verify-ui-property：随机 UI 属性探索

在真实 `eucli-inst` 租约内托管「真实 backend-rs + Vite 前端」，用无头浏览器执行固定种子的随机界面操作序列，逐步硬校验时序不变量。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 默认种子与步数：可精确复现
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs

# 换种子与加大步数做深度探索
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs --seed 42 --steps 80
```

## 参数

| 参数 | 作用 | 缺省 |
| --- | --- | --- |
| `--seed <n>` | 固定随机种子；失败时可直接复用 | `20261211`（或环境变量 `PROPERTY_SEED`） |
| `--steps <n>` | 随机操作步数，范围 1–400 | `30` |
| `--skip-build` | backend-rs 可执行文件缺失时不自动构建 | 缺失或源码更新时自动运行 `pnpm run build:backend` |
| `-h` / `--help` | 显示帮助 | — |

## 随机操作集合

- 切换剪贴板 / 收藏夹视图；
- 在顶栏搜索框输入特殊字符、Unicode/Emoji、超长串并清空；
- 新建收藏夹、新建文本条目；
- 通过右键菜单重命名收藏夹；
- 二次确认删除收藏夹；
- 进入子收藏夹并返回根收藏夹；
- 开关设置面板的自动监控项；
- 切换当前 / 全局检索范围；
- 打开并关闭最近收藏夹菜单；
- 滚动内容区与 Tab / Shift+Tab / 方向键 / Escape 键盘导航。

所有操作都避开了会写入宿主机 OS 剪贴板的复制动作（不点击剪贴板历史卡片或收藏条目的复制区域），实例以 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1` 运行。

## 每步不变量

1. 全程 0 `console.error`、0 `pageerror`；
2. `#app` 根节点与顶栏始终挂载，顶栏按钮保持可交互；
3. 页面不出现启动失败提示，正文非空；
4. 步骤开始前可关闭全部弹窗/菜单，残留即判定状态失同步。

任一步失败时，报告会给出确切 `--seed`、失败步号、失败动作与完整操作轨迹，可直接以同一 `--seed` 重放。

## 运行时注入

复用 `launch/eucli-inst.toml`：分配 `web` 端口与隔离 `data` / `temp` / `logs` / `evidence` 目录，注入 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1`，并以 `/__clipboard_history_dev_endpoint` 作为就绪探针。Vite 依赖预构建缓存与浏览器配置目录都位于租约 `temp` 目录。

## 产物与收尾

- 报告写入租约 `evidence` 目录（`ui-property-report.json`），不落源码树；
- 外层核验 Web 端口关闭、租约不再活跃、`git status` 前后一致，并确认无 `backend-rs/proptest-regressions/` 残留。

## 退出码

全部通过 `0`，探索失败 `1`，参数或环境错误 `2`。
