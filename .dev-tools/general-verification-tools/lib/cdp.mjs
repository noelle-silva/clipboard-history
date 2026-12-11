// 原生 CDP 驱动：启动本机 Chromium/Edge、连接页面目标、采集控制台诊断与页面操作。
// 纯 Node ESM，零第三方依赖（使用 Node 全局 WebSocket 与 fetch）。
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { terminateProcessTree } from './process-probe.mjs'

const DEVTOOLS_PORT_FILE = 'DevToolsActivePort'
const BROWSER_START_TIMEOUT_MS = 20_000
const DEFAULT_COMMAND_TIMEOUT_MS = 20_000

// 主动取消统一记为 AbortError，调用方据此与真实失败区分。
function abortError(message) {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * 定位本机浏览器：显式环境变量 > 常见安装目录（Chrome 优先，其次 Edge）。
 */
export function resolveBrowserBin({ explicit = null, env = process.env } = {}) {
  const explicitPath = String(explicit || env.CLIPBOARD_HISTORY_BROWSER_BIN || '').trim()
  if (explicitPath) {
    const resolved = path.resolve(explicitPath)
    if (!isFile(resolved)) throw new Error(`CLIPBOARD_HISTORY_BROWSER_BIN 指向的文件不存在：${resolved}`)
    return resolved
  }

  const candidates = []
  if (process.platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      )
    }
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    )
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate
  }
  throw new Error('未找到可用的 Chromium/Edge 浏览器，请通过 CLIPBOARD_HISTORY_BROWSER_BIN 指定')
}

async function fetchJson(url, { method = 'GET', timeoutMs = 5000 } = {}) {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`${method} ${url} 返回 HTTP ${response.status}`)
  return await response.json()
}

async function waitForDevToolsPort(userDataDir, child, stderrTail) {
  const portFile = path.join(userDataDir, DEVTOOLS_PORT_FILE)
  const deadline = Date.now() + BROWSER_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const tail = stderrTail.join('\n').trim()
      throw new Error(`浏览器提前退出（code=${child.exitCode}）${tail ? `\n${tail}` : ''}`)
    }
    try {
      const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]
      const port = Number(firstLine)
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port
    } catch {
      // 端口文件尚未生成。
    }
    await delay(80)
  }
  throw new Error(`浏览器在 ${BROWSER_START_TIMEOUT_MS}ms 内未暴露 CDP 端口`)
}

async function removeDirWithRetry(dir, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      await delay(120)
    }
  }
}

/**
 * 一个 CDP 连接：请求/响应按 id 配对，事件按 method 分发。
 */
export class CdpConnection {
  static async connect(wsUrl, { timeoutMs = 10_000 } = {}) {
    const socket = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('CDP 连接失败'))
      }, { once: true })
    })
    return new CdpConnection(socket)
  }

  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.closed = false
    socket.addEventListener('message', (event) => this.handleMessage(event))
    socket.addEventListener('close', () => {
      this.closed = true
      this.rejectPending(new Error('CDP 连接已关闭'))
    })
  }

  handleMessage(event) {
    let message
    try {
      message = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const entry = this.pending.get(message.id)
      if (!entry) return
      if (message.error) entry.reject(new Error(`${entry.method} 失败：${message.error.message || '未知 CDP 错误'}`))
      else entry.resolve(message.result)
      return
    }
    const subscribers = this.listeners.get(message.method)
    if (!subscribers) return
    for (const subscriber of subscribers) subscriber(message.params || {})
  }

  on(method, listener) {
    let subscribers = this.listeners.get(method)
    if (!subscribers) {
      subscribers = new Set()
      this.listeners.set(method, subscribers)
    }
    subscribers.add(listener)
    return () => subscribers.delete(listener)
  }

  send(method, params = {}, { timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS, signal = null } = {}) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'))
    if (signal?.aborted) return Promise.reject(abortError(`CDP 请求已取消：${method}`))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      // 无论响应、超时、取消还是发送异常，都从挂起表摘除并解绑取消监听。
      const finish = (callback, value) => {
        this.pending.delete(id)
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        callback(value)
      }
      const onAbort = () => finish(reject, abortError(`CDP 请求已取消：${method}`))
      const timer = setTimeout(() => finish(reject, new Error(`${method} 超时（${timeoutMs}ms）`)), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        method,
        resolve: (value) => finish(resolve, value),
        reject: (error) => finish(reject, error),
      })
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        finish(reject, error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  rejectPending(error) {
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }

  close() {
    this.closed = true
    try {
      this.socket.close()
    } catch {
      // 已关闭。
    }
  }
}

function describeRemoteObject(object) {
  if (!object || typeof object !== 'object') return String(object)
  if ('value' in object) {
    const value = object.value
    return typeof value === 'string' ? value : String(value)
  }
  return String(object.description || object.type || '')
}

function describeException(details) {
  const description = details?.exception?.description
  if (description) return String(description)
  return String(details?.text || '未知页面异常')
}

/**
 * 订阅控制台错误、未捕获异常与错误级日志。返回可读数组与解绑函数。
 */
export async function enableDiagnostics(connection) {
  const consoleErrors = []
  const pageErrors = []

  const unsubscribers = [
    connection.on('Runtime.consoleAPICalled', (event) => {
      if (event.type !== 'error') return
      consoleErrors.push({
        kind: 'console',
        text: (event.args || []).map(describeRemoteObject).join(' '),
      })
    }),
    connection.on('Runtime.exceptionThrown', (event) => {
      pageErrors.push({ kind: 'exception', text: describeException(event.exceptionDetails) })
    }),
    connection.on('Log.entryAdded', (event) => {
      const entry = event.entry
      if (!entry || entry.level !== 'error') return
      consoleErrors.push({ kind: entry.source || 'log', text: String(entry.text || ''), url: String(entry.url || '') })
    }),
  ]

  await connection.send('Runtime.enable')
  await connection.send('Log.enable')
  await connection.send('Page.enable')

  return {
    consoleErrors,
    pageErrors,
    dispose() {
      for (const unsubscribe of unsubscribers) unsubscribe()
    },
  }
}

export async function evaluate(connection, expression, {
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  signal = null,
} = {}) {
  const response = await connection.send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    { timeoutMs, signal },
  )
  if (response.exceptionDetails) throw new Error(describeException(response.exceptionDetails))
  return response.result?.value
}

/**
 * 轮询页面表达式直到返回真值；页面导航导致的上下文销毁会重试。
 * 传入 AbortSignal 可随时取消：取消会中止当前在途请求与等待间隔，并以 AbortError 结束。
 */
export async function waitForExpression(connection, expression, {
  timeoutMs = 20_000,
  intervalMs = 100,
  label = expression,
  signal = null,
} = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    if (signal?.aborted) throw abortError(`等待已取消：${label}`)
    try {
      const value = await evaluate(connection, expression, { signal })
      if (value) return value
    } catch (error) {
      // 取消不是页面条件错误，直接向上传播，避免被吞成超时。
      if (signal?.aborted) throw abortError(`等待已取消：${label}`)
      lastError = error
    }
    try {
      await delay(intervalMs, undefined, signal ? { signal } : undefined)
    } catch (error) {
      throw signal?.aborted ? abortError(`等待已取消：${label}`) : error
    }
  }
  const suffix = lastError ? `（最后错误：${lastError.message}）` : ''
  throw new Error(`等待页面条件超时：${label}${suffix}`)
}

function navigationReadyExpression(url) {
  const parsed = new URL(url)
  return `(() => location.origin === ${JSON.stringify(parsed.origin)}
    && location.pathname === ${JSON.stringify(parsed.pathname)}
    && location.search === ${JSON.stringify(parsed.search)}
    && document.readyState === 'complete')()`
}

/**
 * 导航并等待目标文档就绪。
 * 同时兼顾 Page.loadEventFired 与 document.readyState 轮询：
 * 极快加载可能错过事件，Vite 首次预构建重加载也可能让单一时序判断误超时。
 */
export async function navigate(connection, url, { timeoutMs = 60_000 } = {}) {
  const readyExpression = navigationReadyExpression(url)

  // load 事件监听必须先于 Page.navigate 注册，避免极快加载错过事件。
  let unsubscribeLoad = null
  const loaded = new Promise((resolve) => {
    unsubscribeLoad = connection.on('Page.loadEventFired', () => {
      unsubscribeLoad?.()
      unsubscribeLoad = null
      resolve()
    })
  })

  // 就绪轮询在导航发出后启动，竞速结束立即取消，避免 load 先到时残留无主轮询循环。
  const readyAbort = new AbortController()
  let timer = null
  try {
    await connection.send('Page.navigate', { url }, { timeoutMs })
    const ready = waitForExpression(connection, readyExpression, {
      timeoutMs,
      label: `页面就绪：${url}`,
      signal: readyAbort.signal,
    })
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`页面加载超时：${url}`)), timeoutMs)
    })
    await Promise.race([loaded, ready, timeout])
  } finally {
    // 导航失败或竞速提前结束时解除监听并中止轮询，确保不留下后台任务。
    unsubscribeLoad?.()
    readyAbort.abort()
    clearTimeout(timer)
  }
  // 加载事件可能来自过渡页面；最终以目标文档提交且加载完成作为成功条件。
  await waitForExpression(connection, readyExpression, { timeoutMs, label: `页面加载完成：${url}` })
}

/**
 * 连接一个已经存在的页面目标（例如 WebView2 的 CDP 端口）。
 */
export async function attachPageTarget(port, matcher = () => true, { timeoutMs = 30_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
      const page = Array.isArray(targets)
        ? targets.find((target) => target.type === 'page' && !String(target.url || '').startsWith('devtools://') && matcher(target))
        : null
      if (page?.webSocketDebuggerUrl) return await CdpConnection.connect(page.webSocketDebuggerUrl)
    } catch (error) {
      lastError = error
    }
    await delay(100)
  }
  const suffix = lastError ? `（最后错误：${lastError.message}）` : ''
  throw new Error(`未找到可连接的页面目标${suffix}`)
}

/**
 * 重新加载页面并等待 load 事件，用于从页面生命周期起点采集诊断。
 */
export async function reloadPage(connection, { timeoutMs = 30_000 } = {}) {
  const loaded = new Promise((resolve) => {
    const unsubscribe = connection.on('Page.loadEventFired', () => {
      unsubscribe()
      resolve()
    })
  })
  await connection.send('Page.reload', { ignoreCache: false })
  await Promise.race([
    loaded,
    delay(timeoutMs).then(() => {
      throw new Error('页面重新加载超时')
    }),
  ])
}

/**
 * 启动无头浏览器（remote-debugging-port=0，端口由 DevToolsActivePort 回报）。
 */
export async function launchBrowser({ explicitBin = null, userDataDir, headless = true } = {}) {
  if (!userDataDir) throw new Error('launchBrowser 缺少 userDataDir')
  const browserBin = resolveBrowserBin({ explicit: explicitBin })
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.mkdirSync(userDataDir, { recursive: true })

  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-proxy-server',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-default-apps',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-dev-shm-usage',
    '--metrics-recording-only',
    '--mute-audio',
    '--hide-scrollbars',
    '--window-size=960,720',
    'about:blank',
  ]
  if (headless) args.unshift('--headless=new', '--disable-gpu')

  const stderrTail = []
  const child = spawn(browserBin, args, {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue
      stderrTail.push(line)
      if (stderrTail.length > 40) stderrTail.shift()
    }
  })

  try {
    const port = await waitForDevToolsPort(userDataDir, child, stderrTail)
    return new BrowserHandle({ child, port, userDataDir })
  } catch (error) {
    terminateProcessTree(child.pid)
    throw error
  }
}

export class BrowserHandle {
  constructor({ child, port, userDataDir }) {
    this.child = child
    this.port = port
    this.userDataDir = userDataDir
  }

  async openBlankPage() {
    const target = await fetchJson(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent('about:blank')}`, {
      method: 'PUT',
    })
    if (!target?.webSocketDebuggerUrl) throw new Error('浏览器未返回页面调试地址')
    return await CdpConnection.connect(target.webSocketDebuggerUrl)
  }

  async attachToPage(matcher = () => true, { timeoutMs = 30_000 } = {}) {
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const targets = await fetchJson(`http://127.0.0.1:${this.port}/json/list`)
        const page = Array.isArray(targets)
          ? targets.find((target) => target.type === 'page' && !String(target.url || '').startsWith('devtools://') && matcher(target))
          : null
        if (page?.webSocketDebuggerUrl) return await CdpConnection.connect(page.webSocketDebuggerUrl)
      } catch (error) {
        lastError = error
      }
      await delay(100)
    }
    const suffix = lastError ? `（最后错误：${lastError.message}）` : ''
    throw new Error(`未找到可连接的页面目标${suffix}`)
  }

  async close() {
    try {
      const version = await fetchJson(`http://127.0.0.1:${this.port}/json/version`, { timeoutMs: 2000 })
      if (version?.webSocketDebuggerUrl) {
        const connection = await CdpConnection.connect(version.webSocketDebuggerUrl, { timeoutMs: 2000 })
        await connection.send('Browser.close', {}, { timeoutMs: 2000 })
        connection.close()
      }
    } catch {
      // 浏览器可能已退出。
    }

    if (this.child.exitCode === null) {
      const exited = await Promise.race([
        new Promise((resolve) => this.child.once('exit', () => resolve(true))),
        delay(3000).then(() => false),
      ])
      if (!exited) terminateProcessTree(this.child.pid)
    }
    await removeDirWithRetry(this.userDataDir)
  }
}

/**
 * 在页面中点击匹配文本的按钮；返回是否命中。
 */
export async function clickButtonByText(connection, text) {
  return await evaluate(
    connection,
    `(() => {
      const label = ${JSON.stringify(text)}
      const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim().includes(label))
      if (!button) return false
      button.click()
      return true
    })()`,
  )
}

export async function clickSelector(connection, selector) {
  return await evaluate(
    connection,
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      if (!(node instanceof HTMLElement)) return false
      node.click()
      return true
    })()`,
  )
}

/**
 * 以 React 可控输入认可的方式写入文本：调用原型 setter 后派发 input 事件。
 */
export async function setInputValue(connection, selector, value) {
  return await evaluate(
    connection,
    `(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      if (!(node instanceof HTMLInputElement) && !(node instanceof HTMLTextAreaElement)) return false
      const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set
      setter.call(node, ${JSON.stringify(value)})
      node.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`,
  )
}

export async function pressEscape(connection) {
  const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }
  await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key })
  await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}
