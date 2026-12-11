import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toxicString } from '../testing/propertyArbitraries'
import { assertProperty } from '../testing/propertyHarness'
import type { ClipboardHistorySettings } from '../shared/types'
import {
  formatError,
  formatTime,
  historyKey,
  isDeleteArmed,
  nowMs,
  shouldShowFoldButton,
} from './clipboardUiUtils'

const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z')

function settingsWithCollapseLines(collapseLines: number): ClipboardHistorySettings {
  return { autoMonitor: true, pollInterval: 1000, maxHistory: 50, collapseLines, theme: 'calm-blue' }
}

describe('clipboardUiUtils 属性测试', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('formatTime 对合法时间输出固定格式，对非法时间安全降级', () => {
    const arbValidTimestamp = fc.integer({ min: 0, max: 4_102_444_800_000 })
    assertProperty(
      fc.property(arbValidTimestamp, (timestamp) => {
        const formatted = formatTime(timestamp)
        expect(formatted).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
        const date = new Date(timestamp)
        expect(formatted.slice(0, 4)).toBe(String(date.getFullYear()).padStart(4, '0'))
        expect(formatted.slice(5, 7)).toBe(String(date.getMonth() + 1).padStart(2, '0'))
        expect(formatted.slice(8, 10)).toBe(String(date.getDate()).padStart(2, '0'))
      }),
    )
    assertProperty(
      fc.property(fc.oneof(fc.constant(Number.NaN), fc.constant(Number.POSITIVE_INFINITY), fc.constant(Number.NEGATIVE_INFINITY)), (invalid) => {
        expect(formatTime(invalid)).toBe('')
      }),
    )
  })

  it('shouldShowFoldButton 严格等价于行数或长度阈值公式', () => {
    assertProperty(
      fc.property(
        toxicString,
        fc.oneof(fc.integer({ min: -10, max: 60 }), fc.constant(Number.NaN), fc.constant(Number.POSITIVE_INFINITY)),
        (content, collapseLines) => {
          const expectedCollapse = Math.max(1, Number(collapseLines) || 6)
          const lines = content.split(/\r?\n/).length
          const expected = lines > expectedCollapse || content.length > expectedCollapse * 90
          expect(shouldShowFoldButton(content, settingsWithCollapseLines(collapseLines))).toBe(expected)
        },
      ),
    )
    expect(shouldShowFoldButton(null, settingsWithCollapseLines(1))).toBe(false)
    expect(shouldShowFoldButton(undefined, settingsWithCollapseLines(1))).toBe(false)
  })

  it('historyKey 对同类型同正文稳定，并携带 8 位十六进制指纹', () => {
    const arbType = fc.constantFrom('text' as const, 'image' as const, 'files' as const)
    assertProperty(
      fc.property(arbType, toxicString, toxicString, (type, left, right) => {
        const key = historyKey({ type, content: left })
        expect(key).toMatch(/^hist:(text|image|files):[0-9a-f]{8}$/)
        expect(key.startsWith(`hist:${type}:`)).toBe(true)
        expect(historyKey({ type, content: left })).toBe(key)
        if (left === right) expect(historyKey({ type, content: right })).toBe(key)
      }),
    )
  })

  it('isDeleteArmed 仅在匹配 id 且 2500ms 窗口内生效', () => {
    assertProperty(
      fc.property(fc.string(), fc.string(), fc.integer({ min: 0, max: 6000 }), (armedId, probeId, elapsed) => {
        const armedAt = Date.now() - elapsed
        const expected = armedId === probeId && elapsed < 2500
        expect(isDeleteArmed(armedId, armedAt, probeId)).toBe(expected)
      }),
    )
    expect(isDeleteArmed('a', 0, 'a')).toBe(false)
    expect(isDeleteArmed('a', nowMs() - 2500, 'a')).toBe(false)
    expect(isDeleteArmed('a', nowMs() + 1000, 'a')).toBe(true)
  })

  it('formatError 对任意输入返回安全字符串且保留可用消息', () => {
    assertProperty(
      fc.property(fc.jsonValue({ maxDepth: 3 }), toxicString, (value, fallback) => {
        expect(typeof formatError(value, fallback)).toBe('string')
      }),
    )
    expect(formatError({ message: 'boom' }, 'fallback')).toBe('boom')
    expect(formatError(new Error('boom'), 'fallback')).toBe('boom')
    expect(formatError(null, 'fallback')).toBe('fallback')
    expect(formatError(undefined, 'fallback')).toBe('fallback')
    expect(formatError('direct', 'fallback')).toBe('direct')
  })
})
