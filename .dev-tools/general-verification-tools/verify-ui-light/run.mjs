#!/usr/bin/env node
/**
 * 轻量前端档验证原子：经真实 eucli-inst 租约拉起 backend-rs + Vite，
 * 用无头浏览器直连真实后台执行界面核心链路，并硬核验租约释放、端口关闭与源码零污染。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--skip-build] [--help]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  clickButtonByText,
  clickSelector,
  enableDiagnostics,
  evaluate,
  launchBrowser,
  navigate,
  setInputValue,
  waitForExpression,
} from '../lib/cdp.mjs'
import { waitForPortClosed } from '../lib/process-probe.mjs'
import {
  assertLeaseReleased,
  assertRepoRoot,
  captureGitStatus,
  findResult,
  isFile,
  listLeases,
  resolveHostTriple,
  runPnpm,
  runStreaming,
  writeReport,
} from '../lib/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const RESULT_MARKER = '[verify-ui-light] RESULT '
const MANIFEST_PATH = 'launch/eucli-inst.toml'
const BACKEND_EXE_BASE = 'clipboard-history-backend'
const FOLDER_NAME = '验证收藏夹'
const ITEM_TITLE = '验证条目'
const ITEM_CONTENT = '剪贴板双模沙箱验证内容'
const SEARCH_QUERY = '双模沙箱'
const WS_FOLDER_NAME = 'WS验证收藏夹'
const WS_ITEM_TITLE = 'WS验证条目'
const WS_ITEM_CONTENT = 'WebSocket 直连验证内容'

const USAGE = `用法：node run.mjs [选项]

选项：
  --skip-build  缺少 backend-rs 可执行文件时不自动构建，直接失败
  -h, --help    显示本帮助

流程：
  1. 确保 backend-rs 可执行文件存在（默认缺失时运行 pnpm run build:backend）；
  2. 通过 eucli-inst run 托管 launch/eucli-inst.toml 并执行内层浏览器验证；
  3. 硬核验租约释放、端口关闭与 Git 工作区前后一致。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

class VerificationError extends Error {}

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

const EMPTY_CLIPBOARD_EXPRESSION = "document.body.innerText.includes('剪贴板历史为空')"

function parseArgs(argv) {
  const options = { skipBuild: false, inner: false, help: false }
  for (const token of argv) {
    if (token === '--skip-build') {
      options.skipBuild = true
      continue
    }
    if (token === '--inner') {
      options.inner = true
      continue
    }
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

function requiredEnv(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new VerificationError(`缺少环境变量 ${name}`)
  return value
}

function requiredPort(name) {
  const raw = requiredEnv(name)
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new VerificationError(`环境变量 ${name} 不是合法端口：${raw}`)
  }
  return port
}

function samePath(left, right) {
  const normalize = (value) => path.resolve(value).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

function findBackendCandidates(root) {
  const binariesDir = path.join(root, 'src-tauri', 'binaries')
  if (!fs.existsSync(binariesDir)) return []
  const suffix = process.platform === 'win32' ? '.exe' : ''
  return fs
    .readdirSync(binariesDir)
    .filter((name) => name.startsWith(`${BACKEND_EXE_BASE}-`) && name.endsWith(suffix) && !name.startsWith(`${BACKEND_EXE_BASE}-.sea`))
    .map((name) => path.join(binariesDir, name))
    .filter(isFile)
}

async function ensureBackendBinary(root, { skipBuild }) {
  const explicit = String(process.env.CLIPBOARD_HISTORY_BACKEND_BIN || '').trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (!isFile(resolved)) throw new VerificationError(`CLIPBOARD_HISTORY_BACKEND_BIN 指向的文件不存在：${resolved}`)
    return resolved
  }

  const pick = () => {
    const tuple = resolveHostTriple()
    if (tuple) {
      const suffix = process.platform === 'win32' ? '.exe' : ''
      const candidate = path.join(root, 'src-tauri', 'binaries', `${BACKEND_EXE_BASE}-${tuple}${suffix}`)
      if (isFile(candidate)) return candidate
    }
    const candidates = findBackendCandidates(root)
    if (candidates.length === 1) return candidates[0]
    if (candidates.length > 1) {
      throw new VerificationError(`src-tauri/binaries 存在多个 backend 候选：${candidates.join(', ')}`)
    }
    return null
  }

  const existing = pick()
  if (existing) return existing
  if (skipBuild) throw new VerificationError('backend-rs 可执行文件缺失，且已指定 --skip-build')

  console.log('[verify-ui-light] backend-rs 可执行文件缺失，开始构建：pnpm run build:backend')
  const build = await runPnpm(root, ['run', 'build:backend'])
  if (build.code !== 0) throw new VerificationError(`pnpm run build:backend 失败（exit=${build.code}）`)
  const built = pick()
  if (!built) throw new VerificationError('构建完成但仍未找到 backend-rs 可执行文件')
  return built
}

function printChecks(checks) {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name}${check.detail ? ` | ${check.detail}` : ''}`)
  }
}

function printResult(payload) {
  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(payload)}\n`)
}

async function loadDevEndpoint(webPort) {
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
}

class RpcClient {
  static async connect(url, token, { timeoutMs = 10_000 } = {}) {
    const socket = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new VerificationError('后台 WebSocket 连接超时')), timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new VerificationError('后台 WebSocket 连接失败'))
      }, { once: true })
    })
    return new RpcClient(socket)
  }

  constructor(socket) {
    this.socket = socket
    this.sequence = 0
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      let frame
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (frame?.type !== 'response') return
      const entry = this.pending.get(String(frame.id || ''))
      if (!entry) return
      this.pending.delete(entry.id)
      clearTimeout(entry.timer)
      if (frame.ok) entry.resolve(frame.result)
      else entry.reject(new VerificationError(String(frame.error?.message || '后台请求失败')))
    })
    socket.addEventListener('close', () => this.rejectAll(new VerificationError('后台 WebSocket 已关闭')))
  }

  request(method, params = {}, { timeoutMs = 15_000 } = {}) {
    const id = `verify-ui-light-${Date.now()}-${++this.sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new VerificationError(`后台请求超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { id, resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, type: 'request', method, params }))
    })
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  close() {
    try {
      this.socket.close()
    } catch {
      // 已关闭。
    }
  }
}

function expect(checks, name, condition, detail = '') {
  const ok = Boolean(condition)
  checks.push({ name, ok, detail })
  if (!ok) throw new VerificationError(`${name}${detail ? `：${detail}` : ''}`)
}

async function waitForRpcSetting(rpc, expected, { timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snapshot = await rpc.request('clipboardHistory.state.load')
    if (snapshot?.settings?.autoMonitor === expected) return snapshot
    await delay(120)
  }
  throw new VerificationError(`设置未在 ${timeoutMs}ms 内变为 autoMonitor=${expected}`)
}

function buildReport({ ok, error, checks, endpoint, webPort, leaseId, instance, dataDir, startedAt, diagnostics }) {
  return {
    tool: 'verify-ui-light',
    ok,
    error: error ? String(error.message || error) : null,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    leaseId,
    instance,
    webPort,
    dataDir,
    endpoint: endpoint
      ? { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir, token: '[redacted]' }
      : null,
    checks,
    consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
    pageErrors: diagnostics ? diagnostics.pageErrors : [],
  }
}

async function runInner() {
  const startedAt = Date.now()
  const webPort = requiredPort('EUCLI_INST_PORT_WEB')
  const evidenceDir = path.resolve(requiredEnv('EUCLI_INST_EVIDENCE_DIR'))
  const dataDir = path.resolve(requiredEnv('EUCLI_INST_DATA_DIR'))
  const tempDir = path.resolve(requiredEnv('EUCLI_INST_TEMP_DIR'))
  const leaseId = requiredEnv('EUCLI_INST_LEASE_ID')
  const instance = requiredEnv('EUCLI_INST_INSTANCE')
  const checks = []
  let endpoint = null
  let diagnostics = null
  let browser = null
  let connection = null
  let rpc = null

  try {
    endpoint = await loadDevEndpoint(webPort)
    expect(checks, '开发端点数据目录等于隔离 data 目录', samePath(endpoint.dataDir, dataDir), endpoint.dataDir)
    expect(checks, 'backend-rs 已在隔离目录写入数据', fs.existsSync(path.join(dataDir, '_meta.json')), path.join(dataDir, '_meta.json'))

    browser = await launchBrowser({ userDataDir: path.join(tempDir, 'ui-light-browser-profile') })
    connection = await browser.openBlankPage()
    diagnostics = await enableDiagnostics(connection)
    await navigate(connection, `http://127.0.0.1:${webPort}/`)
    await waitForExpression(connection, TOPBAR_READY_EXPRESSION, { label: '页面挂载并连上 backend-rs', timeoutMs: 30_000 })
    expect(checks, '页面无启动失败提示', !(await evaluate(connection, "document.body.innerText.includes('剪贴板历史启动失败')")))
    await waitForExpression(connection, EMPTY_CLIPBOARD_EXPRESSION, { label: '剪贴板空态渲染' })
    expect(checks, '剪贴板空态渲染', true)

    await clickSelector(connection, '[aria-label="收藏夹"]')
    await waitForExpression(connection, "document.body.innerText.includes('新建收藏夹')", { label: '收藏夹视图切换' })
    expect(checks, '视图切换到收藏夹', true)

    await clickButtonByText(connection, '新建收藏夹')
    await waitForExpression(connection, 'document.querySelector(\'input[placeholder="输入收藏夹名称"]\') !== null', {
      label: '新建收藏夹对话框',
    })
    await setInputValue(connection, 'input[placeholder="输入收藏夹名称"]', FOLDER_NAME)
    await clickButtonByText(connection, '创建')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(FOLDER_NAME)})`, {
      label: '收藏夹出现在界面',
    })
    expect(checks, '通过真实界面新建收藏夹', true)

    await clickButtonByText(connection, '新建条目')
    await waitForExpression(
      connection,
      'document.querySelector(\'textarea[placeholder="输入文本，或直接 Ctrl+V 粘贴图片"]\') !== null',
      { label: '新建条目对话框' },
    )
    await setInputValue(connection, 'input[placeholder="标题（可选）"]', ITEM_TITLE)
    await setInputValue(connection, 'textarea[placeholder="输入文本，或直接 Ctrl+V 粘贴图片"]', ITEM_CONTENT)
    await clickButtonByText(connection, '添加')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(ITEM_TITLE)})`, {
      label: '条目出现在界面',
    })
    expect(checks, '通过真实界面新建条目', true)

    await setInputValue(connection, 'input[placeholder^="当前收藏夹内搜索"]', SEARCH_QUERY)
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(ITEM_CONTENT)})`, {
      label: '检索过滤命中条目',
    })
    expect(checks, '检索过滤命中真实条目', true)
    await setInputValue(connection, 'input[placeholder^="当前收藏夹内搜索"]', '')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(FOLDER_NAME)})`, {
      label: '清空检索恢复列表',
    })

    const settingsClicked = await clickSelector(connection, '[aria-label="设置"]')
    expect(checks, '设置按钮命中', settingsClicked)
    await waitForExpression(connection, 'document.querySelector(\'input[role="switch"]\') !== null', {
      label: '设置面板打开',
    })
    const dataDirTitleVisible = await evaluate(
      connection,
      `Array.from(document.querySelectorAll('[title]')).some((node) => node.getAttribute('title') === ${JSON.stringify(dataDir)})`,
    )
    expect(checks, '设置面板展示隔离数据目录', dataDirTitleVisible, dataDir)
    await evaluate(connection, 'document.querySelector(\'input[role="switch"]\').click()')
    rpc = await RpcClient.connect(endpoint.url, endpoint.token)
    await waitForRpcSetting(rpc, false)
    expect(checks, '设置开关写入 backend-rs', true)
    await clickSelector(connection, '[aria-label="设置"]')
    await waitForExpression(connection, 'document.querySelector(\'input[role="switch"]\') === null', {
      label: '设置面板关闭',
    })

    const initialSnapshot = await rpc.request('clipboardHistory.state.load')
    expect(checks, '后台快照包含收藏夹根节点', Boolean(initialSnapshot?.collections?.rootId), String(initialSnapshot?.collections?.rootId || ''))
    const folderSnapshot = await rpc.request('clipboardHistory.collections.createFolder', {
      parentId: initialSnapshot.collections.rootId,
      name: WS_FOLDER_NAME,
    })
    const wsFolder = Object.values(folderSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'folder' && node.name === WS_FOLDER_NAME,
    )
    expect(checks, 'WebSocket API 新建收藏夹', Boolean(wsFolder), WS_FOLDER_NAME)
    const itemSnapshot = await rpc.request('clipboardHistory.collections.createItem', {
      parentId: wsFolder.id,
      title: WS_ITEM_TITLE,
      content: { type: 'text', text: WS_ITEM_CONTENT },
    })
    const wsItem = Object.values(itemSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'item' && node.title === WS_ITEM_TITLE,
    )
    expect(checks, 'WebSocket API 新建条目', Boolean(wsItem), WS_ITEM_TITLE)
    const persistedSnapshot = await rpc.request('clipboardHistory.state.load')
    const persistedFolder = Object.values(persistedSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'folder' && node.name === WS_FOLDER_NAME,
    )
    const persistedItem = Object.values(persistedSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'item' && node.title === WS_ITEM_TITLE,
    )
    expect(checks, 'WebSocket 写入可重新读取', Boolean(persistedFolder && persistedItem))
    expect(checks, '界面设置已持久化到后台', persistedSnapshot?.settings?.autoMonitor === false)

    await clickSelector(connection, '[aria-label="剪贴板历史"]')
    await waitForExpression(connection, EMPTY_CLIPBOARD_EXPRESSION, { label: '切回剪贴板视图' })
    expect(checks, '视图切换回剪贴板', true)

    await delay(400)
    expect(checks, '0 console error', diagnostics.consoleErrors.length === 0, JSON.stringify(diagnostics.consoleErrors))
    expect(checks, '0 uncaught pageerror', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors))

    const report = buildReport({
      ok: true,
      error: null,
      checks,
      endpoint,
      webPort,
      leaseId,
      instance,
      dataDir,
      startedAt,
      diagnostics,
    })
    const reportPath = writeReport(evidenceDir, 'ui-light-report.json', report)
    printChecks(checks)
    console.log(`[verify-ui-light] PASS | report=${reportPath}`)
    printResult({ ok: true, webPort, leaseId, instance, checks, reportPath })
  } catch (error) {
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(connection, `(() => ({
          text: document.body.innerText.slice(0, 4000),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          inputs: Array.from(document.querySelectorAll('[role="dialog"] input')).map((node) => ({
            aria: node.getAttribute('aria-label'),
            type: node.type,
            html: node.outerHTML.slice(0, 240),
          })),
        }))()`)
        console.error(`[verify-ui-light] 页面快照：${JSON.stringify(pageSnapshot)}`)
      } catch {
        // 页面可能已关闭。
      }
    }
    const report = buildReport({
      ok: false,
      error,
      checks,
      endpoint,
      webPort,
      leaseId,
      instance,
      dataDir,
      startedAt,
      diagnostics,
    })
    report.pageSnapshot = pageSnapshot
    try {
      writeReport(evidenceDir, 'ui-light-report.json', report)
    } catch (writeError) {
      console.error(`[verify-ui-light] 证据写入失败：${writeError.message}`)
    }
    printChecks(checks)
    console.error(`[verify-ui-light] FAIL | ${error instanceof Error ? error.message : String(error)}`)
    printResult({ ok: false, webPort, leaseId, instance, checks, error: String(error?.message || error) })
    process.exitCode = 1
  } finally {
    diagnostics?.dispose()
    connection?.close()
    if (browser) await browser.close()
    rpc?.close()
  }
}

async function runOuter(options) {
  const root = assertRepoRoot(DEFAULT_ROOT)
  const backendBin = await ensureBackendBinary(root, options)
  console.log(`[verify-ui-light] backend=${backendBin}`)
  const before = captureGitStatus(root)

  const eucliInst = process.platform === 'win32' ? 'eucli-inst.exe' : 'eucli-inst'
  const args = [
    'run',
    '--manifest', MANIFEST_PATH,
    '--var', `backend_bin=${backendBin}`,
    '--',
    process.execPath, SCRIPT_PATH, '--inner',
  ]
  console.log(`[verify-ui-light] > ${eucliInst} ${args.join(' ')}`)
  const run = await runStreaming(eucliInst, args, { cwd: root })

  const result = findResult(run.stdoutLines, RESULT_MARKER)
  if (run.code !== 0) {
    throw new VerificationError(`eucli-inst run 失败（exit=${run.code}${run.signal ? ` signal=${run.signal}` : ''}）`)
  }
  if (!result) throw new VerificationError('内层验证未输出结构化结果')
  if (!result.ok) {
    throw new VerificationError(`内层验证失败：${result.error || '未知错误'}`)
  }

  const portClosed = await waitForPortClosed(result.webPort)
  if (!portClosed) throw new VerificationError(`端口未关闭：${result.webPort}`)
  const leases = listLeases()
  const released = assertLeaseReleased(leases, { leaseId: result.leaseId, instance: result.instance })
  const after = captureGitStatus(root)
  if (after !== before) {
    throw new VerificationError(`Git 工作区在验证期间发生变化：\n${after}`)
  }

  console.log(`PASS | 端口关闭 | port=${result.webPort}`)
  console.log(`PASS | 租约释放 | lease=${result.leaseId} ledger=${released.length}`)
  console.log('PASS | 源码仓零污染 | git status 前后一致')
  console.log('[verify-ui-light] ALL PASS')
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-ui-light] 参数错误：${error.message}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }

  try {
    if (options.inner) await runInner()
    else await runOuter(options)
  } catch (error) {
    console.error(`[verify-ui-light] ${error instanceof Error ? error.message : String(error)}`)
    if (process.exitCode !== 1) process.exitCode = error instanceof VerificationError ? 1 : 2
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()
