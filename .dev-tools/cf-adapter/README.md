# cf-adapter（clipboard-history 契约 3 适配器）

基于 v5 Tauri 桌面应用统一契约 3 模板：提供依赖缓存隔离、正式产物构建与清理、隐藏式隔离实例启停与全量回归测试。

## 正式打包（`package` 子命令）

```sh
eucli-cf exec -- node .dev-tools/cf-adapter/index.mjs package
```

- 由 `eucli-run` 的 `package` 动作调度执行（实际入口是 `run-ephemeral.mjs`，见下节），必须在 `eucli-cf exec` 注入的环境变量下运行。
- 依赖 `EUCLI_CF_WORKTREE`、`EUCLI_CF_BUILD_DIR`、`EUCLI_CF_DEPS_DIR`、`EUCLI_CF_DEPS_STORE`；先准备好 npm 共享缓存，再按**真实 Release 参数**执行：
  `npm run build:backend:release` → `npx vite build` → `npm run build:resources` → `cargo build --release`。
- 产物全部落在当前分支自己的构建区，与 `verify` 的快速档位彻底隔离：
  - `release-cargo-target/`：Release 编译目标目录；
  - `release-stage/package/`：装配后的程序包（含 `fw-app.json` 运行时清单）；
  - `release-out/<id>-<version>-windows.zip`：原始商店基础包。
- `stdout` **只输出一行紧凑 JSON**（日志一律走 `stderr`）：

  ```json
  {"appId":"clipboard-history","version":"x.y.z","zipName":"...","zipPath":"...","sha256":"...","sizeBytes":12345,"stageDir":"..."}
  ```

  该契约直接面向 `eucli-run`，**不再包装 `{ status: 'ok', data }`**。
- 失败时向 `stderr` 写可读错误并以退出码 `1` 结束；无论成败都会清理工作树中间产物并还原行尾。
- 原有 7 个子命令（`deps`、`build`、`start`、`health`、`stop`、`seed`、`test`）行为与 `{"status":"ok"}` 契约保持不变。

## 临时分支隔离调度（`run-ephemeral.mjs`）

`eucli-run.json` 中的 `package` / `package-cleanup` / `test` 动作统一经由该脚本调度，仅使用 Node 内置模块，不写任何磁盘文件。

```sh
# 打包：开出 000-ephemeral/pkg-<ts>-<pid> 临时分支，在分支内真实 Release 编译并打原始 ZIP
eucli-run run clipboard-history package

# 收尾：退役打包阶段留下的临时分支（发布成功与失败都会调用）
eucli-run run clipboard-history package-cleanup -- <branch>

# 测试：开出 000-ephemeral/test-<ts>-<pid> 临时分支，在分支内跑 npm run test，结束后无条件退役
eucli-run run clipboard-history test
```

- `package`：调用 `eucli-cf branch new` 开临时分支并 `wait`，再以 `eucli-cf exec --branch <临时分支> -- node .dev-tools/cf-adapter/index.mjs package` 在临时分支内打包；成功时**暂不退役**，把 `branch` 字段并入打包 JSON 写回 `stdout`；失败时立即退役临时分支并返回退出码 `1`。
- `package-cleanup [branch]`：传入分支时先校验必须以 `000-ephemeral/pkg-` 开头（严防误退役普通开发分支）再退役；未传入时枚举 `eucli-cf status` 中所有 `000-ephemeral/pkg-` 分支逐一退役，输出 `{"status":"ok","retired":[...]}`。
- `test`：临时分支内执行 `npm run test`，无论成败都在 `finally` 中退役临时分支，并按测试退出码退出。
