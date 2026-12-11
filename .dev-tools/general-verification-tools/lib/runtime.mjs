// 验证原子共享运行时：仓库校验、Git 快照、流式子进程、结果行解析与证据写入。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

export function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

/**
 * 校验目标目录确为本仓库根：fw-app.json 形状合法且存在 package.json。
 */
export function assertRepoRoot(root) {
  const resolvedRoot = path.resolve(root)
  if (!isDirectory(resolvedRoot)) throw new Error(`仓库根目录不存在：${resolvedRoot}`)
  const appManifestPath = path.join(resolvedRoot, 'fw-app.json')
  if (!isFile(appManifestPath)) throw new Error(`缺少 fw-app.json：${resolvedRoot}`)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(appManifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`fw-app.json 不是合法 JSON：${error.message}`)
  }
  if (manifest?.type !== 'desktop-app') throw new Error('fw-app.json 的 type 必须为 desktop-app')
  if (!isFile(path.join(resolvedRoot, 'package.json'))) throw new Error(`缺少 package.json：${resolvedRoot}`)
  return resolvedRoot
}

/**
 * 快照 Git 工作区状态（含未跟踪文件），用于运行前后零污染比对。
 */
export function captureGitStatus(root) {
  const result = spawnSync('git', ['status', '--porcelain=v1', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`git status 失败：${(result.stderr || '').trim()}`)
  return String(result.stdout || '')
}

export function resolveHostTriple() {
  const result = spawnSync('rustc', ['-vV'], { encoding: 'utf8' })
  if (result.error) return null
  if (result.status !== 0) return null
  const match = /^host:\s*(\S+)$/m.exec(String(result.stdout || ''))
  return match ? match[1] : null
}

function quoteCmdArg(value) {
  if (value === '') return '""'
  if (!/[\s"^&|<>()%!]/.test(value)) return value
  return `"${value.replaceAll('"', '""')}"`
}

// Windows 下 pnpm 是 .cmd 脚本，必须经由 cmd.exe 解释执行。
export function resolveSpawnSpec(command, args) {
  if (process.platform === 'win32' && command === 'pnpm') {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', ['pnpm.cmd', ...args].map(quoteCmdArg).join(' ')],
    }
  }
  return { command, args }
}

/**
 * 流式执行子进程：逐行转发输出到终端，并收集 stdout 行供结果解析。
 */
export function runStreaming(command, args, {
  cwd,
  env = process.env,
  onStdoutLine = null,
  timeoutMs = 0,
} = {}) {
  const spec = resolveSpawnSpec(command, args)
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdoutLines = []
    let stdoutBuffer = ''
    let stderrBuffer = ''
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        try {
          child.kill()
        } catch {
          // 进程已退出。
        }
      }, timeoutMs)
      : null

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk
      const lines = stdoutBuffer.split(/\r?\n/)
      stdoutBuffer = lines.pop() ?? ''
      for (const line of lines) {
        stdoutLines.push(line)
        process.stdout.write(`${line}\n`)
        if (onStdoutLine) onStdoutLine(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk
      const lines = stderrBuffer.split(/\r?\n/)
      stderrBuffer = lines.pop() ?? ''
      for (const line of lines) process.stderr.write(`${line}\n`)
    })
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code, signal) => {
      if (timer) clearTimeout(timer)
      if (stdoutBuffer) {
        stdoutLines.push(stdoutBuffer)
        process.stdout.write(`${stdoutBuffer}\n`)
      }
      if (stderrBuffer) process.stderr.write(`${stderrBuffer}\n`)
      resolve({ code, signal, stdoutLines })
    })
  })
}

/**
 * 在仓库根运行 pnpm 命令。
 */
export function runPnpm(root, args, options = {}) {
  return runStreaming('pnpm', args, { cwd: root, ...options })
}

/**
 * 从输出行中提取最后一条带标记的结构化结果。
 */
export function findResult(lines, marker) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line.startsWith(marker)) continue
    try {
      return JSON.parse(line.slice(marker.length))
    } catch {
      return null
    }
  }
  return null
}

/**
 * 写入结构化证据报告；目录不存在时自动创建。
 */
export function writeReport(directory, fileName, payload) {
  fs.mkdirSync(directory, { recursive: true })
  const reportPath = path.join(directory, fileName)
  fs.writeFileSync(reportPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return reportPath
}

export function formatDuration(startedAt) {
  return `${Date.now() - startedAt}ms`
}

/**
 * 解析 `eucli-inst ls --json`，返回租约数组。
 */
export function listLeases() {
  const result = spawnSync(process.platform === 'win32' ? 'eucli-inst.exe' : 'eucli-inst', ['ls', '--json'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`eucli-inst ls 失败（exit=${result.status}）：${(result.stderr || '').trim()}`)
  let payload
  try {
    payload = JSON.parse(String(result.stdout || ''))
  } catch (error) {
    throw new Error(`eucli-inst ls 输出不是合法 JSON：${error.message}`)
  }
  if (!payload?.ok) throw new Error(`eucli-inst ls 未返回成功：${JSON.stringify(payload?.error || payload)}`)
  return Array.isArray(payload.data) ? payload.data : []
}

const ACTIVE_LEASE_STATES = new Set(['starting', 'running', 'ready', 'active'])

/**
 * 确认指定租约已不再活跃：账本里要么没有该租约，要么已进入终态。
 */
export function assertLeaseReleased(leases, { leaseId, instance }) {
  const matches = leases.filter((lease) => lease.leaseId === leaseId || (instance && lease.instance === instance))
  const active = matches.filter((lease) => ACTIVE_LEASE_STATES.has(String(lease.state || '')))
  if (active.length) {
    throw new Error(`残留活跃租约：${active.map((lease) => `${lease.leaseId}(${lease.state})`).join(', ')}`)
  }
  return matches
}
