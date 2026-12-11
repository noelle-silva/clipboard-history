import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ClipboardFileEntry, ClipboardHistoryItem } from '../shared/types'
import { entriesToRecord, isPrototypeClean, optionalToxicString, toxicString } from '../testing/propertyArbitraries'
import { assertProperty } from '../testing/propertyHarness'
import {
  historyUniqKey,
  isDeleted,
  isSameHistory,
  mergeHistoryItems,
  normalizeDeletedMap,
  normalizeHistoryItem,
  normalizeHistoryItems,
  normalizeSettings,
  nowId,
} from './historyDomain'

const NOW = 1_700_000_000_000
const DAY_MS = 24 * 60 * 60 * 1000

const arbHistoryType = fc.constantFrom('text' as const, 'image' as const, 'files' as const)
const nonEmptyContent = toxicString.filter((value) => value.trim().length > 0)
const arbTime = fc.integer({ min: 1, max: 2_000_000_000_000 })

const arbFileEntry: fc.Arbitrary<ClipboardFileEntry> = fc
  .tuple(
    toxicString.filter((value) => value.trim().length > 0),
    toxicString,
    fc.constantFrom('file' as const, 'directory' as const, 'unknown' as const),
    optionalToxicString,
    fc.option(fc.nat(), { nil: undefined }),
    fc.option(fc.nat(), { nil: undefined }),
  )
  .map(([path, name, kind, extension, sizeBytes, modifiedAt]) => {
    const entry: ClipboardFileEntry = { path, name, kind }
    if (extension !== undefined) entry.extension = extension
    if (sizeBytes !== undefined) entry.sizeBytes = sizeBytes
    if (modifiedAt !== undefined) entry.modifiedAt = modifiedAt
    return entry
  })

const arbHistoryItem: fc.Arbitrary<ClipboardHistoryItem> = fc.oneof(
  fc.tuple(nonEmptyContent, arbTime).map(([content, time]) => ({ type: 'text' as const, content, time })),
  fc
    .tuple(nonEmptyContent, arbTime, optionalToxicString)
    .map(([content, time, path]) => (path === undefined ? { type: 'image' as const, content, time } : { type: 'image' as const, content, time, path })),
  fc
    .tuple(nonEmptyContent, arbTime, fc.array(arbFileEntry, { minLength: 1, maxLength: 4 }))
    .map(([content, time, files]) => ({ type: 'files' as const, content, time, files })),
)

function manualNormalizeItems(raws: unknown[], limit: number, nowMs: number): ClipboardHistoryItem[] {
  if (limit <= 0) return []
  const result: ClipboardHistoryItem[] = []
  const seen = new Set<string>()
  for (const raw of raws) {
    const item = normalizeHistoryItem(raw, nowMs)
    if (!item) continue
    const key = historyUniqKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
    if (result.length >= limit) break
  }
  return result
}

describe('historyDomain 属性测试', () => {
  it('nowId 始终生成可按时间分量回读的固定宽度标识', () => {
    const arbDate = fc.date({
      min: new Date('2000-01-01T00:00:00.000Z'),
      max: new Date('2099-12-01T00:00:00.000Z'),
      noInvalidDate: true,
    })
    assertProperty(
      fc.property(arbDate, (date) => {
        const id = nowId(date)
        expect(id).toMatch(/^\d{4}\d{2}\d{2}-\d{2}\d{2}\d{2}$/)
        expect(id.slice(0, 4)).toBe(String(date.getFullYear()).padStart(4, '0'))
        expect(id.slice(4, 6)).toBe(String(date.getMonth() + 1).padStart(2, '0'))
        expect(id.slice(6, 8)).toBe(String(date.getDate()).padStart(2, '0'))
        expect(id.slice(9, 11)).toBe(String(date.getHours()).padStart(2, '0'))
        expect(id.slice(11, 13)).toBe(String(date.getMinutes()).padStart(2, '0'))
        expect(id.slice(13, 15)).toBe(String(date.getSeconds()).padStart(2, '0'))
      }),
    )
  })

  it('historyUniqKey 仅由类型与正文共同决定', () => {
    assertProperty(
      fc.property(arbHistoryType, toxicString, toxicString, (type, left, right) => {
        expect(historyUniqKey({ type, content: left })).toBe(`${type}\n${left}`)
        expect(historyUniqKey({ type, content: left }) === historyUniqKey({ type, content: right })).toBe(left === right)
      }),
    )
  })

  it('normalizeHistoryItem 对任意 JSON 输入都产出合法且可再次归一化不变的条目', () => {
    assertProperty(
      fc.property(fc.jsonValue({ maxDepth: 5 }), arbTime, (raw, nowMs) => {
        const item = normalizeHistoryItem(raw, nowMs)
        if (!item) return
        expect(item.content.length).toBeGreaterThan(0)
        expect(item.content).toBe(item.content.trim())
        expect(Number.isInteger(item.time)).toBe(true)
        expect(item.time).toBeGreaterThan(0)
        if (item.type === 'files') expect(item.files?.length ?? 0).toBeGreaterThan(0)
        if (item.type !== 'image') expect(item.path).toBeUndefined()
        expect(normalizeHistoryItem(item, nowMs + 987_654)).toEqual(item)
      }),
    )
  })

  it('normalizeHistoryItems 保持输入顺序、键唯一且绝不越过上限（含 0 上限）', () => {
    assertProperty(
      fc.property(fc.array(fc.jsonValue({ maxDepth: 4 }), { maxLength: 40 }), fc.nat({ max: 50 }), arbTime, (raws, limit, nowMs) => {
        const items = normalizeHistoryItems(raws, limit, nowMs)
        expect(items).toEqual(manualNormalizeItems(raws, limit, nowMs))
        expect(items.length).toBeLessThanOrEqual(limit)
        expect(new Set(items.map(historyUniqKey)).size).toBe(items.length)
      }),
    )
  })

  it('mergeHistoryItems 按键取最新、按时降序截断且不重复', () => {
    assertProperty(
      fc.property(
        fc.array(fc.jsonValue({ maxDepth: 4 }), { maxLength: 30 }),
        fc.array(fc.jsonValue({ maxDepth: 4 }), { maxLength: 30 }),
        fc.nat({ max: 40 }),
        arbTime,
        (primary, secondary, limit, nowMs) => {
          const merged = mergeHistoryItems(primary, secondary, limit, nowMs)
          expect(merged.length).toBeLessThanOrEqual(limit)
          expect(new Set(merged.map(historyUniqKey)).size).toBe(merged.length)
          for (let index = 1; index < merged.length; index += 1) {
            expect(merged[index - 1].time).toBeGreaterThanOrEqual(merged[index].time)
          }

          const latestByKey = new Map<string, number>()
          for (const raw of [...primary, ...secondary]) {
            const item = normalizeHistoryItem(raw, nowMs)
            if (!item) continue
            const key = historyUniqKey(item)
            latestByKey.set(key, Math.max(latestByKey.get(key) ?? 0, item.time))
          }
          for (const item of merged) {
            expect(item.time).toBe(latestByKey.get(historyUniqKey(item)))
          }
        },
      ),
    )
  })

  it('normalizeDeletedMap 保证保留项为近 30 天内正整数、最多 800 条且幂等', () => {
    assertProperty(
      fc.property(fc.dictionary(toxicString, fc.jsonValue({ maxDepth: 3 }), { maxKeys: 12 }), arbTime, (raw, nowMs) => {
        const normalized = normalizeDeletedMap(raw, nowMs)
        const cutoff = nowMs - 30 * DAY_MS
        const entries = Object.entries(normalized)
        expect(entries.length).toBeLessThanOrEqual(800)
        for (const [, value] of entries) {
          expect(Number.isInteger(value)).toBe(true)
          expect(value).toBeGreaterThan(0)
          expect(value).toBeGreaterThanOrEqual(cutoff)
        }
        expect(normalizeDeletedMap(normalized, nowMs)).toEqual(normalized)
        expect(isPrototypeClean()).toBe(true)
      }),
    )
  })

  it('isDeleted 严格按时间戳与 30 天窗口判定', () => {
    assertProperty(
      fc.property(arbHistoryItem, fc.nat({ max: 2_000_000_000_000 }), arbTime, (item, deletedAt, nowMs) => {
        const key = historyUniqKey(item)
        const deleted = { [key]: deletedAt }
        const cutoff = nowMs - 30 * DAY_MS
        const retained = deletedAt > 0 && deletedAt >= cutoff
        const expected = retained && item.time <= deletedAt
        expect(isDeleted(item, deleted, nowMs)).toBe(expected)
      }),
    )
    expect(isDeleted({ type: 'text', content: 'x', time: 0 }, { 'text\nx': NOW }, NOW + 1)).toBe(true)
    expect(isDeleted({ type: 'text', content: 'x', time: NOW }, {}, NOW)).toBe(false)
  })

  it('isSameHistory 对同值克隆自反、对差异与长度变化敏感', () => {
    assertProperty(
      fc.property(fc.array(arbHistoryItem, { maxLength: 20 }), (items) => {
        expect(isSameHistory(items, items)).toBe(true)
        const clone = JSON.parse(JSON.stringify(items)) as ClipboardHistoryItem[]
        expect(isSameHistory(items, clone)).toBe(true)
        expect(isSameHistory(items, items.slice(0, Math.max(0, items.length - 1)))).toBe(items.length === 0)
        if (items.length > 0) {
          const mutated = [{ ...items[0], content: `${items[0].content}x` }, ...items.slice(1)]
          expect(isSameHistory(items, mutated)).toBe(false)
        }
      }),
    )
  })

  it('normalizeSettings 始终落在合法范围且幂等', () => {
    assertProperty(
      fc.property(fc.jsonValue({ maxDepth: 4 }), (raw) => {
        const settings = normalizeSettings(raw)
        expect(settings.pollInterval).toBeGreaterThanOrEqual(200)
        expect(settings.pollInterval).toBeLessThanOrEqual(15_000)
        expect(settings.maxHistory).toBeGreaterThanOrEqual(10)
        expect(settings.maxHistory).toBeLessThanOrEqual(1000)
        expect(settings.collapseLines).toBeGreaterThanOrEqual(1)
        expect(settings.collapseLines).toBeLessThanOrEqual(50)
        expect(typeof settings.autoMonitor).toBe('boolean')
        expect(typeof settings.theme).toBe('string')
        expect(normalizeSettings(settings)).toEqual(settings)
        expect(isPrototypeClean()).toBe(true)
      }),
    )
  })

  it('原型污染键不会改写全局原型', () => {
    const payload = entriesToRecord([
      ['__proto__', { polluted: 'yes' }],
      ['constructor', { prototype: { polluted: 'yes' } }],
      ['prototype', { polluted: 'yes' }],
    ])
    normalizeDeletedMap(payload, NOW)
    normalizeSettings(payload)
    normalizeHistoryItem(payload, NOW)
    normalizeHistoryItems([payload], 10, NOW)
    expect(isPrototypeClean()).toBe(true)
  })
})
