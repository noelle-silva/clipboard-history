import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { generate, listCapabilities, resolvePlan } from '../lib/generator.mjs'
import { digestTree } from '../lib/fs-utils.mjs'
import { isPngBuffer } from '../lib/png.mjs'
import { RICH_RENDER } from '../lib/fixtures.mjs'

function makeTempDir(t, prefix = 'eucli-testdata-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function assertCollectionsInvariants(doc) {
  assert.equal(doc.version, 2)
  assert.ok(doc.nodes[doc.rootId], '根节点必须存在')
  assert.equal(doc.nodes[doc.rootId].type, 'folder')
  const reachable = new Set([doc.rootId])
  const parentCount = new Map()
  const queue = [doc.rootId]
  while (queue.length) {
    const folderId = queue.shift()
    const folder = doc.nodes[folderId]
    assert.equal(folder.type, 'folder')
    const siblings = new Set()
    for (const childId of folder.children) {
      assert.ok(siblings.add(childId), `兄弟节点重复：${childId}`)
      assert.ok(doc.nodes[childId], `悬空子引用：${childId}`)
      parentCount.set(childId, (parentCount.get(childId) || 0) + 1)
      assert.equal(parentCount.get(childId), 1, `节点存在多个父引用：${childId}`)
      if (reachable.add(childId) && doc.nodes[childId].type === 'folder') queue.push(childId)
    }
  }
  assert.equal(reachable.size, Object.keys(doc.nodes).length, '存在不可达节点')
  for (const [id, node] of Object.entries(doc.nodes)) {
    assert.equal(node.id, id, `节点 id 字段必须与键一致：${id}`)
  }
}

test('能力清单包含全部预设、主题与默认参数', () => {
  const capabilities = listCapabilities()
  assert.equal(capabilities.generator, 'eucli-testdata')
  assert.deepEqual(capabilities.presets.map((preset) => preset.name), ['minimal', 'showcase', 'stress', 'faults'])
  assert.deepEqual(capabilities.topics.map((topic) => topic.name), ['rich-render', 'bulk-random', 'future-version', 'corrupt-state'])
  assert.deepEqual(capabilities.defaults, { preset: 'showcase', seed: 20261211, count: 200 })
})

test('minimal：必备基底符合 backend-rs 契约', (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'minimal')
  const result = generate({ outDir, plan: resolvePlan({ preset: 'minimal' }) })
  assert.equal(result.history, 0)
  assert.equal(result.collectionNodes, 1)

  const meta = readJson(path.join(outDir, '_meta.json'))
  assert.deepEqual(meta.schemaVersion, 1)
  assert.deepEqual(meta.dataVersion, 2)
  assert.ok(meta.updatedAt > 0)

  const settings = readJson(path.join(outDir, 'settings.json'))
  assert.deepEqual(settings, {
    autoMonitor: true,
    pollInterval: 1000,
    maxHistory: 50,
    collapseLines: 6,
    theme: 'calm-blue',
  })
  assert.deepEqual(readJson(path.join(outDir, 'history.json')), [])
  assert.deepEqual(readJson(path.join(outDir, 'deletedHistory.json')), {})
  assert.deepEqual(readJson(path.join(outDir, 'recentFolders.json')), [])
  const collections = readJson(path.join(outDir, 'collections.json'))
  assertCollectionsInvariants(collections)
  assert.deepEqual(collections.nodes.root.children, [])
  assert.equal(collections.nodes.root.name, '收藏夹')

  const marker = readJson(path.join(outDir, '.eucli-testdata.json'))
  assert.equal(marker.generator, 'eucli-testdata')
  assert.equal(marker.formatVersion, 1)
  assert.equal(marker.batches, 1)
  assert.equal(marker.preset, 'minimal')
})

test('showcase：固化样本覆盖文本、文件、图片与多级收藏夹', (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'showcase')
  generate({ outDir, plan: resolvePlan({ preset: 'showcase' }) })

  const history = readJson(path.join(outDir, 'history.json'))
  assert.equal(history.length, 8)
  assert.ok(history.some((item) => item.type === 'text' && item.content.includes(RICH_RENDER.searchExpectText)))
  assert.ok(history.some((item) => item.type === 'text' && item.content.includes('👩‍👩‍👧‍👦')))
  assert.ok(history.some((item) => item.type === 'text' && item.content.includes('https://example.com/path?')))
  const filesItem = history.find((item) => item.type === 'files')
  assert.ok(filesItem)
  assert.equal(filesItem.files.length, RICH_RENDER.filesEntryCount)
  assert.ok(filesItem.content.includes(RICH_RENDER.filesEntryPath))

  const imageItem = history.find((item) => item.type === 'image')
  assert.ok(imageItem)
  const imagePath = path.join(outDir, 'output-images', imageItem.path)
  assert.ok(fs.existsSync(imagePath), '图片文件必须存在')
  const pngBytes = fs.readFileSync(imagePath)
  assert.ok(isPngBuffer(pngBytes), '图片必须是合法 PNG')
  assert.match(imageItem.path, /^clipboard-image-[0-9a-f]{64}\.png$/)
  assert.equal(imageItem.content, `img:${imageItem.path.slice('clipboard-image-'.length, -'.png'.length)}`)

  const collections = readJson(path.join(outDir, 'collections.json'))
  assertCollectionsInvariants(collections)
  const workId = collections.nodes.root.children.find((id) => collections.nodes[id].name === RICH_RENDER.rootFolderName)
  assert.ok(workId)
  const docsId = collections.nodes[workId].children.find((id) => collections.nodes[id].name === RICH_RENDER.nestedFolderName)
  assert.ok(docsId)
  const nestedItem = collections.nodes[docsId].children.map((id) => collections.nodes[id]).find((node) => node.title === RICH_RENDER.nestedItemTitle)
  assert.ok(nestedItem)
  assert.equal(nestedItem.content.type, 'text')
  const recent = readJson(path.join(outDir, 'recentFolders.json'))
  assert.ok(recent.includes(workId))
})

test('stress：同种子字节级确定，不同种子与计数产出不同', (t) => {
  const root = makeTempDir(t)
  const first = path.join(root, 'stress-1')
  const second = path.join(root, 'stress-2')
  const other = path.join(root, 'stress-3')
  const plan = resolvePlan({ preset: 'stress', seed: 42, count: 6 })
  generate({ outDir: first, plan })
  generate({ outDir: second, plan })
  assert.equal(digestTree(first).digest, digestTree(second).digest)
  generate({ outDir: other, plan: resolvePlan({ preset: 'stress', seed: 43, count: 6 }) })
  assert.notEqual(digestTree(first).digest, digestTree(other).digest)

  const history = readJson(path.join(first, 'history.json'))
  assert.equal(history.length, 6)
  const settings = readJson(path.join(first, 'settings.json'))
  assert.equal(settings.maxHistory, 50, '小计数时 maxHistory 保持基底下限')
  assertCollectionsInvariants(readJson(path.join(first, 'collections.json')))
})

test('append：保留既有数据、唯一 ID 与批次递增', (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'append')
  const plan = resolvePlan({ preset: 'showcase' })
  generate({ outDir, plan })
  const beforeCollections = readJson(path.join(outDir, 'collections.json'))
  const beforeHistory = readJson(path.join(outDir, 'history.json'))
  const beforeIds = new Set(Object.keys(beforeCollections.nodes))
  const beforeKeys = new Set(beforeHistory.map((item) => `${item.type}\n${item.content}`))

  generate({ outDir, plan, append: true })
  const afterCollections = readJson(path.join(outDir, 'collections.json'))
  const afterHistory = readJson(path.join(outDir, 'history.json'))
  const afterIds = Object.keys(afterCollections.nodes)
  const afterKeys = new Set(afterHistory.map((item) => `${item.type}\n${item.content}`))

  for (const id of beforeIds) assert.ok(afterIds.includes(id), `追加后丢失节点 ${id}`)
  for (const key of beforeKeys) assert.ok(afterKeys.has(key), `追加后丢失历史 ${key}`)
  assert.equal(new Set(afterIds).size, afterIds.length, '追加后节点 ID 必须唯一')
  assert.ok(afterIds.length > beforeIds.size)
  assert.ok(afterKeys.size > beforeKeys.size)
  assert.equal(readJson(path.join(outDir, '.eucli-testdata.json')).batches, 2)
  assert.equal(fs.readdirSync(path.join(outDir, 'output-images')).length, 1, '重复图片不应产生新文件')
  assertCollectionsInvariants(afterCollections)
})

test('reset 与陌生目录防护', (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'reset')
  generate({ outDir, plan: resolvePlan({ preset: 'showcase' }) })
  const stray = path.join(outDir, 'stray.txt')
  fs.writeFileSync(stray, 'stray\n')
  generate({ outDir, plan: resolvePlan({ preset: 'minimal' }), reset: true })
  assert.equal(fs.existsSync(stray), false)
  assert.equal(readJson(path.join(outDir, 'history.json')).length, 0)

  const foreign = path.join(root, 'foreign')
  fs.mkdirSync(foreign)
  const keep = path.join(foreign, 'keep.txt')
  fs.writeFileSync(keep, 'keep\n')
  assert.throws(() => generate({ outDir: foreign, plan: resolvePlan({ preset: 'minimal' }), reset: true }), /标记/)
  assert.throws(() => generate({ outDir: foreign, plan: resolvePlan({ preset: 'minimal' }), append: true }), /标记/)
  assert.equal(fs.readFileSync(keep, 'utf8'), 'keep\n')
  assert.throws(() => generate({ outDir: foreign, plan: resolvePlan({ preset: 'minimal' }) }), /非空/)
})

test('faults：故障样本按主题落入子目录且不含基底', (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'faults')
  generate({ outDir, plan: resolvePlan({ preset: 'faults' }) })
  assert.equal(fs.existsSync(path.join(outDir, '_meta.json')), false)
  assert.equal(fs.existsSync(path.join(outDir, 'future-version', 'schema-newer', '_meta.json')), true)
  assert.equal(fs.existsSync(path.join(outDir, 'corrupt-state', 'bad-migrations', '_migrations.json')), true)

  const schemaMeta = readJson(path.join(outDir, 'future-version', 'schema-newer', '_meta.json'))
  assert.equal(schemaMeta.schemaVersion, 2)
  assert.throws(() => JSON.parse(fs.readFileSync(path.join(outDir, 'corrupt-state', 'truncated-history', 'history.json'), 'utf8')))
  assert.throws(() => JSON.parse(fs.readFileSync(path.join(outDir, 'corrupt-state', 'bad-meta', '_meta.json'), 'utf8')))
})

test('计划解析：未知预设/主题与计数约束快速失败', () => {
  assert.throws(() => resolvePlan({ preset: 'unknown' }), /未知预设/)
  assert.throws(() => resolvePlan({ preset: 'faults', topics: ['missing-topic'] }), /未知主题/)
  assert.throws(() => resolvePlan({ seed: -1 }), /种子/)
  assert.throws(() => resolvePlan({ count: 0 }), /计数/)
  assert.throws(() => resolvePlan({ count: 1001 }), /计数/)
  assert.equal(resolvePlan({ preset: 'faults' }).includeBase, false)
  assert.equal(resolvePlan({ topics: ['bulk-random'] }).includeBase, true)
  assert.equal(resolvePlan({ topics: ['corrupt-state'] }).includeBase, false)
})
