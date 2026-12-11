> 归属：[通用验证原子](../README.md)

# verify-testdata：测试数据端到端验证

把 `eucli-testdata` 生成的固化样本经真实 `eucli-inst` 租约灌入隔离数据目录，用真实 `backend-rs` + Vite + 无头浏览器核验界面与后台装载结果，并对损坏/跨版本样本执行独立子进程负向验证。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 默认：backend-rs 缺失或源码晚于二进制时自动构建，然后执行完整验证
node .dev-tools/general-verification-tools/verify-testdata/run.mjs

# 仅使用已有 backend-rs，可执行文件缺失时直接失败
node .dev-tools/general-verification-tools/verify-testdata/run.mjs --skip-build
```

## 验证链路

1. **生成器自检**（系统临时目录）：
   - `showcase` / `stress` 同参数同种子两次生成字节级一致，不同种子产出不同；
   - `--append` 保留全部既有节点与历史、ID 唯一且批次递增；
   - `--reset` 只重建带标记目录，陌生非空目录的 `--reset` / `--append` 一律拒绝且内容不变；
   - 空路径、仓库源码树、仓库祖先、文件系统根、系统目录与宿主机应用数据目录全部拒绝；
2. **租约实机核验**：
   - 经 `eucli-inst lease acquire` 申请命名租约，先把 `showcase` 数据灌入隔离 `data` 目录，再 `eucli-inst up` 拉起真实 `backend-rs` + Vite；
   - WebSocket API 校验后台装载全部固化条目：中文/Emoji 文本、文件类条目、图片条目、多级收藏夹与设置基线；
   - 图片服务 `imageBaseUrl` 返回 HTTP 200 且内容为合法 PNG；
   - 无头浏览器校验界面：中文检索命中与过滤、清空恢复、多级收藏夹进入与条目渲染、图片真实加载、0 console error、0 pageerror；
   - 结束后 `eucli-inst down` 核验零污染报告，再 `lease release` 并确认端口关闭、账本无残留；
3. **故障样本负向核验**：
   - `future-version` 两个样本必须由 backend-rs 明确拒绝并命中“数据容器版本过高 / 业务数据版本过高”；
   - `corrupt-state` 的坏元数据、截断历史、截断收藏必须明确容错并按契约重写副本；坏迁移日志必须快速失败；
   - 全部核验只在副本上进行，原始冻结样本目录前后摘要必须一致；
4. **收尾**：清理系统临时目录、核验 Git 工作区前后一致、报告写入租约 `evidence` 目录。

## 安全约束

- 进程入口即设置 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1`，并传递给所有子进程与租约清单；
- 全程不调用剪贴板读写接口，不触碰宿主机系统剪贴板；
- 数据只落在系统临时目录与 `eucli-inst` 隔离目录，不写仓库源码树。

## 产物与证据

- 实机报告：`<lease>/evidence/testdata-report.json`（含快照摘要、检查项、控制台诊断与页面快照）；
- 生成器自检与故障样本均在系统临时目录运行，结束后删除；
- 租约释放后由 `eucli-inst` 账本核验无残留。

## 退出码

全部通过 `0`，验证失败 `1`，参数或环境错误 `2`。
