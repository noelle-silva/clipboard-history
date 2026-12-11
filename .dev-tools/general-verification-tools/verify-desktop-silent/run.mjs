#!/usr/bin/env node
/**
 * 完整静默实机档验证原子：经真实 eucli-inst 租约启动隔离装配副本，
 * 用原生 CDP 校验 WebView2 页面、backend-rs 侧车、隔离数据落点与无可见窗口，
 * 并硬核验进程树退出、CDP 端口关闭、租约释放与源码零污染。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--app-dir <dir>] [--build-if-missing] [--help]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  attachPageTarget,
  enableDiagnostics,
  evaluate,
  reloadPage,
  waitForExpression,
} from '../lib/cdp.mjs'
import {
  collectProcessTree,
  isPathInside,
  isProcessAlive,
  listProcesses,
  visibleWindowsForPids,
  waitForPortClosed,
  waitForProcessByExecutable,
} from '../lib/process-probe.mjs'
import {
  assertLeaseReleased,
  assertRepoRoot,
  captureGitStatus,
  findResult,
  isDirectory,
  isFile,
  listLeases,
  runPnpm,
  runStreaming,
  writeReport,
} from '../lib/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const RESULT_MARKER = '[verify-desktop-silent] RESULT '
const MANIFEST_PATH = 'launch/eucli-inst-desktop.toml'
const APP_EXE = 'clipboard-history-app.exe'
const BACKEND_EXE = 'clipboard-history-backend.exe'
const STAGE_CANDIDATES = [
  path.join('dist-app', 'v5-windows', 'package'),
  path.join('dist-app', 'v5-windows-dev', 'package'),
]
const SOURCE_WATCH_PATHS = [
  'src',
  path.join('src-tauri', 'src'),
  path.join('backend-rs', 'src'),
  path.join('backend-rs', 'Cargo.toml'),
  path.join('src-tauri', 'Cargo.toml'),
]

const USAGE = `用法：node run.mjs [选项]

选项：
  --app-dir <dir>     指定装配包目录（package 本体或其上一级 stage 目录）
  --build-if-missing  兼容选项：未显式指定 --app-dir 时，缺失或陈旧都会自动构建
  -h, --help          显示本帮助

流程：
  1. 未显式指定 --app-dir 时，比较 release/dev 候选装配包关键二进制的修改时间：
     优先选用不陈旧于源码的最新一份；全部缺失或均已陈旧时自动构建开发态装配包；
  2. 通过 eucli-inst run 托管 launch/eucli-inst-desktop.toml 并执行内层 CDP 验证；
  3. 硬核验进程树退出、CDP 端口关闭、租约释放与 Git 工作区前后一致。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

class VerificationError extends Error {}

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

function parseArgs(argv) {
  const options = { appDir: '', buildIfMissing: false, inner: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--build-if-missing') {
      options.buildIfMissing = true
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
    if (token === '--app-dir') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new VerificationError('--app-dir 缺少取值')
      options.appDir = value
      index += 1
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

/**
 * 规范化装配目录：允许传入 package 本体或它的上一级 stage 目录。
 */
export function normalizeAppDir(root, candidate) {
  const resolved = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(root, candidate)
  const nested = path.join(resolved, 'package')
  if (isFile(path.join(nested, APP_EXE))) return nested
  if (isFile(path.join(resolved, APP_EXE))) return resolved
  return null
}

/**
 * 源码侧最新修改时间：界面源码、Tauri 壳、backend-rs 源码与两个 Cargo 清单。
 * 装配包关键二进制的修改时间必须不早于该时间，才视为可用且未陈旧。
 */
function latestSourceMtimeMs(root) {
  let latest = 0
  const stack = SOURCE_WATCH_PATHS.map((relative) => path.join(root, relative))
  while (stack.length) {
    const current = stack.pop()
    let stat
    try {
      stat = fs.statSync(current)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry))
      continue
    }
    if (stat.isFile()) latest = Math.max(latest, stat.mtimeMs)
  }
  return latest
}

/** 读取装配包关键二进制（应用本体与侧车）的最旧修改时间。 */
function appDirBuildInfo(appDir) {
  let oldest = Number.POSITIVE_INFINITY
  for (const name of [APP_EXE, BACKEND_EXE]) {
    let stat
    try {
      stat = fs.statSync(path.join(appDir, name))
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    oldest = Math.min(oldest, stat.mtimeMs)
  }
  return Number.isFinite(oldest) ? { builtAt: oldest } : null
}

function collectCandidates(root) {
  return STAGE_CANDIDATES
    .map((relative) => normalizeAppDir(root, relative))
    .filter(Boolean)
    .map((appDir) => ({ appDir, info: appDirBuildInfo(appDir) }))
    .filter((candidate) => candidate.info !== null)
}

/** 在候选装配包中挑选不陈旧于源码且关键二进制最新的一份。 */
function resolveFreshAppDir(root) {
  const sourceMtime = latestSourceMtimeMs(root)
  const fresh = collectCandidates(root).filter((candidate) => candidate.info.builtAt >= sourceMtime)
  fresh.sort((left, right) => right.info.builtAt - left.info.builtAt)
  return fresh.length > 0 ? fresh[0].appDir : null
}

function newestValidAppDir(root) {
  const candidates = collectCandidates(root)
  candidates.sort((left, right) => right.info.builtAt - left.info.builtAt)
  return candidates.length > 0 ? candidates[0].appDir : null
}

function resolveExplicitAppDir(root, explicit) {
  const appDir = normalizeAppDir(root, explicit)
  if (!appDir) throw new VerificationError(`--app-dir 未找到 ${APP_EXE}：${explicit}`)
  return appDir
}

function detectChannel(appDir) {
  const segments = appDir.replaceAll('\\', '/').toLowerCase().split('/')
  if (segments.includes('v5-windows-dev')) return 'dev'
  if (segments.includes('v5-windows')) return 'release'
  return 'custom'
}

function printChecks(checks) {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name}${check.detail ? ` | ${check.detail}` : ''}`)
  }
}

function printResult(payload) {
  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(payload)}\n`)
}

function expect(checks, name, condition, detail = '') {
  const ok = Boolean(condition)
  checks.push({ name, ok, detail })
  if (!ok) throw new VerificationError(`${name}${detail ? `：${detail}` : ''}`)
}

async function readShellState(connection) {
  return await evaluate(
    connection,
    `(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      const status = await invoke('data_dir_status')
      const endpoint = await invoke('backend_endpoint')
      return {
        status,
        endpoint: {
          mode: endpoint.mode,
          transport: endpoint.transport,
          url: endpoint.url,
          imageBaseUrl: endpoint.imageBaseUrl,
          protocolVersion: endpoint.protocolVersion,
        },
      }
    })()`,
  )
}

async function sampleVisibleWindows(appPid) {
  const samples = []
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const processes = listProcesses()
    const tree = collectProcessTree(processes, appPid)
    const visible = visibleWindowsForPids(tree.map((item) => item.pid))
    samples.push(visible)
    if (visible.length) return samples
    await delay(250)
  }
  return samples
}

function buildReport({ ok, error, checks, cdpPort, leaseId, instance, appDir, channel, dataDir, userDataDir, startedAt, diagnostics, shellState, appPid, backendPid, windowSamples }) {
  return {
    tool: 'verify-desktop-silent',
    ok,
    error: error ? String(error.message || error) : null,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    leaseId,
    instance,
    channel,
    appDir,
    cdpPort,
    dataDir,
    userDataDir,
    appPid: appPid ?? null,
    backendPid: backendPid ?? null,
    shellState: shellState ?? null,
    visibleWindowSamples: windowSamples ?? [],
    checks,
    consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
    pageErrors: diagnostics ? diagnostics.pageErrors : [],
  }
}

async function runInner() {
  const startedAt = Date.now()
  const cdpPort = requiredPort('EUCLI_INST_PORT_CDP')
  const evidenceDir = path.resolve(requiredEnv('EUCLI_INST_EVIDENCE_DIR'))
  const dataDir = path.resolve(requiredEnv('EUCLI_INST_DATA_DIR'))
  const tempDir = path.resolve(requiredEnv('EUCLI_INST_TEMP_DIR'))
  const userDataDir = path.resolve(requiredEnv('EUCLI_INST_USER_DATA_DIR'))
  const leaseId = requiredEnv('EUCLI_INST_LEASE_ID')
  const instance = requiredEnv('EUCLI_INST_INSTANCE')
  const options = parseArgs(process.argv.slice(2))
  const appDir = options.appDir ? path.resolve(options.appDir) : ''
  const channel = appDir ? detectChannel(appDir) : 'unknown'
  const checks = []
  let diagnostics = null
  let connection = null
  let appPid = null
  let backendPid = null
  let shellState = null
  let windowSamples = []

  try {
    connection = await attachPageTarget(
      cdpPort,
      (target) => Boolean(target.url) && !/^about:blank/i.test(String(target.url)),
    )
    // 等首次导航提交后再重载，避免把初始 about:blank 目标重载成空白页。
    await waitForExpression(connection, 'location.href !== \'about:blank\' && document.readyState === \'complete\'', {
      label: '首次页面加载完成',
      timeoutMs: 30_000,
    })
    diagnostics = await enableDiagnostics(connection)
    await reloadPage(connection)
    await waitForExpression(connection, TOPBAR_READY_EXPRESSION, { label: 'WebView2 页面就绪', timeoutMs: 30_000 })
    expect(checks, 'Tauri WebView2 页面挂载并连上 backend-rs', true)
    expect(checks, '页面无启动失败提示', !(await evaluate(connection, "document.body.innerText.includes('剪贴板历史启动失败')")))
    await waitForExpression(connection, "document.body.innerText.includes('剪贴板历史为空')", { label: '剪贴板空态渲染' })
    expect(checks, '剪贴板空态渲染', true)

    shellState = await readShellState(connection)
    const expectedDataDir = path.join(dataDir, 'data')
    expect(
      checks,
      '应用数据目录严格落在隔离 data 目录',
      Boolean(shellState?.status?.dataDir) && samePath(shellState.status.dataDir, expectedDataDir),
      String(shellState?.status?.dataDir || ''),
    )
    expect(checks, 'backend-rs 数据文件已写入隔离目录', fs.existsSync(path.join(expectedDataDir, '_meta.json')))
    expect(checks, 'WebView2 用户数据落在隔离目录', isDirectory(path.join(dataDir, 'webview2')))
    expect(
      checks,
      '后台端点为本机直连通道',
      shellState?.endpoint?.mode === 'direct'
        && shellState?.endpoint?.transport === 'local-websocket'
        && /^ws:\/\/127\.0\.0\.1:\d+$/.test(String(shellState?.endpoint?.url || ''))
        && /^http:\/\/127\.0\.0\.1:\d+\/images$/.test(String(shellState?.endpoint?.imageBaseUrl || '')),
      String(shellState?.endpoint?.url || ''),
    )

    const appProcess = await waitForProcessByExecutable({
      executableRoot: tempDir,
      executableName: APP_EXE,
      timeoutMs: 20_000,
    })
    appPid = appProcess.process.pid
    expect(checks, '桌面客户端从隔离副本启动', isPathInside(appProcess.process.executablePath, tempDir), appProcess.process.executablePath)

    const backendDeadline = Date.now() + 15_000
    let processes = appProcess.processes
    let tree = collectProcessTree(processes, appPid)
    let backendProcess = tree.find((item) => item.name.toLowerCase() === BACKEND_EXE.toLowerCase())
    while (!backendProcess && Date.now() < backendDeadline) {
      await delay(200)
      processes = listProcesses()
      tree = collectProcessTree(processes, appPid)
      backendProcess = tree.find((item) => item.name.toLowerCase() === BACKEND_EXE.toLowerCase())
    }
    expect(checks, 'backend-rs 侧车随桌面客户端运行', Boolean(backendProcess), backendProcess ? `pid=${backendProcess.pid}` : '')
    backendPid = backendProcess ? backendProcess.pid : null
    expect(
      checks,
      '应用与侧车可执行文件均来自隔离副本',
      Boolean(backendProcess) && isPathInside(backendProcess.executablePath, tempDir),
      backendProcess ? backendProcess.executablePath : '',
    )
    expect(
      checks,
      '进程树未从源码仓启动可执行文件',
      tree.every((item) => !item.executablePath || !isPathInside(item.executablePath, DEFAULT_ROOT)),
      tree.filter((item) => item.executablePath && isPathInside(item.executablePath, DEFAULT_ROOT)).map((item) => item.name).join(', '),
    )
    console.log(`[verify-desktop-silent] tree=${tree.map((item) => `${item.name}:${item.pid}`).join(', ')}`)
    windowSamples = await sampleVisibleWindows(appPid)
    const visible = windowSamples.flat()
    expect(checks, '目标进程不存在可见顶层窗口', visible.length === 0, JSON.stringify(visible))

    const registeredAppsDir = path.join(userDataDir, 'AppData', 'Local', 'FastWindow', 'RegisteredApps')
    expect(
      checks,
      '单实例状态落在隔离用户数据目录',
      isDirectory(registeredAppsDir) && fs.readdirSync(registeredAppsDir).length > 0,
      registeredAppsDir,
    )

    expect(checks, '0 console error', diagnostics.consoleErrors.length === 0, JSON.stringify(diagnostics.consoleErrors))
    expect(checks, '0 uncaught pageerror', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors))

    const report = buildReport({
      ok: true,
      error: null,
      checks,
      cdpPort,
      leaseId,
      instance,
      appDir,
      channel,
      dataDir,
      userDataDir,
      startedAt,
      diagnostics,
      shellState: {
        status: shellState.status,
        endpoint: shellState.endpoint,
      },
      appPid,
      backendPid,
      windowSamples,
    })
    const reportPath = writeReport(evidenceDir, 'desktop-silent-report.json', report)
    printChecks(checks)
    console.log(`[verify-desktop-silent] PASS | channel=${channel} report=${reportPath}`)
    printResult({ ok: true, cdpPort, leaseId, instance, appPid, backendPid, channel, checks, reportPath })
  } catch (error) {
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(connection, `(() => ({
          text: document.body.innerText.slice(0, 4000),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
        }))()`)
        console.error(`[verify-desktop-silent] 页面快照：${JSON.stringify(pageSnapshot)}`)
      } catch {
        // 页面可能已关闭。
      }
    }
    const report = buildReport({
      ok: false,
      error,
      checks,
      cdpPort,
      leaseId,
      instance,
      appDir,
      channel,
      dataDir,
      userDataDir,
      startedAt,
      diagnostics,
      shellState: shellState ? { status: shellState.status, endpoint: shellState.endpoint } : null,
      appPid,
      backendPid,
      windowSamples,
    })
    report.pageSnapshot = pageSnapshot
    try {
      writeReport(evidenceDir, 'desktop-silent-report.json', report)
    } catch (writeError) {
      console.error(`[verify-desktop-silent] 证据写入失败：${writeError.message}`)
    }
    printChecks(checks)
    console.error(`[verify-desktop-silent] FAIL | ${error instanceof Error ? error.message : String(error)}`)
    printResult({
      ok: false,
      cdpPort,
      leaseId,
      instance,
      appPid,
      backendPid,
      channel,
      checks,
      error: String(error?.message || error),
    })
    process.exitCode = 1
  } finally {
    diagnostics?.dispose()
    connection?.close()
  }
}

async function runOuter(options) {
  const root = assertRepoRoot(DEFAULT_ROOT)
  let appDir = null
  let autoBuilt = false
  if (options.appDir) {
    appDir = resolveExplicitAppDir(root, options.appDir)
  } else {
    appDir = resolveFreshAppDir(root)
    if (!appDir) {
      console.log('[verify-desktop-silent] 候选装配包缺失或已陈旧于源码，开始构建：pnpm run build:app:dev')
      const build = await runPnpm(root, ['run', 'build:app:dev'])
      if (build.code !== 0) throw new VerificationError(`pnpm run build:app:dev 失败（exit=${build.code}）`)
      autoBuilt = true
      appDir = resolveFreshAppDir(root) || newestValidAppDir(root)
    }
  }
  if (!appDir) {
    throw new VerificationError(`未找到可用装配包，且自动构建后仍未产出（候选：${STAGE_CANDIDATES.join(' | ')}）`)
  }
  if (!isFile(path.join(appDir, BACKEND_EXE))) {
    throw new VerificationError(`装配包缺少 backend sidecar：${path.join(appDir, BACKEND_EXE)}`)
  }

  const channel = detectChannel(appDir)
  console.log(`[verify-desktop-silent] channel=${channel} app=${appDir}${autoBuilt ? ' (auto-built)' : ''}`)
  const before = captureGitStatus(root)

  const eucliInst = process.platform === 'win32' ? 'eucli-inst.exe' : 'eucli-inst'
  const args = [
    'run',
    '--manifest', MANIFEST_PATH,
    '--var', `app_dir=${appDir}`,
    '--',
    process.execPath, SCRIPT_PATH, '--inner', '--app-dir', appDir,
  ]
  console.log(`[verify-desktop-silent] > ${eucliInst} ${args.join(' ')}`)
  const run = await runStreaming(eucliInst, args, { cwd: root })

  const result = findResult(run.stdoutLines, RESULT_MARKER)
  if (run.code !== 0) {
    throw new VerificationError(`eucli-inst run 失败（exit=${run.code}${run.signal ? ` signal=${run.signal}` : ''}）`)
  }
  if (!result) throw new VerificationError('内层验证未输出结构化结果')
  if (!result.ok) throw new VerificationError(`内层验证失败：${result.error || '未知错误'}`)

  const portClosed = await waitForPortClosed(result.cdpPort)
  if (!portClosed) throw new VerificationError(`CDP 端口未关闭：${result.cdpPort}`)
  const leases = listLeases()
  const released = assertLeaseReleased(leases, { leaseId: result.leaseId, instance: result.instance })
  if (result.appPid && isProcessAlive(result.appPid)) {
    throw new VerificationError(`桌面客户端进程仍在运行：pid=${result.appPid}`)
  }
  const after = captureGitStatus(root)
  if (after !== before) {
    throw new VerificationError(`Git 工作区在验证期间发生变化：\n${after}`)
  }

  console.log(`PASS | 进程树退出 | appPid=${result.appPid} backendPid=${result.backendPid}`)
  console.log(`PASS | CDP 端口关闭 | port=${result.cdpPort}`)
  console.log(`PASS | 租约释放 | lease=${result.leaseId} ledger=${released.length}`)
  console.log('PASS | 源码仓零污染 | git status 前后一致')
  console.log(`[verify-desktop-silent] ALL PASS | channel=${channel}`)
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-desktop-silent] 参数错误：${error.message}`)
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
    console.error(`[verify-desktop-silent] ${error instanceof Error ? error.message : String(error)}`)
    if (process.exitCode !== 1) process.exitCode = error instanceof VerificationError ? 1 : 2
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()
