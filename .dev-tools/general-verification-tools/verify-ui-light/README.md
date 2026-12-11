> 归属：[通用验证原子](../README.md)

# verify-ui-light：轻量前端档隔离验证

在真实 `eucli-inst` 租约内托管「真实 backend-rs + Vite 前端」，用无头浏览器直连真实后台执行界面核心链路，再硬核验租约释放、端口关闭与源码仓零污染。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 默认：缺少 backend-rs 可执行文件时先构建，再执行完整验证
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs

# 不自动构建，仅使用已有 backend-rs 可执行文件
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs --skip-build
```

## 参数

| 参数 | 作用 | 缺省 |
| --- | --- | --- |
| `--skip-build` | backend-rs 可执行文件缺失时直接失败，且不触发重建 | 缺失或 `backend-rs/src`、`backend-rs/Cargo.toml` 晚于二进制时自动运行 `pnpm run build:backend` |
| `-h` / `--help` | 显示帮助 | — |

## 验证链路

1. 外层定位 `src-tauri/binaries/clipboard-history-backend-<宿主三元组>.exe`（可由 `CLIPBOARD_HISTORY_BACKEND_BIN` 覆盖）；缺失或 `backend-rs/src`、`backend-rs/Cargo.toml` 晚于二进制时自动重新构建（`--skip-build` 仅关闭构建行为）；
2. 通过 `eucli-inst run --manifest launch/eucli-inst.toml --var backend_bin=<路径>` 拉起隔离实例；
3. 内层经原生 CDP 驱动本机 Chrome/Edge：
   - 页面挂载并连上真实 backend-rs，无启动失败提示、0 console error、0 uncaught pageerror；
   - 通过真实界面新建收藏夹、新建条目、检索过滤、设置面板开关与视图切换；
   - 通过后台 WebSocket API 新建收藏夹与条目并重新读取，确认设置已持久化；
   - 全程不调用任何剪贴板写入接口，也不向宿主机剪贴板写入数据；
4. 外层核验 Web 端口关闭、租约不再活跃、`git status` 前后一致。

## 运行时注入

`launch/eucli-inst.toml` 负责：

- 分配 `web` 端口与隔离 `data` / `temp` / `logs` / `evidence` 目录；
- 注入 `CLIPBOARD_HISTORY_BACKEND_BIN`、`CLIPBOARD_HISTORY_DEV_WEB_PORT`、`CLIPBOARD_HISTORY_DEV_DATA_DIR`、`CLIPBOARD_HISTORY_DEV_TEMP_DIR` 与 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1`；
- 以 `/__clipboard_history_dev_endpoint` 作为就绪探针；
- 以 `[protect] paths = ["data"] git_clean = true` 执行零污染核验。

`scripts/dev-web-harness.mjs` 在租约内启动 backend-rs 并解析其 stdout `ready` JSON，再启动 Vite；Vite 仅在 `CLIPBOARD_HISTORY_BROWSER_DIRECT=1` 时通过 `src/gateway/` 下的受控适配接管 `@tauri-apps/api`，正常 Tauri 开发与生产构建不受影响。

## 产物与证据

- 报告写入 `eucli-inst` 分配的 `evidence` 目录（`ui-light-report.json`），不落源码树；
- Vite 依赖预构建缓存改道租约 `temp` 目录；
- 浏览器配置目录同样位于租约 `temp` 目录，验证结束随租约回收。

## 退出码

全部通过 `0`，验证失败 `1`，参数或环境错误 `2`。
