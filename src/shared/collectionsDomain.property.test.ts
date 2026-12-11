import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CollectionNode, CollectionsDoc } from './types'
import { arbitraryRecord, entriesToRecord, isPrototypeClean, toxicString } from '../testing/propertyArbitraries'
import { assertProperty } from '../testing/propertyHarness'
import {
  buildParentMap,
  buildPathIds,
  canMoveInto,
  createFolder,
  createItem,
  deleteNode,
  ensureCollections,
  findParentId,
  folderLabelById,
  getNode,
  itemText,
  normalizeItemContent,
  searchItems,
  updateFolderName,
  moveNode,
  traverseItemsUnder,
} from './collectionsDomain'

const NOW = 1_700_000_000_000

type CollectionOp =
  | { kind: 'createFolder'; slot: number; name: string }
  | { kind: 'createItem'; slot: number; title: string; text: string }
  | { kind: 'renameFolder'; slot: number; name: string }
  | { kind: 'move'; movingSlot: number; targetSlot: number; index: number }
  | { kind: 'delete'; slot: number }

const arbOp: fc.Arbitrary<CollectionOp> = fc.oneof(
  fc.record({ kind: fc.constant('createFolder' as const), slot: fc.nat({ max: 64 }), name: toxicString }),
  fc.record({
    kind: fc.constant('createItem' as const),
    slot: fc.nat({ max: 64 }),
    title: toxicString,
    text: toxicString.filter((value) => value.trim().length > 0),
  }),
  fc.record({ kind: fc.constant('renameFolder' as const), slot: fc.nat({ max: 64 }), name: toxicString }),
  fc.record({
    kind: fc.constant('move' as const),
    movingSlot: fc.nat({ max: 64 }),
    targetSlot: fc.nat({ max: 64 }),
    index: fc.nat({ max: 32 }),
  }),
  fc.record({ kind: fc.constant('delete' as const), slot: fc.nat({ max: 64 }) }),
)

function folderIds(doc: CollectionsDoc): string[] {
  return Object.values(doc.nodes)
    .filter((node): node is Extract<CollectionNode, { type: 'folder' }> => node.type === 'folder')
    .map((node) => node.id)
}

function movableIds(doc: CollectionsDoc): string[] {
  return Object.keys(doc.nodes).filter((id) => id !== doc.rootId)
}

function descendantsOf(doc: CollectionsDoc, rootId: string): string[] {
  const collected: string[] = []
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift() as string
    const node = getNode(doc, id)
    if (!node) continue
    collected.push(id)
    if (node.type === 'folder') queue.push(...node.children)
  }
  return collected
}

/**
 * 归一化后的收藏结构必须是以 rootId 为根的单根树：
 * 所有引用存在、兄弟唯一、每个节点恰有一个父节点且全部可达。
 */
function expectValidTree(doc: CollectionsDoc): void {
  expect(doc.version).toBe(2)
  const root = doc.nodes[doc.rootId]
  expect(root?.type).toBe('folder')

  const reachable = new Set<string>([doc.rootId])
  const parentCount = new Map<string, number>()
  const queue = [doc.rootId]
  while (queue.length) {
    const id = queue.shift() as string
    const node = doc.nodes[id]
    expect(node).toBeTruthy()
    if (!node || node.type !== 'folder') continue
    expect(new Set(node.children).size).toBe(node.children.length)
    for (const childId of node.children) {
      expect(doc.nodes[childId]).toBeTruthy()
      parentCount.set(childId, (parentCount.get(childId) ?? 0) + 1)
      expect(parentCount.get(childId)).toBe(1)
      if (!reachable.has(childId)) {
        reachable.add(childId)
        queue.push(childId)
      }
    }
  }
  expect(reachable.size).toBe(Object.keys(doc.nodes).length)
  expect(parentCount.has(doc.rootId)).toBe(false)

  const parentMap = buildParentMap(doc)
  for (const id of Object.keys(doc.nodes)) {
    if (id === doc.rootId) continue
    expect(parentMap.get(id)).toBeTruthy()
    expect(findParentId(doc, id)).toBe(parentMap.get(id))
  }
}

function applyOps(ops: CollectionOp[]): CollectionsDoc {
  const doc = ensureCollections(null, NOW)
  for (const op of ops) {
    const folders = folderIds(doc)
    const movable = movableIds(doc)
    if (op.kind === 'createFolder') {
      const parentId = folders[op.slot % folders.length]
      const created = createFolder(doc, parentId, op.name, NOW)
      expect(created).not.toBe('')
      const node = getNode(doc, created)
      expect(node?.type).toBe('folder')
      if (node?.type === 'folder') expect(node.name).toBe(op.name.trim() || '未命名收藏夹')
    } else if (op.kind === 'createItem') {
      const parentId = folders[op.slot % folders.length]
      const created = createItem(doc, parentId, op.title, { type: 'text', text: op.text }, NOW)
      expect(created).not.toBe('')
    } else if (op.kind === 'renameFolder') {
      const candidates = folders.filter((id) => id !== doc.rootId)
      if (!candidates.length) continue
      const folderId = candidates[op.slot % candidates.length]
      expect(updateFolderName(doc, folderId, op.name, NOW)).toBe(true)
      const node = getNode(doc, folderId)
      if (node?.type === 'folder') expect(node.name).toBe(op.name.trim() || '未命名收藏夹')
    } else if (op.kind === 'move') {
      if (!movable.length) continue
      const movingId = movable[op.movingSlot % movable.length]
      const targetId = folders[op.targetSlot % folders.length]
      const allowed = canMoveInto(doc, targetId, movingId)
      expect(moveNode(doc, movingId, targetId, op.index)).toBe(allowed)
    } else {
      if (!movable.length) continue
      const nodeId = movable[op.slot % movable.length]
      const doomed = descendantsOf(doc, nodeId)
      expect(deleteNode(doc, nodeId)).toBe(true)
      for (const id of doomed) expect(getNode(doc, id)).toBeNull()
    }
    expectValidTree(doc)
  }
  return doc
}

function manualMatches(doc: CollectionsDoc, baseId: string, query: string): Set<string> {
  const q = query.trim().toLowerCase()
  const matches = new Set<string>()
  if (!q) return matches
  const queue = [baseId]
  while (queue.length) {
    const id = queue.shift() as string
    const node = getNode(doc, id)
    if (!node) continue
    if (node.type === 'item') {
      if (itemText(node.content).toLowerCase().includes(q) || node.title.toLowerCase().includes(q)) matches.add(id)
      continue
    }
    queue.push(...node.children)
  }
  return matches
}

function manualPath(doc: CollectionsDoc, folderId: string): string {
  const names: string[] = []
  let cursor = folderId
  while (cursor) {
    const node = getNode(doc, cursor)
    if (!node || node.type !== 'folder') break
    names.push(node.name)
    if (cursor === doc.rootId) break
    const parent = buildParentMap(doc).get(cursor)
    if (!parent) break
    cursor = parent
  }
  return names.reverse().join(' / ')
}

describe('collectionsDomain 属性测试', () => {
  it('ensureCollections 对任意输入都归一出合法单根树且幂等', () => {
    const arbRaw = fc.oneof(fc.jsonValue({ maxDepth: 5 }), arbitraryRecord)
    assertProperty(
      fc.property(arbRaw, (raw) => {
        const doc = ensureCollections(raw, NOW)
        expectValidTree(doc)
        expect(ensureCollections(doc, NOW + 12_345)).toEqual(doc)
        expect(isPrototypeClean()).toBe(true)
      }),
    )
  })

  it('创建、重命名、移动、删除级联的任意操作序列始终保持树不变量', () => {
    assertProperty(
      fc.property(fc.array(arbOp, { maxLength: 40 }), (ops) => {
        applyOps(ops)
      }),
    )
  })

  it('buildPathIds 与 folderLabelById 对合法树给出自根到目标的唯一链', () => {
    assertProperty(
      fc.property(fc.array(arbOp, { minLength: 1, maxLength: 24 }), fc.nat({ max: 64 }), (ops, slot) => {
        const doc = applyOps(ops)
        const folders = folderIds(doc)
        const folderId = folders[slot % folders.length]
        const path = buildPathIds(doc, folderId)
        expect(path[0]).toBe(doc.rootId)
        expect(path[path.length - 1]).toBe(folderId)
        expect(new Set(path).size).toBe(path.length)
        for (let index = 1; index < path.length; index += 1) {
          const parent = getNode(doc, path[index - 1])
          expect(parent?.type).toBe('folder')
          if (parent?.type === 'folder') expect(parent.children).toContain(path[index])
        }
        expect(folderLabelById(doc, folderId)).toBe(manualPath(doc, folderId))
        expect(folderLabelById(doc, folderId).length).toBeGreaterThan(0)
      }),
    )
  })

  it('searchItems 的结果与手工遍历完全一致且路径归属正确', () => {
    assertProperty(
      fc.property(
        fc.array(arbOp, { minLength: 1, maxLength: 24 }),
        toxicString,
        fc.constantFrom('current' as const, 'global' as const),
        fc.nat({ max: 64 }),
        (ops, query, scope, slot) => {
          const doc = applyOps(ops)
          const folders = folderIds(doc)
          const currentFolderId = folders[slot % folders.length]
          const baseId = scope === 'global' ? doc.rootId : currentFolderId
          const expectedIds = manualMatches(doc, baseId, query)
          const results = searchItems(doc, query, scope, currentFolderId)
          expect(new Set(results.map((result) => result.item.id))).toEqual(expectedIds)
          expect(new Set(results.map((result) => result.item.id)).size).toBe(results.length)
          for (const result of results) {
            expect(result.folderId).toBeTruthy()
            expect(result.path).toBe(manualPath(doc, result.folderId))
            expect(result.folderId).toBe(findParentId(doc, result.item.id))
          }
          expect(traverseItemsUnder(doc, baseId).length).toBeGreaterThanOrEqual(results.length)
        },
      ),
    )
  })

  it('normalizeItemContent 对任意输入产出合法内容且归一化幂等', () => {
    assertProperty(
      fc.property(fc.jsonValue({ maxDepth: 4 }), (raw) => {
        const content = normalizeItemContent(raw)
        if (!content) return
        expect(normalizeItemContent(content)).toEqual(content)
        expect(itemText(content).length).toBeGreaterThan(0)
        if (content.type === 'text') {
          expect(content.text).toBe(content.text.trim())
        } else if (content.type === 'image') {
          expect(content.reference.length + content.path.length).toBeGreaterThan(0)
          expect(content.width).toBeGreaterThan(0)
          expect(content.height).toBeGreaterThan(0)
          expect(content.mime.startsWith('image/')).toBe(true)
        } else {
          expect(content.text).toBe(content.text.trim())
          expect(content.text.length).toBeGreaterThan(0)
          expect(content.image.reference.length + content.image.path.length).toBeGreaterThan(0)
          expect(content.image.width).toBeGreaterThan(0)
          expect(content.image.height).toBeGreaterThan(0)
        }
      }),
    )
  })

  it('含原型污染键的收藏节点不会改写全局原型', () => {
    const nodes = entriesToRecord([
      ['root', { id: 'root', type: 'folder', name: '收藏夹', children: ['__proto__', 'constructor', 'prototype'], createdAt: NOW, updatedAt: NOW }],
      ['__proto__', { id: '__proto__', type: 'folder', name: 'evil-folder', children: [], createdAt: NOW, updatedAt: NOW }],
      ['constructor', { id: 'constructor', type: 'item', title: 'evil-item', content: { type: 'text', text: '__proto__' }, createdAt: NOW, updatedAt: NOW }],
      ['prototype', { id: 'prototype', type: 'folder', name: 'prototype-folder', children: ['root', 'prototype'], createdAt: NOW, updatedAt: NOW }],
    ])
    const doc = ensureCollections({ version: 2, rootId: 'root', nodes }, NOW + 1)
    expectValidTree(doc)
    expect(isPrototypeClean()).toBe(true)
  })

  it('canMoveInto 拒绝自身与后代，并接受任意其它收藏夹', () => {
    assertProperty(
      fc.property(fc.array(arbOp, { minLength: 2, maxLength: 20 }), fc.nat({ max: 64 }), fc.nat({ max: 64 }), (ops, slotA, slotB) => {
        const doc = applyOps(ops)
        const movable = movableIds(doc)
        if (!movable.length) return
        const movingId = movable[slotA % movable.length]
        const folders = folderIds(doc)
        const targetId = folders[slotB % folders.length]
        const movingNode = getNode(doc, movingId)
        const targetNode = getNode(doc, targetId)
        const expected = !!movingNode && !!targetNode && targetNode.type === 'folder' && targetId !== movingId && !buildPathIds(doc, targetId).includes(movingId)
        expect(canMoveInto(doc, targetId, movingId)).toBe(expected)
      }),
    )
  })

  it('非法内容不会被收藏为条目', () => {
    const doc = ensureCollections(null, NOW)
    expect(createItem(doc, doc.rootId, '空文本', { type: 'text', text: '   ' }, NOW)).toBe('')
    expect(createItem(doc, doc.rootId, '空图片', { type: 'image', reference: '', path: '', mime: 'image/png', width: 0, height: 0 }, NOW)).toBe('')
    expect(Object.keys(doc.nodes)).toEqual([doc.rootId])
  })
})
