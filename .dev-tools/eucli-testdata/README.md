> 归属：[开发工具与分支适配器总览](../README.md)

# eucli-testdata：零依赖测试数据生成器

按中央《测试数据生成器范式》实现的零外部依赖 Node ESM 生成器：测试数据即代码，随源码共版本演进；源码树不提交任何静态成品样本。

## 三层同构

| 层 | 内容 | 作用 |
| --- | --- | --- |
| 必备基底 | 最小合法 `_meta.json`、设置、空历史与根收藏夹骨架 | 全新铺底即可让 backend-rs 与桌面端在隔离目录冷启动就绪 |
| 主题原子 | `rich-render` / `bulk-random` / `future-version` / `corrupt-state` | 每个主题独立可直调，可自由叠层 |
| 场景预设 | `minimal` / `showcase` / `stress` / `faults` | 常用组合的一站式数据包 |

## 命令

```powershell
# 能力清单（预设、主题与默认参数）
node .dev-tools/eucli-testdata/cli.mjs list
node .dev-tools/eucli-testdata/cli.mjs list --json

# 生成 showcase 到系统临时目录下的自定义目录
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\ch-showcase" --preset showcase

# 固定种子批量生成 300 条历史
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\ch-stress" --preset stress --seed 20261211 --count 300

# 安全叠加新主题 / 安全重置生成器目录
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\ch-showcase" --topic bulk-random --count 20 --append
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\ch-showcase" --preset minimal --reset

# 独立故障样本集合
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\ch-faults" --preset faults
```

## 预设与主题

| 预设 | 组成 | 场景 |
| --- | --- | --- |
| `minimal` | 必备基底 | 最小冷启动与契约冒烟 |
| `showcase` | 基底 + `rich-render` | 人工/AI 界面目检与真机验证 |
| `stress` | 基底 + `bulk-random` | 列表滚动、检索与高压验证 |
| `faults` | `future-version` + `corrupt-state` 子目录 | 负向验收（不含基底） |

| 主题 | 类型 | 内容 |
| --- | --- | --- |
| `rich-render` | 数据 | 多行长代码、Markdown、JSON、中文/Emoji、特殊字符与 URL、文件类条目、程序内生成的最小合法 PNG、多级收藏夹与图片/图文条目 |
| `bulk-random` | 数据 | 固定种子批量历史与收藏夹分配；同种子同参数产出完全一致 |
| `future-version` | 故障 | 高于当前 schema/数据版本的冻结元数据，验证跨版本拒收 |
| `corrupt-state` | 故障 | 损坏/截断 JSON 与坏迁移日志，验证明确容错或快速失败 |

故障主题始终写入 `<out>/<主题>/<样本>/` 子目录，绝不与根目录基底数据混写。

## 生命周期

| 参数 | 语义 |
| --- | --- |
| （默认） | 只接受全新或空目录，非空目录直接报错，避免误覆盖 |
| `--append` | 仅接受空目录或带生成器标记的目录；历史条目冲突时使用确定性后缀，收藏节点冲突时使用 `-b2`、`-b3` 唯一 ID，绝不覆盖既有条目 |
| `--reset` | 仅允许清空带生成器标记的非空目录；无标记的陌生目录一律拒绝且不做任何改动 |

## 目标路径防护

以下目标会在写入前立即报错退出，绝不静默回退：

- 空路径或纯空白路径；
- 仓库源码树内部、仓库本身，以及包含仓库的祖先目录；
- 盘符根（Windows）或文件系统根（POSIX）；
- 系统目录（如 `SystemRoot`、Program Files、ProgramData、`/etc`、`/usr`）；
- 宿主机真实应用数据目录（`com.fastwindow.clipboardhistory` 及其 dev 标识）；
- 用户主目录本身与已存在的非目录路径。

## 确定性与契约

- 固定基础时间戳 `2026-01-01T00:00:00Z` 与 mulberry32 伪随机数生成器：同参数同种子产出字节级一致；
- 生成的数据严格遵循 `backend-rs/src/data_contract.rs`、`store.rs`、`model.rs`、`image_store.rs` 的现行持久化契约；
- 图片由 `node:zlib` 在程序内生成，文件名与 `img:<sha256>` 引用严格匹配托管图片规则；
- 图片条目使用相对文件名作为 `path`，数据目录整体搬迁后仍可被图片服务解析。

## 输出布局

```text
<out>/
  _meta.json                 # schemaVersion=1 / dataVersion=2
  settings.json
  history.json
  deletedHistory.json
  collections.json
  recentFolders.json
  output-images/clipboard-image-<sha256>.png
  .eucli-testdata.json       # 生成器标记（重置/追加身份依据）
  future-version/...         # 仅故障主题
  corrupt-state/...          # 仅故障主题
```

## 测试

```powershell
node --test ".dev-tools/eucli-testdata/tests/**/*.test.mjs"
```

覆盖能力清单、基底/主题/预设结构、同种子确定性、追加防重、安全重置与非法目标拒绝。真实租约消费验证见 [verify-testdata](../general-verification-tools/verify-testdata/README.md)。
