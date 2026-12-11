// 必备基底：最小合法元数据、设置与根收藏夹骨架，确保隔离目录可直接冷启动。
// 纯 Node ESM，零第三方依赖。
import {
  BASE_TIMESTAMP,
  COLLECTIONS_DOC_VERSION,
  DATA_VERSION,
  DEFAULT_SETTINGS,
  ROOT_COLLECTION_ID,
  ROOT_COLLECTION_NAME,
  STORAGE_SCHEMA_VERSION,
} from './constants.mjs'

/** 创建与 backend-rs StoreMeta 对齐的元数据对象。 */
export function createMeta() {
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    dataVersion: DATA_VERSION,
    updatedAt: BASE_TIMESTAMP,
  }
}

/** 创建只含根节点的合法收藏文档。 */
export function createCollectionsDoc() {
  return {
    version: COLLECTIONS_DOC_VERSION,
    rootId: ROOT_COLLECTION_ID,
    nodes: {
      [ROOT_COLLECTION_ID]: {
        id: ROOT_COLLECTION_ID,
        type: 'folder',
        name: ROOT_COLLECTION_NAME,
        children: [],
        createdAt: BASE_TIMESTAMP,
        updatedAt: BASE_TIMESTAMP,
      },
    },
  }
}

/** 创建必备基底数据对象（全部字段均为 backend-rs 现行契约的合法值）。 */
export function createBaseData() {
  return {
    meta: createMeta(),
    settings: { ...DEFAULT_SETTINGS },
    history: [],
    deletedHistory: {},
    collections: createCollectionsDoc(),
    recentFolders: [],
  }
}
