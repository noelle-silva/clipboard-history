// bulk-random：按固定种子批量生成结构合法的历史记录与收藏夹分配。
// 同种子同参数产出完全一致，用于列表滚动、检索与高压验证。
// 纯 Node ESM，零第三方依赖。
import { BASE_TIMESTAMP } from '../lib/constants.mjs'
import { createRandom } from '../lib/deterministic.mjs'
import { createSamplePng, managedImageAsset } from '../lib/png.mjs'

const TEXT_WORDS = [
  '批量文本',
  '中文内容',
  'Emoji 😀🚀✨',
  '特殊字符 <>&"\'',
  'URL https://example.com/bulk?q=%E6%89%B9%E9%87%8F',
  'JSON {"batch":true,"index":0}',
  '多行\n第二行文本',
]

const FILE_EXTENSIONS = ['md', 'txt', 'json', 'png', 'pdf']

function buildTextContent(rng, index) {
  const first = rng.pick(TEXT_WORDS)
  const second = rng.pick(TEXT_WORDS)
  const separator = rng.bool(0.4) ? '\n' : ' | '
  return `批量历史 #${index}${separator}${first}${separator}${second}${separator}token-${rng.int(1_000_000).toString(16)}`
}

function buildFileEntries(rng, index) {
  const total = 1 + rng.int(4)
  const entries = []
  for (let entryIndex = 0; entryIndex < total; entryIndex += 1) {
    const extension = rng.pick(FILE_EXTENSIONS)
    const name = `文件-${index}-${entryIndex}.${extension}`
    entries.push({
      path: `批量样例/目录-${index % 5}/${name}`,
      name,
      kind: entryIndex === total - 1 && rng.bool(0.3) ? 'directory' : 'file',
      extension,
      sizeBytes: 256 + rng.int(1_000_000),
      modifiedAt: BASE_TIMESTAMP - index * 1000 - entryIndex * 100,
    })
  }
  return entries
}

/** 构建 bulk-random 主题的一次产出。 */
export function buildBulkRandom({ seed, count }) {
  const rng = createRandom(seed)
  const history = []
  const files = {}
  let imageBudget = 3

  for (let index = 0; index < count; index += 1) {
    const time = BASE_TIMESTAMP - index * 1000
    const roll = rng.next()
    if (roll < 0.7) {
      history.push({ type: 'text', content: buildTextContent(rng, index), time })
      continue
    }
    if (roll < 0.9 || imageBudget <= 0) {
      const entries = buildFileEntries(rng, index)
      history.push({
        type: 'files',
        content: entries.map((entry) => entry.path).join('\n'),
        time,
        files: entries,
      })
      continue
    }
    imageBudget -= 1
    const image = managedImageAsset(createSamplePng(`bulk-${seed}-${index}`, { width: 16, height: 12 }))
    files[image.relativePath] = image.bytes
    history.push({
      type: 'image',
      content: image.reference,
      time,
      path: image.fileName,
    })
  }

  const seedToken = seed.toString(16)
  const folders = []
  const items = []
  const recentFolders = []
  const sampleTexts = history.filter((item) => item.type === 'text').map((item) => item.content)

  for (let folderIndex = 0; folderIndex < 3; folderIndex += 1) {
    const topId = `bulk-${seedToken}-folder-${folderIndex}`
    const childId = `${topId}-archive`
    const createdAt = BASE_TIMESTAMP - (folderIndex + 1) * 60_000
    folders.push({ id: topId, parentId: 'root', name: `批量收藏夹 ${folderIndex + 1}`, createdAt, updatedAt: createdAt })
    folders.push({ id: childId, parentId: topId, name: `批量归档 ${folderIndex + 1}`, createdAt: createdAt + 1000, updatedAt: createdAt + 1000 })
    recentFolders.push(topId)
    for (let itemIndex = 0; itemIndex < 3; itemIndex += 1) {
      const text = sampleTexts[(folderIndex * 3 + itemIndex) % sampleTexts.length] || `批量条目内容 ${folderIndex}-${itemIndex}`
      items.push({
        id: `${topId}-item-${itemIndex}`,
        parentId: itemIndex === 0 ? topId : childId,
        title: `批量条目 ${folderIndex + 1}-${itemIndex + 1}`,
        content: { type: 'text', text },
        createdAt: createdAt + 2000 + itemIndex,
        updatedAt: createdAt + 2000 + itemIndex,
      })
    }
  }

  return {
    history,
    collections: { folders, items, recentFolders },
    files,
    settings: { maxHistory: Math.max(50, count) },
  }
}

export const bulkRandomTopic = {
  name: 'bulk-random',
  scope: 'data',
  description: '固定种子批量历史记录与收藏夹分配，用于滚动/检索性能与高压验证',
  build: buildBulkRandom,
}
