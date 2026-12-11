import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { optionalToxicString, toxicString } from '../testing/propertyArbitraries'
import { assertProperty } from '../testing/propertyHarness'
import { basenameFromPath, isDataUrl, isManagedClipboardImagePath, pickImagePath } from './imagePaths'

const MANAGED_NAME_PATTERN = /^clipboard-image-[a-f0-9]{8}\.png$/i

const arbImageReference = fc
  .option(fc.tuple(optionalToxicString, optionalToxicString), { nil: null })
  .map((pair) => {
    if (pair === null) return null
    const [content, path] = pair
    const item: { content?: string; path?: string } = {}
    if (content !== undefined) item.content = content
    if (path !== undefined) item.path = path
    return item
  })

describe('imagePaths 属性测试', () => {
  it('basenameFromPath 总是剥离分隔符且归一化幂等', () => {
    assertProperty(
      fc.property(toxicString, fc.constantFrom('', '/', '\\', '//', '\\\\'), (path, suffix) => {
        const base = basenameFromPath(path + suffix)
        expect(base.includes('/')).toBe(false)
        expect(base.includes('\\')).toBe(false)
        expect(base).toBe(basenameFromPath(base))
        expect(basenameFromPath(`ignored/${base}`)).toBe(base || 'ignored')
        expect(basenameFromPath(`ignored\\${base}`)).toBe(base || 'ignored')
      }),
    )
  })

  it('isManagedClipboardImagePath 仅匹配 8 位十六进制托管图片名', () => {
    assertProperty(
      fc.property(
        fc.stringMatching(/^[0-9a-f]{8}$/),
        fc.constantFrom('', 'dir/', 'dir\\', '../', '../../deep/', '\\\\server\\share\\'),
        (hex, prefix) => {
          expect(isManagedClipboardImagePath(`${prefix}clipboard-image-${hex}.png`)).toBe(true)
          expect(isManagedClipboardImagePath(`${prefix}clipboard-image-${hex.toUpperCase()}.PNG`)).toBe(true)
          expect(isManagedClipboardImagePath(`${prefix}clipboard-image-${hex.slice(0, 7)}.png`)).toBe(false)
          expect(isManagedClipboardImagePath(`${prefix}clipboard-image-${hex}.jpg`)).toBe(false)
          expect(isManagedClipboardImagePath(`${prefix}clipboard-image-${hex}0.png`)).toBe(false)
        },
      ),
    )
    assertProperty(
      fc.property(toxicString, (path) => {
        expect(isManagedClipboardImagePath(path)).toBe(MANAGED_NAME_PATTERN.test(basenameFromPath(path)))
      }),
    )
  })

  it('pickImagePath 优先非空 path、拒绝 data URL 且结果总是 Trim 过的纯文本路径', () => {
    assertProperty(
      fc.property(arbImageReference, (item) => {
        const picked = pickImagePath(item)
        expect(picked).toBe(picked.trim())
        expect(isDataUrl(picked)).toBe(false)
        const path = String(item?.path ?? '').trim()
        const content = String(item?.content ?? '').trim()
        if (path && !isDataUrl(path)) expect(picked).toBe(path)
        else if (content && !isDataUrl(content)) expect(picked).toBe(content)
        else expect(picked).toBe('')
      }),
    )
    expect(pickImagePath(null)).toBe('')
    expect(pickImagePath(undefined)).toBe('')
    expect(pickImagePath({ content: 'data:image/png;base64,AAAA' })).toBe('')
  })

  it('isDataUrl 只认可 data: 前缀', () => {
    assertProperty(
      fc.property(toxicString, (value) => {
        expect(isDataUrl(value)).toBe(value.startsWith('data:'))
        expect(isDataUrl(`data:${value}`)).toBe(true)
        expect(isDataUrl(` ${value}`)).toBe(` ${value}`.startsWith('data:'))
      }),
    )
  })
})
