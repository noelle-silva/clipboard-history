import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { optionalToxicString, toxicString } from '../testing/propertyArbitraries'
import { assertProperty, propertyOptions } from '../testing/propertyHarness'
import { imageFileFromClipboardData, pickedImageToDraft } from './clipboardImageDraft'

type FakeFile = { type: string; name: string }

type FakeDataItem = { kind: string; getAsFile(): FakeFile | null }

function toDataTransfer(items: FakeDataItem[], files: FakeFile[]): DataTransfer {
  return { items, files } as unknown as DataTransfer
}

const arbFakeFile = fc.record({ type: fc.oneof(fc.constantFrom('image/png', 'image/jpeg', 'text/plain', 'application/pdf', ''), fc.string()), name: toxicString })

const arbDataItem = fc.record({
  kind: fc.constantFrom('file', 'string'),
  file: fc.option(arbFakeFile, { nil: null }),
})

describe('clipboardImageDraft 属性测试', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('imageFileFromClipboardData 优先取 items 中首个图片文件，否则回退 files', () => {
    assertProperty(
      fc.property(fc.array(arbDataItem, { maxLength: 6 }), fc.array(arbFakeFile, { maxLength: 6 }), (items, files) => {
        const fakeItems = items.map((item) => ({ kind: item.kind, getAsFile: () => item.file }))
        const picked = imageFileFromClipboardData(toDataTransfer(fakeItems, files))
        const fromItems = fakeItems.find((item) => item.kind === 'file' && item.getAsFile() !== null && item.getAsFile()?.type.startsWith('image/'))
        const fromFiles = files.find((file) => file.type.startsWith('image/'))
        expect(picked).toBe((fromItems?.getAsFile() ?? fromFiles ?? null) as unknown as File | null)
        if (picked) expect(picked.type.startsWith('image/')).toBe(true)
      }),
    )
    expect(imageFileFromClipboardData(null)).toBeNull()
    expect(imageFileFromClipboardData(undefined)).toBeNull()
    expect(imageFileFromClipboardData(toDataTransfer([], []))).toBeNull()
  })

  it('pickedImageToDraft 保留 dataUrl 并安全填充 mime/sourceName 与图片尺寸', async () => {
    class FakeImage {
      naturalWidth = 7
      naturalHeight = 3
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('Image', FakeImage)

    await fc.assert(
      fc.asyncProperty(toxicString, fc.string(), optionalToxicString, async (dataUrl, mime, sourceName) => {
        const draft = await pickedImageToDraft({ dataUrl, mime, sourceName })
        expect(draft.dataUrl).toBe(dataUrl)
        expect(draft.mime).toBe(mime || 'image/png')
        expect(draft.sourceName).toBe(sourceName || '图片')
        expect(draft.width).toBe(7)
        expect(draft.height).toBe(3)
      }),
      propertyOptions(),
    )
  })

  it('pickedImageToDraft 在图片解码失败时快速拒绝', async () => {
    class FailingImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('Image', FailingImage)
    await expect(pickedImageToDraft({ dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png' })).rejects.toThrow('图片尺寸读取失败')
  })
})
