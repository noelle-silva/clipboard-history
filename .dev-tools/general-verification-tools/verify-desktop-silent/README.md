> 归属：[通用验证原子](../README.md)

# verify-desktop-silent：完整静默实机档验证

在真实 `eucli-inst` 租约内启动桌面客户端隔离副本，用原生 CDP 校验 WebView2 页面、backend-rs 侧车、隔离数据落点与无可见窗口，再硬核验进程树退出、CDP 端口关闭、租约释放与源码仓零污染。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 指定构建通道的装配包（尊重调用方指定目录，不做陈旧判定与自动构建）
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs --app-dir dist-app/v5-windows-dev/package

# 默认：在 release / dev 候选中选用不陈旧于源码的最新装配包；
# 全部缺失或均已陈旧时自动运行 pnpm run build:app:dev 后再验收
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs
```

## 参数

| 参数 | 作用 | 缺省 |
| --- | --- | --- |
| `--app-dir <dir>` | 装配包目录，可传 `package` 本体或其上一级 stage 目录；显式指定时直接验收 | 自动选择最新且不陈旧于源码的 release / dev 候选 |
| `--build-if-missing` | 兼容选项：未显式指定 `--app-dir` 时，缺失或陈旧都会自动构建 | 自动判定并构建 |
| `-h` / `--help` | 显示帮助 | — |

## 装配包选择与陈旧判定

未显式指定 `--app-dir` 时：

- 同时检查 release（`dist-app/v5-windows/package`）与 dev（`dist-app/v5-windows-dev/package`）两个通道；
- 以应用本体与 backend sidecar 两个关键二进制中较旧的修改时间为准；
- 与 `src/`、`src-tauri/src/`、`backend-rs/src/`、`backend-rs/Cargo.toml`、`src-tauri/Cargo.toml` 的最新修改时间比较；
- 优先选用不陈旧于源码且关键二进制最新的一份；
- 全部缺失或均已陈旧时自动执行 `pnpm run build:app:dev`，构建完成后再按同一规则选取。

这样可以避免误用早于源码修改的旧 release 装配包（旧 sidecar 可能缺少 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1` 支持，从而读取宿主机剪贴板并导致空态断言失败）。

## 验证链路

1. 外层定位装配包（`clipboard-history-app.exe` 与 `clipboard-history-backend.exe` 必须齐备）；
2. 通过 `eucli-inst run --manifest launch/eucli-inst-desktop.toml --var app_dir=<目录>` 拉起隔离实例；
3. `scripts/launch-desktop-silent.mjs` 把装配包复制到租约 `temp` 目录，写入指向租约 `data` 目录与唯一实例名的 `launch.local.json`，重定向 `LOCALAPPDATA` / `APPDATA` / `TEMP`，并以 `--fw-action hide` 与 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<租约端口>` 静默启动；
4. 内层经原生 CDP：
   - 重新加载 WebView2 页面并从生命周期起点采集诊断，要求页面挂载、0 console error、0 uncaught pageerror；
   - 通过 Tauri 命令读取真实 `data_dir_status` 与 `backend_endpoint`，要求数据目录严格落在租约 `data` 目录内、后台为直连通道；
   - 枚举 Win32 进程树，确认 backend-rs 侧车在运行、应用与侧车可执行文件均来自隔离副本、没有从源码仓启动的可执行文件；
   - 多次采样可见顶层窗口，要求目标进程树不存在可见窗口；
5. 外层核验进程树退出、CDP 端口关闭、租约不再活跃、`git status` 前后一致。

## 构建通道

`--app-dir` 与本脚本的默认候选同时支持：

- release 通道：`dist-app/v5-windows/package`；
- dev 通道：`dist-app/v5-windows-dev/package`。

dev 构建不再在 `src-tauri/tauri.conf.dev.json` 内硬编码 CDP 端口，统一由 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 注入租约端口，保证多实例并行时互不抢占。

## 运行时注入

`launch/eucli-inst-desktop.toml` 负责：

- 分配 `cdp` 端口与隔离 `data` / `temp` / `logs` / `user_data` / `evidence` 目录；
- 注入 `CLIPBOARD_HISTORY_DESKTOP_APP_DIR`、`CLIPBOARD_HISTORY_DESKTOP_INSTANCE`、目录变量、CDP 端口与 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1`；
- 以 `/json/version` 作为就绪探针；
- 以 `[protect] paths = ["data"] git_clean = true` 执行零污染核验。

## 产物与证据

- 报告写入 `eucli-inst` 分配的 `evidence` 目录（`desktop-silent-report.json`），不落源码树；
- 装配副本、WebView2 用户数据与重定向后的 AppData 全部位于租约隔离目录，原装配目录只读不改。

## 退出码

全部通过 `0`，验证失败 `1`，参数或环境错误 `2`。
