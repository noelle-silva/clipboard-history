#!/usr/bin/env node
/**
 * 完整静默实机档托管进程：把装配好的桌面客户端复制到隔离临时目录，
 * 写入指向隔离数据目录的 launch.local.json，并以初始隐藏窗口的宿主参数静默启动。
 * 纯 Node ESM，零第三方依赖。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SCRIPT_DIR, '..')
const APP_EXE = 'clipboard-history-app.exe'
const BACKEND_EXE = 'clipboard-history-backend.exe'
const LAUNCH_CONFIG_FILE = 'launch.local.json'
const DEFAULT_STAGE_CANDIDATES = [
  path.join(ROOT, 'dist-app', 'v5-windows', 'package'),
  path.join(ROOT, 'dist-app', 'v5-windows-dev', 'package'),
]

const USAGE = `用法：node scripts/launch-desktop-silent.mjs [选项]

选项：
  --app-dir <dir>  装配包目录（可以是 package 本体或其上一级 stage 目录）
  -h, --help       显示本帮助

环境变量（由 launch/eucli-inst-desktop.toml 注入）：
  CLIPBOARD_HISTORY_DESKTOP_DATA_DIR       隔离数据目录
  CLIPBOARD_HISTORY_DESKTOP_TEMP_DIR       隔离临时目录（应用副本落点）
  CLIPBOARD_HISTORY_DESKTOP_USER_DATA_DIR  隔离用户数据目录（AppData / 单实例状态）
  CLIPBOARD_HISTORY_DESKTOP_CDP_PORT       WebView2 CDP 端口
  CLIPBOARD_HISTORY_DESKTOP_INSTANCE       单实例名
  CLIPBOARD_HISTORY_DESKTOP_APP_DIR        装配包目录（可被 --app-dir 覆盖）`

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function parseArgs(argv) {
  const options = { appDir: '', help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    if (token === '--app-dir') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error('--app-dir 缺少取值')
      options.appDir = value
      index += 1
      continue
    }
    throw new Error(`未知参数：${token}`)
  }
  return options
}

/**
 * 规范化装配目录：允许传入 package 本体或它的上一级 stage 目录。
 */
export function normalizeAppDir(candidate) {
  const resolved = path.resolve(ROOT, candidate)
  const nested = path.join(resolved, 'package')
  if (isFile(path.join(nested, APP_EXE))) return nested
  if (isFile(path.join(resolved, APP_EXE))) return resolved
  return null
}

export function resolveAppDir(explicit = '') {
  const candidates = [explicit, process.env.CLIPBOARD_HISTORY_DESKTOP_APP_DIR, ...DEFAULT_STAGE_CANDIDATES]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  for (const candidate of candidates) {
    const appDir = normalizeAppDir(candidate)
    if (appDir) {
      if (!isFile(path.join(appDir, BACKEND_EXE))) {
        throw new Error(`装配目录缺少 sidecar：${path.join(appDir, BACKEND_EXE)}`)
      }
      return appDir
    }
  }
  throw new Error(`未找到桌面装配包（${APP_EXE}），候选：${candidates.join(' | ') || '(空)'}`)
}

function requiredEnv(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`缺少环境变量 ${name}（应由 launch/eucli-inst-desktop.toml 注入）`)
  return value
}

function requiredDir(name) {
  const dir = path.resolve(requiredEnv(name))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function resolvePort() {
  const raw = requiredEnv('CLIPBOARD_HISTORY_DESKTOP_CDP_PORT')
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CDP 端口不合法：${raw}`)
  return port
}

function sanitizeInstance(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
  return cleaned || `clipboard-history-${process.pid}`
}

function withCdpPort(existing, port) {
  const stripped = String(existing || '')
    .split(/\s+/)
    .filter((token) => token && !token.startsWith('--remote-debugging-port='))
  stripped.push(`--remote-debugging-port=${port}`)
  return stripped.join(' ')
}

function forwardLines(stream, prefix) {
  let buffered = ''
  const flush = (line) => {
    const text = line.trimEnd()
    if (text) process.stdout.write(`${prefix} ${text}\n`)
  }
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    buffered += chunk
    const lines = buffered.split(/\r?\n/)
    buffered = lines.pop() ?? ''
    for (const line of lines) flush(line)
  })
  stream.on('end', () => {
    if (buffered) flush(buffered)
    buffered = ''
  })
}

function terminateProcessTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // 进程已退出。
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(USAGE)
    return
  }

  const appDir = resolveAppDir(options.appDir)
  const dataDir = requiredDir('CLIPBOARD_HISTORY_DESKTOP_DATA_DIR')
  const tempDir = requiredDir('CLIPBOARD_HISTORY_DESKTOP_TEMP_DIR')
  const userDataDir = requiredDir('CLIPBOARD_HISTORY_DESKTOP_USER_DATA_DIR')
  const cdpPort = resolvePort()
  const instance = sanitizeInstance(requiredEnv('CLIPBOARD_HISTORY_DESKTOP_INSTANCE'))

  const appCopyDir = path.join(tempDir, 'desktop-app')
  fs.rmSync(appCopyDir, { recursive: true, force: true })
  fs.cpSync(appDir, appCopyDir, { recursive: true })

  const launchConfig = { instance, dataDir }
  fs.writeFileSync(path.join(appCopyDir, LAUNCH_CONFIG_FILE), `${JSON.stringify(launchConfig, null, 2)}\n`, 'utf8')

  const localAppData = path.join(userDataDir, 'AppData', 'Local')
  const roamingAppData = path.join(userDataDir, 'AppData', 'Roaming')
  const processTemp = path.join(tempDir, 'tmp')
  for (const dir of [localAppData, roamingAppData, processTemp]) fs.mkdirSync(dir, { recursive: true })

  const childEnv = {
    ...process.env,
    LOCALAPPDATA: localAppData,
    APPDATA: roamingAppData,
    TEMP: processTemp,
    TMP: processTemp,
    CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: withCdpPort(process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, cdpPort),
  }

  let stopping = false
  const child = spawn(path.join(appCopyDir, APP_EXE), ['--fw-action', 'hide'], {
    cwd: appCopyDir,
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  forwardLines(child.stdout, '[desktop]')
  forwardLines(child.stderr, '[desktop:err]')

  const stop = () => {
    if (stopping) return
    stopping = true
    terminateProcessTree(child.pid)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  process.stdout.write(`[launch-desktop-silent] started pid=${child.pid ?? 'null'} app=${appCopyDir} data=${dataDir} cdp=${cdpPort}\n`)

  const exit = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  if (stopping) return
  if (exit.code !== 0) {
    throw new Error(`桌面客户端退出异常（code=${exit.code ?? 'null'} signal=${exit.signal ?? 'null'}）`)
  }
}

main().catch((error) => {
  process.stderr.write(`[launch-desktop-silent] ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
