// 固化样本的契约描述：生成器与验证原子共用同一份事实，避免两边漂移。
// 纯 Node ESM，零第三方依赖。

/**
 * rich-render 主题的固定标识与期望值。
 * 验证原子据此在真实界面与后台快照中核对固化样本是否被完整装载。
 */
export const RICH_RENDER = {
  /** 用于界面检索命中的锚点词。 */
  searchQuery: '渲染锚点',
  /** 检索命中后必须出现的完整句子。 */
  searchExpectText: '渲染锚点：中文、Emoji（😀🚀✨）与特殊字符均应完整呈现',
  /** 多级收藏夹名称。 */
  rootFolderName: '工作资料',
  nestedFolderName: '项目文档',
  imageFolderName: '图片收藏',
  notesFolderName: '零散记录',
  /** 两级目录下的条目标题。 */
  nestedItemTitle: '渲染说明',
  /** 图片收藏中的条目标题。 */
  imageItemTitle: '示例图片',
  /** 文件类历史条目必须包含的路径。 */
  filesEntryPath: 'showcase/docs/设计说明.md',
  /** 文件类历史条目的条数。 */
  filesEntryCount: 4,
  /** 图像历史条目的 alt 文本（与前端 LazyImagePreview 一致）。 */
  imageAlt: '剪贴板图片',
}

/**
 * 冻结的故障样本清单：每项描述一个独立数据目录及其预期后台行为。
 * - reject：backend-rs 必须明确报错退出，错误信息需命中 errorPattern；
 * - ready：backend-rs 必须明确容错并继续启动，同时按 expectations 校验快照。
 */
export const FAULT_CASES = [
  {
    id: 'future-schema',
    topic: 'future-version',
    relativeDir: 'future-version/schema-newer',
    description: '容器 schema 版本高于当前程序支持的样本',
    expect: 'reject',
    errorPattern: '数据容器版本过高',
  },
  {
    id: 'future-data',
    topic: 'future-version',
    relativeDir: 'future-version/data-newer',
    description: '业务数据版本高于当前程序支持的样本',
    expect: 'reject',
    errorPattern: '业务数据版本过高',
  },
  {
    id: 'bad-meta',
    topic: 'corrupt-state',
    relativeDir: 'corrupt-state/bad-meta',
    description: '损坏的元数据 + 可读历史：应按旧版默认值容错并重写元数据',
    expect: 'ready',
    expectations: {
      historyContents: ['损坏元数据样本：损坏 meta 不应阻断历史读取'],
      metaRewritten: true,
    },
  },
  {
    id: 'truncated-history',
    topic: 'corrupt-state',
    relativeDir: 'corrupt-state/truncated-history',
    description: '截断的历史 JSON：应按空历史容错并重写历史文件',
    expect: 'ready',
    expectations: {
      historyEmpty: true,
      historyRewritten: true,
    },
  },
  {
    id: 'truncated-collections',
    topic: 'corrupt-state',
    relativeDir: 'corrupt-state/truncated-collections',
    description: '截断的收藏 JSON：应回退为单根收藏夹并保证历史可读',
    expect: 'ready',
    expectations: {
      historyContents: ['截断收藏样本：历史仍应可读'],
      collectionsOnlyRoot: true,
    },
  },
  {
    id: 'bad-migrations',
    topic: 'corrupt-state',
    relativeDir: 'corrupt-state/bad-migrations',
    description: '损坏的迁移日志：必须快速失败，不得静默忽略',
    expect: 'reject',
    errorPattern: '解析迁移日志失败',
  },
]
