// 生成器数据仓：加载/合并/写出一份符合 backend-rs 持久化契约的数据目录。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import {
  BASE_TIMESTAMP,
  COLLECTIONS_DOC_VERSION,
  DATA_FILES,
  GENERATOR_NAME,
  IMAGES_DIR,
  MANAGED_IMAGE_PREFIX,
  MARKER_FILE,
  MARKER_FORMAT_VERSION,
  ROOT_COLLECTION_ID,
  SETTINGS_LIMITS,
} from './constants.mjs'
import { stableJsonText } from './deterministic.mjs'
import { readJsonFile, resolveInside, writeBytesAtomic, writeTextAtomic } from './fs-utils.mjs'
import { createBaseData, createCollectionsDoc, createMeta } from './scaffold.mjs'
import { OutDirError } from './paths.mjs'

const DATA_LOADERS = {
  history: { file: DATA_FILES.history, validate: Array.isArray, fallback: () => [] },
  settings: { file: DATA_FILES.settings, validate: (value) => isPlainObject(value), fallback: () => null },
  deletedHistory: { file: DATA_FILES.deletedHistory, validate: (value) => isPlainObject(value), fallback: () => ({}) },
  collections: { file: DATA_FILES.collections, validate: (value) => isPlainObject(value), fallback: () => null },
  recentFolders: { file: DATA_FILES.recentFolders, validate: Array.isArray, fallback: () => [] },
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function historyKey(item) {
  return `${item.type}\n${item.content}`
}

function clampInteger(value, { min, max }, field) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`设置项 ${field} 必须是 ${min}-${max} 之间的整数：${value}`)
  }
  return value
}

/** 读取生成器标记；不存在返回 null，存在但不是本工具写入的标记则报错。 */
function readMarker(outDir) {
  const markerPath = path.join(outDir, MARKER_FILE)
  if (!fs.existsSync(markerPath)) return null
  const marker = readJsonFile(markerPath)
  if (!isPlainObject(marker) || marker.generator !== GENERATOR_NAME) {
    throw new OutDirError(`目录存在非本生成器写入的标记文件：${markerPath}`)
  }
  return marker
}

function isDirectoryEmpty(dir) {
  return fs.readdirSync(dir).length === 0
}

/**
 * 预处理输出目录：执行 reset 清理或校验 append 前置条件。
 * @returns {{ append: boolean }}
 */
export function prepareOutputDir(outDir, { append = false, reset = false } = {}) {
  if (append && reset) throw new OutDirError('--append 与 --reset 不能同时使用')
  const exists = fs.existsSync(outDir)
  const empty = !exists || isDirectoryEmpty(outDir)

  if (reset && exists && !empty) {
    if (!readMarker(outDir)) {
      throw new OutDirError('拒绝重置无生成器标记的非空目录')
    }
    fs.rmSync(outDir, { recursive: true, force: true })
  } else if (!empty && !append) {
    throw new OutDirError('输出目录非空；如需叠加请使用 --append，如需重建请使用 --reset')
  } else if (!empty && append) {
    if (!readMarker(outDir)) {
      throw new OutDirError('拒绝追加到无生成器标记的非空目录；请改用全新目录或 --reset')
    }
  }

  fs.mkdirSync(outDir, { recursive: true })
  return { append: append && !empty }
}

/** 从输出目录加载既有生成器数据。 */
function loadData(outDir) {
  const base = createBaseData()
  const data = {
    meta: createMeta(),
    settings: base.settings,
    history: base.history,
    deletedHistory: base.deletedHistory,
    collections: base.collections,
    recentFolders: base.recentFolders,
  }
  for (const [key, loader] of Object.entries(DATA_LOADERS)) {
    const filePath = path.join(outDir, loader.file)
    if (!fs.existsSync(filePath)) continue
    const value = readJsonFile(filePath)
    if (!loader.validate(value)) {
      throw new OutDirError(`既有数据文件不符合生成器契约：${filePath}`)
    }
    data[key] = value
  }
  return data
}

/** 扫描目录中已有的托管图片数量。 */
function countManagedImages(outDir) {
  const imagesDir = path.join(outDir, IMAGES_DIR)
  if (!fs.existsSync(imagesDir)) return 0
  return fs
    .readdirSync(imagesDir)
    .filter((name) => name.startsWith(MANAGED_IMAGE_PREFIX) && name.endsWith('.png'))
    .length
}

/**
 * 一次生成批次的写前状态。
 * 主题只提交数据描述，由本仓统一负责 ID 去重、合并与落盘。
 */
export class DataStore {
  constructor(outDir, { data = null, marker = null } = {}) {
    this.outDir = outDir
    this.data = data
    this.marker = marker
    this.dataEnabled = Boolean(data)
    this.extraFiles = new Map()
  }

  static fresh(outDir) {
    return new DataStore(outDir, { data: null, marker: null })
  }

  static forAppend(outDir) {
    return new DataStore(outDir, { data: loadData(outDir), marker: readMarker(outDir) })
  }

  /** 写入必备基底；追加时只补齐缺失键，绝不覆盖既有数据。 */
  applyScaffold() {
    if (!this.data) this.data = createBaseData()
    const base = createBaseData()
    if (!isPlainObject(this.data.settings)) this.data.settings = base.settings
    if (!Array.isArray(this.data.history)) this.data.history = base.history
    if (!isPlainObject(this.data.deletedHistory)) this.data.deletedHistory = base.deletedHistory
    if (!isPlainObject(this.data.collections) || !isPlainObject(this.data.collections.nodes)) {
      this.data.collections = base.collections
    }
    if (!Array.isArray(this.data.recentFolders)) this.data.recentFolders = base.recentFolders
    this.data.meta = createMeta()
    this.dataEnabled = true
  }

  /** 合并历史条目；追加批次对非图片条目加确定性后缀，图片重复则跳过。 */
  mergeHistory(items, { append = false } = {}) {
    if (!this.data) this.data = createBaseData()
    this.dataEnabled = true
    const seen = new Set(this.data.history.map(historyKey))
    const added = []
    for (const item of items) {
      let candidate = item
      if (append) {
        if (item.type === 'image') {
          if (seen.has(historyKey(item))) continue
        } else {
          let suffix = 1
          while (seen.has(historyKey(candidate))) {
            suffix += 1
            candidate = { ...item, content: `${item.content}\n[追加批次 #${suffix}]` }
          }
        }
      }
      const key = historyKey(candidate)
      if (seen.has(key)) continue
      seen.add(key)
      added.push(candidate)
    }
    this.data.history.push(...added)
    this.data.history.sort((left, right) => right.time - left.time)
    return added
  }

  /** 合并收藏夹节点；追加批次对冲突 ID 使用确定性后缀，并同步父引用。 */
  mergeCollections(additions = {}) {
    if (!this.data) this.data = createBaseData()
    this.dataEnabled = true
    const doc = this.ensureCollectionsDoc()
    const existingIds = new Set(Object.keys(doc.nodes))
    const idMap = new Map()
    const plannedFolders = Array.isArray(additions.folders) ? additions.folders : []
    const plannedItems = Array.isArray(additions.items) ? additions.items : []

    for (const folder of plannedFolders) {
      const actualId = uniqueNodeId(folder.id, existingIds)
      const parentId = resolveParentId(folder.parentId, idMap, doc)
      idMap.set(folder.id, actualId)
      existingIds.add(actualId)
      doc.nodes[actualId] = {
        id: actualId,
        type: 'folder',
        name: folder.name,
        children: [],
        createdAt: folder.createdAt ?? BASE_TIMESTAMP,
        updatedAt: folder.updatedAt ?? BASE_TIMESTAMP,
      }
      doc.nodes[parentId].children.push(actualId)
      doc.nodes[parentId].updatedAt = Math.max(doc.nodes[parentId].updatedAt, doc.nodes[actualId].updatedAt)
    }

    for (const item of plannedItems) {
      const actualId = uniqueNodeId(item.id, existingIds)
      const parentId = resolveParentId(item.parentId, idMap, doc)
      existingIds.add(actualId)
      doc.nodes[actualId] = {
        id: actualId,
        type: 'item',
        title: item.title,
        content: item.content,
        createdAt: item.createdAt ?? BASE_TIMESTAMP,
        updatedAt: item.updatedAt ?? BASE_TIMESTAMP,
      }
      doc.nodes[parentId].children.push(actualId)
      doc.nodes[parentId].updatedAt = Math.max(doc.nodes[parentId].updatedAt, doc.nodes[actualId].updatedAt)
    }

    const recent = Array.isArray(additions.recentFolders) ? additions.recentFolders : []
    for (const plannedId of recent) {
      const actualId = idMap.get(plannedId)
      if (!actualId) continue
      this.data.recentFolders = this.data.recentFolders.filter((id) => id !== actualId)
      this.data.recentFolders.unshift(actualId)
    }
    this.data.recentFolders = this.data.recentFolders.slice(0, 10)
  }

  /** 合并设置补丁：maxHistory 只增不减，其他字段按契约校验后覆盖。 */
  applySettings(patch) {
    if (!patch) return
    if (!this.data) this.data = createBaseData()
    this.dataEnabled = true
    const settings = this.data.settings
    if ('maxHistory' in patch) {
      const next = clampInteger(patch.maxHistory, SETTINGS_LIMITS.maxHistory, 'maxHistory')
      settings.maxHistory = Math.max(settings.maxHistory, next)
    }
    if ('pollInterval' in patch) {
      settings.pollInterval = clampInteger(patch.pollInterval, SETTINGS_LIMITS.pollInterval, 'pollInterval')
    }
    if ('collapseLines' in patch) {
      settings.collapseLines = clampInteger(patch.collapseLines, SETTINGS_LIMITS.collapseLines, 'collapseLines')
    }
    if ('autoMonitor' in patch) settings.autoMonitor = patch.autoMonitor !== false
    if ('theme' in patch) settings.theme = String(patch.theme)
  }

  /** 登记主题产出的额外文件（图片与故障样本），路径必须落在输出目录内。 */
  registerFiles(files = {}) {
    for (const [relativePath, bytes] of Object.entries(files)) {
      const absolutePath = resolveInside(this.outDir, relativePath)
      this.extraFiles.set(absolutePath, bytes)
    }
  }

  ensureCollectionsDoc() {
    if (
      !isPlainObject(this.data.collections)
      || !isPlainObject(this.data.collections.nodes)
      || !isPlainObject(this.data.collections.nodes[this.data.collections.rootId])
    ) {
      this.data.collections = createCollectionsDoc()
    }
    const doc = this.data.collections
    doc.version = COLLECTIONS_DOC_VERSION
    return doc
  }

  /** 落盘全部数据文件、额外文件与生成器标记。 */
  write({ plan, batches }) {
    fs.mkdirSync(this.outDir, { recursive: true })
    if (this.dataEnabled) {
      if (!this.data) this.data = createBaseData()
      this.ensureCollectionsDoc()
      writeTextAtomic(path.join(this.outDir, DATA_FILES.history), stableJsonText(this.data.history))
      writeTextAtomic(path.join(this.outDir, DATA_FILES.settings), stableJsonText(this.data.settings))
      writeTextAtomic(path.join(this.outDir, DATA_FILES.deletedHistory), stableJsonText(this.data.deletedHistory))
      writeTextAtomic(path.join(this.outDir, DATA_FILES.collections), stableJsonText(this.data.collections))
      writeTextAtomic(path.join(this.outDir, DATA_FILES.recentFolders), stableJsonText(this.data.recentFolders))
      writeTextAtomic(path.join(this.outDir, '_meta.json'), stableJsonText(createMeta()))
    }
    for (const [absolutePath, bytes] of this.extraFiles) {
      if (Buffer.isBuffer(bytes)) writeBytesAtomic(absolutePath, bytes)
      else writeTextAtomic(absolutePath, String(bytes))
    }
    const marker = {
      generator: GENERATOR_NAME,
      formatVersion: MARKER_FORMAT_VERSION,
      baseTimestamp: BASE_TIMESTAMP,
      preset: plan.preset,
      topics: plan.topics,
      seed: plan.seed,
      count: plan.count,
      batches,
    }
    writeTextAtomic(path.join(this.outDir, MARKER_FILE), stableJsonText(marker))
    return this.summary({ marker })
  }

  summary({ marker = null } = {}) {
    return {
      outDir: this.outDir,
      history: this.dataEnabled ? this.data.history.length : 0,
      collectionNodes: this.dataEnabled ? Object.keys(this.data.collections.nodes).length : 0,
      images: countManagedImages(this.outDir),
      writtenFiles: this.extraFiles.size + (this.dataEnabled ? 6 : 0) + 1,
      batches: marker ? marker.batches : this.marker ? this.marker.batches : 1,
    }
  }
}

function uniqueNodeId(plannedId, existingIds) {
  if (!existingIds.has(plannedId)) return plannedId
  let suffix = 2
  while (existingIds.has(`${plannedId}-b${suffix}`)) suffix += 1
  return `${plannedId}-b${suffix}`
}

function resolveParentId(plannedParentId, idMap, doc) {
  if (plannedParentId === ROOT_COLLECTION_ID) return doc.rootId
  const actualId = idMap.get(plannedParentId) || plannedParentId
  if (!isPlainObject(doc.nodes[actualId]) || doc.nodes[actualId].type !== 'folder') {
    throw new Error(`收藏夹父节点不存在：${plannedParentId}`)
  }
  return actualId
}
