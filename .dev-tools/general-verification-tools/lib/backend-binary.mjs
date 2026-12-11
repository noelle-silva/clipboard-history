// backend-rs 可执行文件定位：缺少时按需构建，源码晚于二进制时自动重建，避免沿用过旧 sidecar。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import { isFile, resolveHostTriple, runPnpm } from './runtime.mjs'

const BACKEND_EXE_BASE = 'clipboard-history-backend'
const BACKEND_MANIFEST = 'backend-rs/Cargo.toml'
const BACKEND_SOURCE_DIR = 'backend-rs/src'

export class BackendBinaryError extends Error {}

function executableSuffix() {
  return process.platform === 'win32' ? '.exe' : ''
}

function findBackendCandidates(root) {
  const binariesDir = path.join(root, 'src-tauri', 'binaries')
  if (!fs.existsSync(binariesDir)) return []
  const suffix = executableSuffix()
  return fs
    .readdirSync(binariesDir)
    .filter((name) => name.startsWith(`${BACKEND_EXE_BASE}-`) && name.endsWith(suffix) && !name.startsWith(`${BACKEND_EXE_BASE}-.sea`))
    .map((name) => path.join(binariesDir, name))
    .filter(isFile)
}

/**
 * 源码侧最新修改时间：backend-rs/src 全量文件与 Cargo.toml。
 */
function latestSourceMtimeMs(root) {
  let latest = 0
  const stack = [path.join(root, BACKEND_MANIFEST), path.join(root, BACKEND_SOURCE_DIR)]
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

function isBinaryStale(root, binaryPath) {
  let stat
  try {
    stat = fs.statSync(binaryPath)
  } catch {
    return true
  }
  return latestSourceMtimeMs(root) > stat.mtimeMs
}

/**
 * 解析并确保 backend-rs 可执行文件可用。
 * 语义：显式环境变量优先；已有二进制且在 --skip-build 下直接复用；未跳过构建时，
 * 缺失或源码更新则自动执行 pnpm run build:backend。
 */
export async function ensureBackendBinary(root, { skipBuild = false, env = process.env, log = () => {} } = {}) {
  const explicit = String(env.CLIPBOARD_HISTORY_BACKEND_BIN || '').trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (!isFile(resolved)) throw new BackendBinaryError(`CLIPBOARD_HISTORY_BACKEND_BIN 指向的文件不存在：${resolved}`)
    return resolved
  }

  const pick = () => {
    const tuple = resolveHostTriple()
    if (tuple) {
      const candidate = path.join(root, 'src-tauri', 'binaries', `${BACKEND_EXE_BASE}-${tuple}${executableSuffix()}`)
      if (isFile(candidate)) return candidate
    }
    const candidates = findBackendCandidates(root)
    if (candidates.length === 1) return candidates[0]
    if (candidates.length > 1) {
      throw new BackendBinaryError(`src-tauri/binaries 存在多个 backend 候选：${candidates.join(', ')}`)
    }
    return null
  }

  const existing = pick()
  if (existing && skipBuild) return existing
  if (existing && !isBinaryStale(root, existing)) return existing
  if (!existing && skipBuild) throw new BackendBinaryError('backend-rs 可执行文件缺失，且已指定 --skip-build')

  log(existing ? `backend-rs 源码晚于二进制，开始重建：pnpm run build:backend` : 'backend-rs 可执行文件缺失，开始构建：pnpm run build:backend')
  const build = await runPnpm(root, ['run', 'build:backend'])
  if (build.code !== 0) throw new BackendBinaryError(`pnpm run build:backend 失败（exit=${build.code}）`)
  const built = pick()
  if (!built) throw new BackendBinaryError('构建完成但仍未找到 backend-rs 可执行文件')
  return built
}
