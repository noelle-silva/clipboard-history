> 归属：[开发工具与分支适配器总览](../README.md)

# 通用验证原子

本目录收纳与具体业务无关、可跨项目复用的长期验证工具。每个子目录都是一颗独立「验证原子」，拥有自己的入口、测试与说明；验证命令只依赖 Node 标准库与对应的外部工具，不进入产品源码。

## 验证原子清单

| 工具 | 干嘛的 | 入口 |
| --- | --- | --- |
| [verify-static-lint](verify-static-lint/README.md) | 统一静态检查：`tsc --noEmit`、`eslint .`、`src-tauri` 与 `backend-rs` 双 Rust crate `cargo clippy -- -D warnings`；`--rust-test` 执行双 crate 单元测试 | `node verify-static-lint/run.mjs` |
| [verify-secret-scan](verify-secret-scan/README.md) | 基于 gitleaks 的静态密钥扫描，覆盖工作区、暂存区与全历史 | `node verify-secret-scan/run.mjs` |
| [verify-ui-light](verify-ui-light/README.md) | 轻量前端档：`eucli-inst` 托管真实 backend-rs + Vite，无头浏览器直连验证界面核心链路与后台 API，并核验租约释放、端口关闭与源码零污染 | `node verify-ui-light/run.mjs` |
| [verify-desktop-silent](verify-desktop-silent/README.md) | 完整静默实机档：`eucli-inst` 托管桌面客户端隔离副本，原生 CDP 校验 WebView2、侧车、数据落点与无可见窗口 | `node verify-desktop-silent/run.mjs` |

## `eucli-run` 封装入口

底层原子统一由仓根 `eucli-run.json` 的 `atom-*` 动作声明，封装层只按动作名串行调用：

| 封装 | 串行动作 | 用途 |
| --- | --- | --- |
| `verify-static` | `atom-static-lint` → `atom-secret-scan` → `atom-version-check` | 静态检查、密钥扫描与版本一致性 |
| `verify-unit` | `atom-test-build` → `atom-test-unit` → `atom-test-rust` → `atom-test-secret-scan` | 构建脚本单测、前端单测、Rust 单测与密钥扫描原子单测 |

在仓库根运行封装：

```text
eucli-run run clipboard-history verify-static
eucli-run run clipboard-history verify-unit
```

封装统一通过 `pwsh` 读取 `eucli-run.json` 并按动作名串行执行，失败立即透传子进程非零退出码；任意封装也可嵌套引用其他封装。

`atom-ui-light` 与 `atom-desktop-silent` 分别对应 `launch/eucli-inst.toml` 与 `launch/eucli-inst-desktop.toml` 两份隔离清单，按需单独执行；两者都要求本机 `eucli-inst-server` 已由 FastWindow 或操作者启动。
