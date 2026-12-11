// showcase 实机核验：真实 backend-rs + Vite + 无头浏览器 + WebSocket API。
// 校验界面与后台都装载出固化样本，并确认图片服务返回 200 PNG。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  clickSelector,
  enableDiagnostics,
  evaluate,
  launchBrowser,
  navigate,
  setInputValue,
  waitForExpression,
} from '../../lib/cdp.mjs'
import { writeReport } from '../../lib/runtime.mjs'
import { RICH_RENDER } from '../../../eucli-testdata/lib/fixtures.mjs'
import { isPngBuffer } from '../../../eucli-testdata/lib/png.mjs'
import { VerificationError } from './errors.mjs'
import { BackendRpcClient } from './rpc.mjs'

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

function samePath(left, right) {
  const normalize = (value) => path.resolve(value).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

async function loadDevEndpoint(webPort, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${webPort}/__clipboard_history_dev_endpoint`, { cache: 'no-store' })
      if (!response.ok) throw new VerificationError(`开发端点不可用（HTTP ${response.status}）`)
      const payload = await response.json()
      const url = String(payload?.url || '')
      const token = String(payload?.token || '')
      const imageBaseUrl = String(payload?.imageBaseUrl || '')
      const dataDir = String(payload?.dataDir || '')
      if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new VerificationError(`后台 WebSocket 地址不合法：${url}`)
      if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(imageBaseUrl)) throw new VerificationError(`图片服务地址不合法：${imageBaseUrl}`)
      if (!token) throw new VerificationError('开发端点缺少会话令牌')
      if (!dataDir) throw new VerificationError('开发端点缺少数据目录')
      return { url, token, imageBaseUrl, dataDir }
    } catch (error) {
      lastError = error
      await delay(150)
    }
  }
  throw new VerificationError(`开发端点未就绪：${lastError?.message || '未知错误'}`)
}

function expect(checks, name, condition, detail = '') {
  const ok = Boolean(condition)
  checks.push({ name, ok, detail })
  if (!ok) throw new VerificationError(`${name}${detail ? `：${detail}` : ''}`)
}

function findChildFolder(collections, parentId, name) {
  const parent = collections?.nodes?.[parentId]
  if (!parent || parent.type !== 'folder') return null
  for (const childId of parent.children) {
    const node = collections.nodes[childId]
    if (node?.type === 'folder' && node.name === name) return childId
  }
  return null
}

function findChildItem(collections, parentId, title) {
  const parent = collections?.nodes?.[parentId]
  if (!parent || parent.type !== 'folder') return null
  for (const childId of parent.children) {
    const node = collections.nodes[childId]
    if (node?.type === 'item' && node.title === title) return node
  }
  return null
}

function verifySnapshot(checks, snapshot, { fixtureHistory, fixtureSettings }) {
  expect(checks, '后台快照包含全部固化历史条目', Array.isArray(snapshot?.history) && snapshot.history.length === fixtureHistory.length, String(snapshot?.history?.length))
  const searchItem = snapshot.history.find((item) => String(item.content || '').includes(RICH_RENDER.searchExpectText))
  expect(checks, '后台装载中文/Emoji 固化文本条目', Boolean(searchItem))
  const imageItem = snapshot.history.find((item) => item.type === 'image')
  expect(checks, '后台装载图片条目', Boolean(imageItem), imageItem ? String(imageItem.path || imageItem.content) : '')
  const filesItem = snapshot.history.find((item) => item.type === 'files')
  expect(checks, '后台装载文件类条目', Boolean(filesItem))
  expect(checks, '文件类条目包含全部路径', Boolean(filesItem) && Array.isArray(filesItem.files) && filesItem.files.length === RICH_RENDER.filesEntryCount && filesItem.content.includes(RICH_RENDER.filesEntryPath))

  const collections = snapshot.collections
  const workFolder = findChildFolder(collections, collections.rootId, RICH_RENDER.rootFolderName)
  expect(checks, `后台收藏夹包含「${RICH_RENDER.rootFolderName}」`, Boolean(workFolder), String(workFolder || ''))
  const docsFolder = workFolder ? findChildFolder(collections, workFolder, RICH_RENDER.nestedFolderName) : null
  expect(checks, `多级收藏夹包含「${RICH_RENDER.nestedFolderName}」`, Boolean(docsFolder), String(docsFolder || ''))
  const nestedItem = docsFolder ? findChildItem(collections, docsFolder, RICH_RENDER.nestedItemTitle) : null
  expect(checks, '多级收藏夹条目可读取', Boolean(nestedItem), RICH_RENDER.nestedItemTitle)

  const settings = snapshot.settings || {}
  expect(checks, '设置基线完整保留', settings.autoMonitor === fixtureSettings.autoMonitor
    && settings.pollInterval === fixtureSettings.pollInterval
    && settings.collapseLines === fixtureSettings.collapseLines
    && settings.theme === fixtureSettings.theme
    && settings.maxHistory >= fixtureHistory.length, JSON.stringify(settings))
  return { imageItem, searchItem, filesItem }
}

async function verifyImageHttp(checks, endpoint, imageItem) {
  const reference = String(imageItem?.path || imageItem?.content || '')
  expect(checks, '图片条目具备可访问引用', Boolean(reference), reference)
  const response = await fetch(`${endpoint.imageBaseUrl}?ref=${encodeURIComponent(reference)}&token=${encodeURIComponent(endpoint.token)}`, { cache: 'no-store' })
  expect(checks, '图片服务返回 HTTP 200', response.status === 200, `HTTP ${response.status}`)
  const contentType = String(response.headers.get('content-type') || '')
  expect(checks, '图片服务返回 image/png', contentType.includes('image/png'), contentType)
  const bytes = Buffer.from(await response.arrayBuffer())
  expect(checks, '图片内容为合法 PNG', isPngBuffer(bytes), `${bytes.length} bytes`)
}

async function clickCardByText(connection, text) {
  return await evaluate(
    connection,
    `(() => {
      const label = ${JSON.stringify(text)}
      const cards = Array.from(document.querySelectorAll('[role="button"], [role="listitem"]'))
      const card = cards.find((node) => (node.textContent || '').includes(label))
      if (!(card instanceof HTMLElement)) return false
      card.click()
      return true
    })()`,
  )
}

async function verifyUi(checks, connection, diagnostics) {
  await waitForExpression(connection, TOPBAR_READY_EXPRESSION, { label: '页面挂载并连上 backend-rs', timeoutMs: 30_000 })
  expect(checks, '页面无启动失败提示', !(await evaluate(connection, "document.body.innerText.includes('剪贴板历史启动失败')")))
  await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(RICH_RENDER.searchExpectText)})`, {
    label: '剪贴板列表装载固化文本',
    timeoutMs: 20_000,
  })
  expect(checks, '界面装载中文/Emoji 固化文本', true)

  await setInputValue(connection, '[data-area="topbar"] input', RICH_RENDER.searchQuery)
  await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(RICH_RENDER.searchExpectText)})`, {
    label: '中文检索命中固化条目',
  })
  const filteredOut = await evaluate(connection, `!document.body.innerText.includes('多语言：你好')`)
  expect(checks, '检索过滤掉无关条目', filteredOut)
  await setInputValue(connection, '[data-area="topbar"] input', '')
  await waitForExpression(connection, `document.body.innerText.includes('多语言：你好')`, { label: '清空检索恢复列表' })
  expect(checks, '清空检索恢复完整列表', true)

  expect(checks, '切换到收藏夹视图', await clickSelector(connection, '[aria-label="收藏夹"]'))
  await waitForExpression(connection, "document.body.innerText.includes('新建收藏夹')", { label: '收藏夹视图就绪' })
  expect(checks, `界面显示「${RICH_RENDER.rootFolderName}」`, await evaluate(connection, `document.body.innerText.includes(${JSON.stringify(RICH_RENDER.rootFolderName)})`))
  expect(checks, `进入「${RICH_RENDER.rootFolderName}」`, await clickCardByText(connection, RICH_RENDER.rootFolderName))
  await waitForExpression(
    connection,
    `document.querySelectorAll('nav button').length > 1 && document.body.innerText.includes(${JSON.stringify(RICH_RENDER.nestedFolderName)})`,
    { label: '进入多级收藏夹', timeoutMs: 10_000 },
  )
  expect(checks, `界面显示子收藏夹「${RICH_RENDER.nestedFolderName}」`, true)
  expect(checks, `进入「${RICH_RENDER.nestedFolderName}」`, await clickCardByText(connection, RICH_RENDER.nestedFolderName))
  await waitForExpression(
    connection,
    `document.body.innerText.includes(${JSON.stringify(RICH_RENDER.nestedItemTitle)}) && document.body.innerText.includes('渲染说明：')`,
    { label: '多级收藏夹条目渲染', timeoutMs: 10_000 },
  )
  expect(checks, '多级收藏夹条目正文可见', true)

  expect(checks, '切回剪贴板视图', await clickSelector(connection, '[aria-label="剪贴板历史"]'))
  await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(RICH_RENDER.searchExpectText)})`, {
    label: '剪贴板视图恢复',
  })

  const scrollTarget = `(() => {
    const chip = Array.from(document.querySelectorAll('.MuiChip-label')).find((node) => (node.textContent || '').trim() === '图片')
    const card = chip ? chip.closest('[role="listitem"]') : null
    if (!(card instanceof HTMLElement)) return false
    card.scrollIntoView({ block: 'center' })
    return true
  })()`
  expect(checks, '定位图片条目卡片', await evaluate(connection, scrollTarget))
  await waitForExpression(
    connection,
    `(() => {
      const image = document.querySelector('img[alt=${JSON.stringify(RICH_RENDER.imageAlt)}]')
      return !!image && image.naturalWidth > 0
    })()`,
    { label: '界面真实加载图片', timeoutMs: 20_000 },
  )
  expect(checks, '界面真实渲染图片', true)

  await delay(400)
  expect(checks, '0 console error', diagnostics.consoleErrors.length === 0, JSON.stringify(diagnostics.consoleErrors))
  expect(checks, '0 uncaught pageerror', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors))
}

/**
 * 在已启动的租约实例上完成快照、图片服务与无头浏览器三层核验。
 */
export async function verifyShowcaseInLease({
  webPort,
  leaseDataDir,
  tempDir,
  showcaseDir,
  evidenceDir,
  leaseInfo,
  log = () => {},
}) {
  const checks = []
  const fixtureHistory = readJson(path.join(showcaseDir, 'history.json'))
  const fixtureSettings = readJson(path.join(showcaseDir, 'settings.json'))
  const endpoint = await loadDevEndpoint(webPort)
  expect(checks, '开发端点数据目录等于租约 data 目录', samePath(endpoint.dataDir, leaseDataDir), endpoint.dataDir)

  let browser = null
  let connection = null
  let diagnostics = null
  let rpc = null
  let snapshot = null

  try {
    rpc = await BackendRpcClient.connect(endpoint.url, endpoint.token)
    snapshot = await rpc.request('clipboardHistory.state.load')
    const { imageItem } = verifySnapshot(checks, snapshot, { fixtureHistory, fixtureSettings })
    await verifyImageHttp(checks, endpoint, imageItem)

    browser = await launchBrowser({ userDataDir: path.join(tempDir, 'testdata-browser-profile') })
    connection = await browser.openBlankPage()
    diagnostics = await enableDiagnostics(connection)
    await navigate(connection, `http://127.0.0.1:${webPort}/`)
    await verifyUi(checks, connection, diagnostics)

    const report = {
      tool: 'verify-testdata',
      ok: true,
      lease: leaseInfo,
      endpoint: { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir, token: '[redacted]' },
      historyCount: snapshot.history.length,
      collectionCount: Object.keys(snapshot.collections.nodes).length,
      checks,
      consoleErrors: diagnostics.consoleErrors,
      pageErrors: diagnostics.pageErrors,
    }
    const reportPath = writeReport(evidenceDir, 'testdata-report.json', report)
    if (diagnostics.consoleErrors.length || diagnostics.pageErrors.length) {
      throw new VerificationError('页面出现控制台错误或未捕获异常')
    }
    return { checks, endpoint: { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir }, reportPath, historyCount: snapshot.history.length }
  } catch (error) {
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(connection, `(() => ({ text: document.body.innerText.slice(0, 3000) }))()`)
      } catch {
        // 页面可能已关闭。
      }
    }
    try {
      writeReport(evidenceDir, 'testdata-report.json', {
        tool: 'verify-testdata',
        ok: false,
        error: String(error instanceof Error ? error.message : error),
        lease: leaseInfo,
        endpoint: endpoint
          ? { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir, token: '[redacted]' }
          : null,
        checks,
        pageSnapshot,
        consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
        pageErrors: diagnostics ? diagnostics.pageErrors : [],
      })
    } catch (writeError) {
      log(`证据写入失败：${writeError.message}`)
    }
    throw error
  } finally {
    diagnostics?.dispose()
    connection?.close()
    if (browser) await browser.close()
    rpc?.close()
  }
}
