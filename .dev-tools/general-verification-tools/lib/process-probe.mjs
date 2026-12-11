// Windows 进程与窗口探测：枚举 Win32 进程树、检查可见顶层窗口、探活端口。
// 纯 Node ESM，零第三方依赖；仅调用系统自带 Windows PowerShell。
import net from 'node:net'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const POWERSHELL = 'powershell.exe'
const MAX_BUFFER_BYTES = 64 * 1024 * 1024

function runPowerShell(script, { env = {}, timeoutMs = 30_000 } = {}) {
  if (process.platform !== 'win32') throw new Error('进程与窗口探测仅支持 Windows')
  const result = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '-'], {
    input: script,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: MAX_BUFFER_BYTES,
    timeout: timeoutMs,
    env: { ...process.env, ...env },
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`PowerShell 探测失败（exit=${result.status}）：${String(result.stderr || '').trim()}`)
  }
  return String(result.stdout || '').trim()
}

function parseJsonList(text) {
  if (!text) return []
  const parsed = JSON.parse(text)
  if (parsed === null || parsed === undefined) return []
  return Array.isArray(parsed) ? parsed : [parsed]
}

/**
 * 枚举当前全部进程（进程号、父进程号、名称、可执行路径）。
 */
export function listProcesses() {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$items = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath)',
    'ConvertTo-Json -InputObject $items -Compress -Depth 3',
  ].join('\n')
  return parseJsonList(runPowerShell(script)).map((item) => ({
    pid: Number(item.ProcessId) || 0,
    parentPid: Number(item.ParentProcessId) || 0,
    name: String(item.Name || ''),
    executablePath: String(item.ExecutablePath || ''),
  }))
}

export function normalizeForCompare(value) {
  return String(value || '').replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
}

export function isPathInside(candidate, root) {
  const normalizedCandidate = normalizeForCompare(candidate)
  const normalizedRoot = normalizeForCompare(root)
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}\\`)
}

/**
 * 收集指定进程的全部后代（含自身）。
 */
export function collectProcessTree(processes, rootPid) {
  const byParent = new Map()
  for (const item of processes) {
    let children = byParent.get(item.parentPid)
    if (!children) {
      children = []
      byParent.set(item.parentPid, children)
    }
    children.push(item)
  }
  const collected = []
  const queue = processes.filter((item) => item.pid === rootPid)
  while (queue.length) {
    const current = queue.shift()
    collected.push(current)
    for (const child of byParent.get(current.pid) || []) queue.push(child)
  }
  return collected
}

/**
 * 等待隔离目录下出现指定名称的进程。
 */
export async function waitForProcessByExecutable({
  executableRoot,
  executableName,
  timeoutMs = 30_000,
  intervalMs = 150,
} = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const processes = listProcesses()
    const match = processes.find(
      (item) => item.name.toLowerCase() === executableName.toLowerCase()
        && item.executablePath
        && isPathInside(item.executablePath, executableRoot),
    )
    if (match) return { process: match, processes }
    await delay(intervalMs)
  }
  throw new Error(`等待进程超时：${executableName}（隔离目录 ${executableRoot}）`)
}

function windowProbeScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$targetPids = @()',
    'if ($env:VERIFY_WINDOW_PIDS) {',
    '  foreach ($item in $env:VERIFY_WINDOW_PIDS.Split(",")) {',
    '    if ($item.Trim()) { $targetPids += [uint32]$item.Trim() }',
    '  }',
    '}',
    "$source = @'",
    'using System;',
    'using System.Collections.Generic;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public static class WindowProbe {',
    '  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);',
    '  public static List<string> VisibleWindows(HashSet<uint> pids) {',
    '    var results = new List<string>();',
    '    EnumWindows((hWnd, lParam) => {',
    '      if (!IsWindowVisible(hWnd)) return true;',
    '      uint pid;',
    '      GetWindowThreadProcessId(hWnd, out pid);',
    '      if (!pids.Contains(pid)) return true;',
    '      var text = new StringBuilder(512);',
    '      GetWindowText(hWnd, text, text.Capacity);',
    '      results.Add(pid.ToString() + "|" + text.ToString());',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return results;',
    '  }',
    '}',
    "'@",
    'Add-Type -TypeDefinition $source -Language CSharp',
    '$pids = New-Object System.Collections.Generic.HashSet[uint32]',
    'foreach ($targetPid in $targetPids) { [void]$pids.Add([uint32]$targetPid) }',
    '$results = @([WindowProbe]::VisibleWindows($pids))',
    'ConvertTo-Json -InputObject $results -Compress',
  ].join('\n')
}

/**
 * 返回给定进程集合中仍然可见的顶层窗口。
 */
export function visibleWindowsForPids(pids) {
  const targets = [...new Set(pids.map((pid) => Number(pid)).filter((pid) => Number.isInteger(pid) && pid > 0))]
  if (targets.length === 0) return []
  const output = runPowerShell(windowProbeScript(), { env: { VERIFY_WINDOW_PIDS: targets.join(',') } })
  const entries = parseJsonList(output)
  return entries.map((entry) => {
    const text = String(entry)
    const separator = text.indexOf('|')
    return separator === -1
      ? { pid: 0, title: text }
      : { pid: Number(text.slice(0, separator)) || 0, title: text.slice(separator + 1) }
  })
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 结束一棵本进程树创建的子进程树：Windows 用 taskkill /T，POSIX 用进程组信号。
 * 仅用于回收验证工具自己拉起的临时进程，不触碰其他进程。
 */
export function terminateProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return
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

/**
 * 判断端口当前是否仍有监听（连得上即为未关闭）。
 */
export function isPortOpen(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = (open) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.setTimeout(timeoutMs, () => finish(false))
  })
}

export async function waitForPortClosed(port, { timeoutMs = 10_000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return true
    await delay(intervalMs)
  }
  return !(await isPortOpen(port))
}
