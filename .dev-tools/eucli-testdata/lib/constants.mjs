// 测试数据生成器共享常量：与 backend-rs 现行持久化契约保持同源。
// 纯 Node ESM，零第三方依赖。

/** 生成器身份名。 */
export const GENERATOR_NAME = 'eucli-testdata'

/** 生成器标记文件名：仅由本工具写入，用于安全重置与追加的身份识别。 */
export const MARKER_FILE = '.eucli-testdata.json'

/** 生成器标记格式版本：标记结构发生不兼容变化时递增。 */
export const MARKER_FORMAT_VERSION = 1

/** 固定基础时间戳（2026-01-01T00:00:00Z）：所有固化样本据此推导，保证确定性。 */
export const BASE_TIMESTAMP = Date.UTC(2026, 0, 1)

/** 与 backend-rs/src/data_contract.rs 对齐的容器与业务数据版本。 */
export const STORAGE_SCHEMA_VERSION = 1
export const DATA_VERSION = 2

/** 与 backend-rs/src/data_contract.rs 对齐的存储文件清单。 */
export const DATA_FILES = {
  history: 'history.json',
  settings: 'settings.json',
  deletedHistory: 'deletedHistory.json',
  collections: 'collections.json',
  recentFolders: 'recentFolders.json',
}

/** 镜像目录名，与 backend-rs/src/data_contract.rs 的 OUTPUT_IMAGES_DIR_NAME 对齐。 */
export const IMAGES_DIR = 'output-images'

/** 托管图片文件名前缀与后缀，与 backend-rs/src/image_store.rs 对齐。 */
export const MANAGED_IMAGE_PREFIX = 'clipboard-image-'
export const MANAGED_IMAGE_SUFFIX = '.png'

/** 收藏夹根节点契约。 */
export const ROOT_COLLECTION_ID = 'root'
export const ROOT_COLLECTION_NAME = '收藏夹'
export const COLLECTIONS_DOC_VERSION = 2

/** 与 backend-rs/src/domain.rs 对齐的合法主题清单。 */
export const THEME_IDS = [
  'calm-blue',
  'catppuccin-latte',
  'rose-pine-dawn',
  'nord-night',
  'catppuccin-mocha',
  'solarized-paper',
  'everforest-moss',
  'gruvbox-ember',
  'dracula-neon',
  'kanagawa-wave',
  'radix-graphite',
]

/** 与 backend-rs 默认设置对齐的必备基底设置。 */
export const DEFAULT_SETTINGS = {
  autoMonitor: true,
  pollInterval: 1000,
  maxHistory: 50,
  collapseLines: 6,
  theme: 'calm-blue',
}

/** 默认参数：与属性测试保持同一种子，便于互相复现。 */
export const DEFAULT_PRESET = 'showcase'
export const DEFAULT_SEED = 20261211
export const DEFAULT_COUNT = 200

/** 批量随机主题的计数上限：与 normalize_settings 的 maxHistory 上限一致。 */
export const MAX_COUNT = 1000

/** 设置值的安全区间，与 backend-rs/src/domain.rs 的 clamp 规则一致。 */
export const SETTINGS_LIMITS = {
  pollInterval: { min: 200, max: 15_000 },
  maxHistory: { min: 10, max: 1000 },
  collapseLines: { min: 1, max: 50 },
}
