// rich-render：高质量固化渲染与排障样本，覆盖长代码、Markdown、JSON、中文与 Emoji、
// 特殊字符与 URL、多级收藏夹、图片条目与文件类条目。
// 纯 Node ESM，零第三方依赖。
import { BASE_TIMESTAMP } from '../lib/constants.mjs'
import { RICH_RENDER } from '../lib/fixtures.mjs'
import { createSamplePng, managedImageAsset } from '../lib/png.mjs'

const MINUTE = 60_000

const MARKDOWN_SAMPLE = [
  '# 渲染样例',
  '',
  '- 列表项一：**加粗**、*斜体*、`行内代码`',
  '- 列表项二：中文、Emoji 😀、需要折叠的长行',
  '- 链接：[示例站点](https://example.com/showcase?q=%E6%B8%B2%E6%9F%93)',
  '',
  '> 引用块：用于核对多行长文本的折叠、展开与检索。',
].join('\n')

const JSON_SAMPLE = [
  '{',
  '  "name": "剪贴板历史",',
  '  "features": ["历史检索", "收藏夹", "图片预览"],',
  '  "nested": { "emoji": "📋", "enabled": true, "ratio": 0.75 }',
  '}',
].join('\n')

const LONG_CODE_SAMPLE = [
  'export function summarizeHistory(items) {',
  '  const groups = new Map()',
  '  for (const item of items) {',
  '    const key = `${item.type}:${item.content.length}`',
  '    const bucket = groups.get(key) ?? []',
  '    bucket.push(item)',
  '    groups.set(key, bucket)',
  '  }',
  '  return [...groups.entries()]',
  '    .sort((left, right) => right[1].length - left[1].length)',
  '    .map(([key, bucket]) => ({ key, count: bucket.length }))',
  '}',
  '',
  '// 折叠与行高核对：以下为多行注释',
  '// 第一行：中文长文本用于观察自动换行与行高。',
  '// 第二行：Emoji 🚀✨ 与特殊字符 <>&"\' 混排。',
  '// 第三行：https://example.com/path?q=%E6%B8%B2%E6%9F%93',
].join('\n')

const SPECIAL_CHAR_SAMPLE = '特殊字符：<>&"\'\\/%_+={}[]()#@!~；URL：https://example.com/path?name=%E4%B8%AD%E6%96%87&tag=a+b#section'

const EMOJI_SAMPLE = '多语言：你好，世界！Привет, мир! Bonjour le monde! 👩‍👩‍👧‍👦🏳️‍🌈 𠮷'

const FILES_ENTRIES = [
  {
    path: 'showcase/docs/设计说明.md',
    name: '设计说明.md',
    kind: 'file',
    extension: 'md',
    sizeBytes: 20_480,
    modifiedAt: BASE_TIMESTAMP - 5 * MINUTE,
  },
  {
    path: 'showcase/assets/渲染示例.png',
    name: '渲染示例.png',
    kind: 'file',
    extension: 'png',
    sizeBytes: 4_096,
    modifiedAt: BASE_TIMESTAMP - 4 * MINUTE,
  },
  {
    path: 'showcase/assets',
    name: 'assets',
    kind: 'directory',
  },
  {
    path: 'showcase/README.md',
    name: 'README.md',
    kind: 'file',
    extension: 'md',
    sizeBytes: 1_024,
    modifiedAt: BASE_TIMESTAMP - 3 * MINUTE,
  },
]

function textHistoryItem(content, time) {
  return { type: 'text', content, time }
}

/** 构建 rich-render 主题的一次产出。 */
export function buildRichRender() {
  const image = managedImageAsset(createSamplePng('rich-render', { width: 32, height: 20 }))
  const imageTime = BASE_TIMESTAMP - 3 * MINUTE
  const archive = BASE_TIMESTAMP - 10 * MINUTE

  const history = [
    textHistoryItem(RICH_RENDER.searchExpectText, BASE_TIMESTAMP - MINUTE),
    textHistoryItem(MARKDOWN_SAMPLE, BASE_TIMESTAMP - 2 * MINUTE),
    textHistoryItem(JSON_SAMPLE, BASE_TIMESTAMP - 2 * MINUTE - 30_000),
    {
      type: 'image',
      content: image.reference,
      time: imageTime,
      path: image.fileName,
    },
    textHistoryItem(LONG_CODE_SAMPLE, BASE_TIMESTAMP - 4 * MINUTE),
    textHistoryItem(SPECIAL_CHAR_SAMPLE, BASE_TIMESTAMP - 5 * MINUTE),
    {
      type: 'files',
      content: FILES_ENTRIES.map((entry) => entry.path).join('\n'),
      time: BASE_TIMESTAMP - 6 * MINUTE,
      files: FILES_ENTRIES,
    },
    textHistoryItem(EMOJI_SAMPLE, BASE_TIMESTAMP - 7 * MINUTE),
  ]

  const folders = [
    { id: 'rich-folder-work', parentId: 'root', name: RICH_RENDER.rootFolderName, createdAt: archive, updatedAt: archive },
    { id: 'rich-folder-docs', parentId: 'rich-folder-work', name: RICH_RENDER.nestedFolderName, createdAt: archive + MINUTE, updatedAt: archive + MINUTE },
    { id: 'rich-folder-images', parentId: 'root', name: RICH_RENDER.imageFolderName, createdAt: archive + 2 * MINUTE, updatedAt: archive + 2 * MINUTE },
    { id: 'rich-folder-notes', parentId: 'root', name: RICH_RENDER.notesFolderName, createdAt: archive + 3 * MINUTE, updatedAt: archive + 3 * MINUTE },
  ]

  const items = [
    {
      id: 'rich-item-work-note',
      parentId: 'rich-folder-work',
      title: '项目说明.md',
      content: { type: 'text', text: '项目说明：本目录用于核对多级收藏夹的渲染、检索与导航。' },
      createdAt: archive + 4 * MINUTE,
      updatedAt: archive + 4 * MINUTE,
    },
    {
      id: 'rich-item-docs-render',
      parentId: 'rich-folder-docs',
      title: RICH_RENDER.nestedItemTitle,
      content: { type: 'text', text: '渲染说明：多级收藏夹中的条目标题与正文均应完整显示，并保持检索命中。' },
      createdAt: archive + 5 * MINUTE,
      updatedAt: archive + 5 * MINUTE,
    },
    {
      id: 'rich-item-images-picture',
      parentId: 'rich-folder-images',
      title: RICH_RENDER.imageItemTitle,
      content: {
        type: 'image',
        reference: image.reference,
        path: image.fileName,
        mime: 'image/png',
        width: 32,
        height: 20,
        sourceName: '示例来源.png',
      },
      createdAt: archive + 6 * MINUTE,
      updatedAt: archive + 6 * MINUTE,
    },
    {
      id: 'rich-item-images-mixed',
      parentId: 'rich-folder-images',
      title: '图文混排',
      content: {
        type: 'mixed',
        text: '图文混排：文字区与图片区应同时呈现，并可分别复制。',
        image: {
          type: 'image',
          reference: image.reference,
          path: image.fileName,
          mime: 'image/png',
          width: 32,
          height: 20,
        },
      },
      createdAt: archive + 7 * MINUTE,
      updatedAt: archive + 7 * MINUTE,
    },
    {
      id: 'rich-item-notes-link',
      parentId: 'rich-folder-notes',
      title: '链接备忘',
      content: {
        type: 'text',
        text: '检索锚点链接：https://example.com/showcase?q=%E6%B8%B2%E6%9F%93&tag=render',
      },
      createdAt: archive + 8 * MINUTE,
      updatedAt: archive + 8 * MINUTE,
    },
  ]

  return {
    history,
    collections: {
      folders,
      items,
      recentFolders: ['rich-folder-work', 'rich-folder-images'],
    },
    files: { [image.relativePath]: image.bytes },
  }
}

export const richRenderTopic = {
  name: 'rich-render',
  scope: 'data',
  description: '高质量固化渲染样本：长代码、Markdown、JSON、中文/Emoji、特殊字符、URL、多级收藏夹、图片与文件条目',
  build: buildRichRender,
}
