// 故障样本核验：把冻结样本复制到独立目录，逐个以真实 backend-rs 子进程验证
// 明确容错/拒绝语义，并确认原始样本逐字节未被改写。
// 纯 Node ESM，零第三方依赖。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { FAULT_CASES } from '../../../eucli-testdata/lib/fixtures.mjs'
import { digestTree } from '../../../eucli-testdata/lib/fs-utils.mjs'
import { terminateProcessTree } from '../../lib/process-probe.mjs'
import { VerificationError } from './errors.mjs'
import { BackendRpcClient } from './rpc.mjs'

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url))
const GENERATOR_CLI = path.resolve(LIB_DIR, '..', '..', '..', 'eucli-testdata', 'cli.mjs')
const READY_TIMEOUT_MS = 15_000
const EXIT_TIMEOUT_MS = 5_000

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function findReadyPayload(stdoutText) {
  for (const line of stdoutText.split(/\r?\n/)) {
    if (!line.trim()) continue
    let payload
    try {
      payload = JSON.parse(line)
    } catch {
      continue
    }
    if (payload?.type !== 'ready') continue
    const ipc = payload.ipc
    if (!ipc || !/^ws:\/\/127\.0\.0\.1:\d+$/.test(String(ipc.url || ''))) continue
    if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(String(ipc.imageBaseUrl || ''))) continue
    return { url: String(ipc.url), imageBaseUrl: String(ipc.imageBaseUrl) }
  }
  return null
}

function startBackend({ binary, dataDir, token }) {
  const child = spawn(binary, [], {
    cwd: path.dirname(binary),
    env: {
      ...process.env,
      FW_APP_DATA_DIR: dataDir,
      FW_APP_SESSION_TOKEN: token,
      CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const state = {
    child,
    stdout: '',
    stderr: '',
    exited: false,
    exitCode: null,
    signal: null,
  }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    state.stdout += chunk
  })
  child.stderr.on('data', (chunk) => {
    state.stderr += chunk
  })
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      state.exited = true
      state.exitCode = code
      state.signal = signal
      resolve({ code, signal })
    })
  })
  return { state, exitPromise }
}

async function waitForOutcome(started, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (started.state.exited) return { kind: 'exit' }
    const ready = findReadyPayload(started.state.stdout)
    if (ready) return { kind: 'ready', ready }
    await delay(80)
  }
  return { kind: 'timeout' }
}

async function stopBackend(started) {
  if (!started.state.exited) {
    terminateProcessTree(started.state.child.pid)
    await Promise.race([started.exitPromise, delay(EXIT_TIMEOUT_MS)])
  }
}

async function runBackendCase({ binary, caseDir }) {
  const token = `verify-testdata-${process.pid}-${crypto.randomBytes(16).toString('hex')}`
  const started = startBackend({ binary, dataDir: caseDir, token })
  let snapshot = null
  try {
    const outcome = await waitForOutcome(started, READY_TIMEOUT_MS)
    if (outcome.kind === 'ready') {
      const rpc = await BackendRpcClient.connect(outcome.ready.url, token)
      try {
        snapshot = await rpc.request('clipboardHistory.state.load')
      } finally {
        rpc.close()
      }
    }
    return {
      kind: outcome.kind,
      ready: outcome.ready || null,
      snapshot,
      stdout: started.state.stdout,
      stderr: started.state.stderr,
      exitCode: started.state.exitCode,
    }
  } finally {
    await stopBackend(started)
  }
}

/**
 * 纯函数：按样本期望判定一次后台运行结果。
 * 抛出的错误信息直接作为验证失败原因。
 */
export function evaluateFaultOutcome(caseDef, outcome) {
  if (caseDef.expect === 'reject') {
    if (outcome.kind === 'ready') {
      throw new VerificationError(`故障样本 ${caseDef.id} 被错误接受（后台成功启动）`)
    }
    if (outcome.kind === 'timeout') {
      throw new VerificationError(`故障样本 ${caseDef.id} 在超时内未给出明确拒绝：${outcome.stderr.slice(-800)}`)
    }
    if (outcome.exitCode === 0) {
      throw new VerificationError(`故障样本 ${caseDef.id} 以退出码 0 结束，未体现明确拒绝`)
    }
    if (!outcome.stderr.includes(caseDef.errorPattern)) {
      throw new VerificationError(
        `故障样本 ${caseDef.id} 缺少预期错误信息「${caseDef.errorPattern}」：${outcome.stderr.slice(-800)}`,
      )
    }
    return { outcome: 'reject', errorPattern: caseDef.errorPattern, exitCode: outcome.exitCode }
  }

  if (outcome.kind !== 'ready') {
    throw new VerificationError(
      `容错样本 ${caseDef.id} 未能启动（kind=${outcome.kind}）：${outcome.stderr.slice(-800)}`,
    )
  }
  verifySnapshotExpectations(caseDef.id, caseDef.expectations || {}, outcome.snapshot)
  return { outcome: 'ready', checks: Object.keys(caseDef.expectations || {}) }
}

function verifySnapshotExpectations(caseId, expectations, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new VerificationError(`容错样本 ${caseId} 未返回后台快照`)
  }
  const history = Array.isArray(snapshot.history) ? snapshot.history : []
  if (expectations.historyEmpty && history.length !== 0) {
    throw new VerificationError(`容错样本 ${caseId} 的历史应为空，实际 ${history.length} 条`)
  }
  for (const expected of expectations.historyContents || []) {
    if (!history.some((item) => String(item.content || '').includes(expected))) {
      throw new VerificationError(`容错样本 ${caseId} 的历史缺少预期内容：${expected}`)
    }
  }
  if (expectations.collectionsOnlyRoot) {
    const nodes = snapshot.collections?.nodes || {}
    const ids = Object.keys(nodes)
    if (ids.length !== 1 || nodes[ids[0]]?.type !== 'folder') {
      throw new VerificationError(`容错样本 ${caseId} 的收藏结构应回退为单根收藏夹，实际节点数 ${ids.length}`)
    }
  }
}

function verifyRewrittenFiles(caseId, caseDir, expectations) {
  if (expectations.metaRewritten) {
    const meta = readJson(path.join(caseDir, '_meta.json'))
    if (meta.schemaVersion !== 1 || meta.dataVersion !== 2) {
      throw new VerificationError(`容错样本 ${caseId} 的元数据未被重写为当前版本：${JSON.stringify(meta)}`)
    }
  }
  if (expectations.historyRewritten) {
    const history = readJson(path.join(caseDir, 'history.json'))
    if (!Array.isArray(history) || history.length !== 0) {
      throw new VerificationError(`容错样本 ${caseId} 的历史文件未被重写为空数组`)
    }
  }
}

/**
 * 生成 faults 预设、逐个复制样本执行后台核验，并要求原始样本目录摘要前后一致。
 */
export async function runFaultChecks({ tempRoot, backendBin, log = () => {} }) {
  const checks = []
  const faultsRoot = path.join(tempRoot, 'faults')
  const generated = spawnSync(
    process.execPath,
    [GENERATOR_CLI, 'generate', '--out', faultsRoot, '--preset', 'faults', '--json'],
    {
      cwd: tempRoot,
      encoding: 'utf8',
      env: { ...process.env, CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1' },
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  if (generated.error) throw generated.error
  if (generated.status !== 0) {
    throw new VerificationError(`生成 faults 预设失败（exit=${generated.status}）：${generated.stderr}`)
  }
  const beforeDigest = digestTree(faultsRoot).digest

  const cases = []
  for (const caseDef of FAULT_CASES) {
    log(`故障样本：${caseDef.id}（${caseDef.description}）`)
    const sourceDir = path.join(faultsRoot, ...caseDef.relativeDir.split('/'))
    if (!fs.existsSync(sourceDir)) throw new VerificationError(`故障样本缺失：${caseDef.relativeDir}`)
    const caseDir = path.join(tempRoot, 'fault-runs', caseDef.id)
    fs.cpSync(sourceDir, caseDir, { recursive: true })
    const outcome = await runBackendCase({ binary: backendBin, caseDir })
    const verdict = evaluateFaultOutcome(caseDef, outcome)
    if (caseDef.expect === 'ready') {
      verifyRewrittenFiles(caseDef.id, caseDir, caseDef.expectations || {})
    }
    cases.push({ id: caseDef.id, relativeDir: caseDef.relativeDir, expect: caseDef.expect, ...verdict })
    checks.push({
      name: `${caseDef.id}：${caseDef.expect === 'reject' ? '明确拒绝' : '明确容错'}`,
      ok: true,
      detail: verdict.errorPattern || `checks=${(verdict.checks || []).join(',') || '-'}`,
    })
  }

  const afterDigest = digestTree(faultsRoot).digest
  if (beforeDigest !== afterDigest) {
    throw new VerificationError('故障样本目录在核验期间被改写（应只在副本上运行）')
  }
  checks.push({ name: '冻结故障样本零改写', ok: true, detail: afterDigest })

  return { checks, cases, digest: afterDigest }
}
