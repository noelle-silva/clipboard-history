import fc from 'fast-check'

// 高危语料：空值、超长串、Unicode/Emoji、路径特殊字符与原型污染键。
export const TOXIC_TOKENS: string[] = [
  '',
  ' ',
  '\t',
  '\n',
  '\r\n',
  '\0',
  '\uFEFF',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'hasOwnProperty',
  '..',
  '../',
  '..\\',
  './',
  '.',
  '/',
  '\\',
  'C:',
  'C:\\',
  '\\\\server\\share',
  'clipboard-image-abcdef12.png',
  'clipboard-image-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png',
  'img:abcdef12',
  'img:zzzzzzzz',
  'data:image/png;base64,AAAA',
  '😀',
  '👩‍👩‍👧‍👦',
  '中文',
  '𠮷',
  '\uD800',
  '\uDFFF',
  '<script>alert(1)</script>',
  '${__proto__}',
  '{}',
  '[]',
]

export const toxicString: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.string({ unit: 'grapheme', maxLength: 48 }) },
  { weight: 2, arbitrary: fc.array(fc.constantFrom(...TOXIC_TOKENS), { maxLength: 8 }).map((parts) => parts.join('')) },
  { weight: 1, arbitrary: fc.string({ minLength: 1024, maxLength: 4096 }) },
)

export const optionalToxicString: fc.Arbitrary<string | undefined> = fc.option(toxicString, { nil: undefined })

// 用 Object.fromEntries 构造，确保 `__proto__` 等键成为真正的自有属性，模拟 JSON.parse 的产物。
export function entriesToRecord(entries: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown> {
  return Object.fromEntries(entries)
}

export const arbitraryRecord: fc.Arbitrary<Record<string, unknown>> = fc
  .array(fc.tuple(toxicString, fc.jsonValue({ maxDepth: 3 })), { maxLength: 8 })
  .map((entries) => entriesToRecord(entries))

export function isPrototypeClean(): boolean {
  const probe = {} as Record<string, unknown>
  return probe.polluted === undefined && ({}).constructor === Object
}
