> 归属：[仓库总入口](../README.md)

# launch：启动配置

让同一个 App 在一台机器上同时跑多份、互不干扰。

## 文件

- `launch.example.json`：示例，进 git。花括号里的是占位，开分支时由 eucli-cf 替换成这个分支的值。
- `launch.local.json`：真正生效的那份，不进 git。开分支时自动生成；手工使用时把示例复制过来，把占位换成实际的值。

## 配置项

| 项 | 作用 | 不写时 |
|---|---|---|
| `instance` | 实例名，追加到程序标识后，单实例锁按它区分 | 用默认标识 |
| `dataDir` | 实例根目录（绝对路径），其下放 `data`（应用数据）与 `webview2`（内嵌浏览器内核数据） | 程序本体旁边 |
| `devServerPort` | 开发时前端开发服务器的端口 | 1433 |

三项都可省略；整个文件不存在时，App 按默认方式启动。

## 生效路径

- `pnpm run build:resources`（开发启动与开发构建都会执行）把 `launch.local.json` 复制到开发程序本体旁边；本地没有这份文件时，同时清掉本体旁边残留的旧副本。
- App 启动时只读本体旁边的这一份，与从哪里启动无关。
- `pnpm run dev`（vite 配置）与 `pnpm run tauri:dev` 都按 `devServerPort` 对齐前端开发服务器端口。
- 正式发版包从不包含这份文件。

## eucli-inst 隔离清单

本目录另有两份 `eucli-inst` 托管清单，供自动化验证向本机 `eucli-inst-server` 申请隔离租约：

| 清单 | 用途 | 就绪探针 |
| --- | --- | --- |
| `eucli-inst.toml` | 轻量前端档：真实 backend-rs + Vite 前端 | `/__clipboard_history_dev_endpoint` |
| `eucli-inst-desktop.toml` | 完整静默实机档：WebView2 桌面客户端隔离副本 | `/json/version` |

两份清单都由外层验证器自动注入路径变量，不手写绕开 `eucli-inst`：

```powershell
# 轻量前端档（由验证原子自动解析并注入 backend-rs 可执行文件）
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs

# 完整静默实机档（由验证原子自动定位或构建装配包）
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs --build-if-missing
```

手工执行时可自行传入 `--var backend_bin=<路径>` 或 `--var app_dir=<装配包目录>`。两份清单都会分配独立端口与隔离目录，并在启停前后核验受保护目录与 Git 工作区不变。

<!-- edm-dep: launch/launch.example.json @ 3cf1ecd62b72 -->
