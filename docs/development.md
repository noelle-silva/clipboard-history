> 归属：[文档总索引](README.md)

# 开发、构建与测试

本应用采用 Tauri v2（Rust）+ React/Vite（pnpm）+ Rust sidecar（`backend-rs/`）架构。完整脚本清单以 `package.json` 为准，应用声明以 `fw-app.json` 为准。

如需自定义输出目录或多实例并行调试，先看 [dev/README.md](../dev/README.md) 与 [launch/README.md](../launch/README.md)。

## 常用开发与构建入口

```powershell
pnpm run tauri:dev           # 开发启动（前端端口按 launch/launch.local.json 对齐）
pnpm run build:backend       # 编译 Rust sidecar
pnpm run build:ui            # backend + vite + resources
pnpm run build:app:dev       # 装配开发态程序目录
pnpm run build:app           # 装配正式态程序目录
pnpm run apps:version:check  # 校验版本号一致性
```

## 自动化验证

```powershell
pnpm run test:build          # 构建与打包脚本单测
pnpm run test:unit           # 前端 Vitest 契约单测
pnpm run lint                # 统一静态检查（tsc + eslint + 双 Rust crate clippy）
node .dev-tools/general-verification-tools/verify-secret-scan/run.mjs       # 静态密钥扫描
node .dev-tools/general-verification-tools/verify-static-lint/run.mjs --rust-test  # 双 Rust crate 单测
```

验证原子的职责、参数与产物落点见 [.dev-tools/general-verification-tools/README.md](../.dev-tools/general-verification-tools/README.md)。

`eucli-run.json` 提供对应的 `atom-*` 原子与 `verify-static` / `verify-unit` 薄封装，具体动作清单以该文件为准。

<!-- edm-dep: package.json @ 6837a00cd03f -->
<!-- edm-dep: fw-app.json @ d6096cba72a1 -->
