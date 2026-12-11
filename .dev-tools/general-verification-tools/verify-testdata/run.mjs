#!/usr/bin/env node
/**
 * 测试数据验证原子：生成器自检 + 真实 eucli-inst 租约实机核验 + 故障样本负向核验。
 * 全程启用 CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1，绝不读写宿主机系统剪贴板。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--skip-build] [--help]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { BackendBinaryError, ensureBackendBinary } from '../lib/backend-binary.mjs'
import { assertRepoRoot, captureGitStatus } from '../lib/runtime.mjs'
import { VerificationError } from './lib/errors.mjs'
import { runFaultChecks } from './lib/fault-checks.mjs'
import { runGeneratorChecks } from './lib/generator-checks.mjs'
import { runLeaseVerification } from './lib/lease-verification.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const RESULT_MARKER = '[verify-testdata] RESULT '

// 在进程入口即固定隔离开关：生成器、backend-rs 子进程与 eucli-inst 托管进程全部继承。
process.env.CLIPBOARD_HISTORY_DISABLE_OS_MONITOR = '1'

const USAGE = `用法：node run.mjs [选项]

选项：
  --skip-build  backend-rs 可执行文件缺失或源码更新时不自动构建，直接失败
  -h, --help    显示本帮助

流程：
  1. 在系统临时目录调用 eucli-testdata，核验同种子确定性、追加防重、安全重置与非法目标拒绝；
  2. 申请真实 eucli-inst 命名租约，先灌入 showcase 数据再拉起 backend-rs + Vite，
     用 WebSocket API 与无头浏览器核验后台/界面的固化条目录入、多级收藏夹与图片服务；
  3. 在独立子进程中用真实 backend-rs 核验 future-version / corrupt-state 的明确拒绝或容错，
     并要求冻结样本零改写；
  4. 硬核验租约释放、端口关闭、临时目录清理与源码仓零污染。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

/** 解析命令行参数；未知参数快速失败。 */
export function parseArgs(argv) {
  const options = { skipBuild: false, help: false }
  for (const token of argv) {
    if (token === '--skip-build') {
      options.skipBuild = true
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

function log(message) {
  console.log(`[verify-testdata] ${message}`)
}

function printChecks(checks) {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name}${check.detail ? ` | ${check.detail}` : ''}`)
  }
}

function printResult(payload) {
  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(payload)}\n`)
}

async function ensureBackend(root, options) {
  try {
    return await ensureBackendBinary(root, { skipBuild: options.skipBuild, log })
  } catch (error) {
    if (error instanceof BackendBinaryError) throw new VerificationError(error.message)
    throw error
  }
}

async function removeTempDir(tempRoot) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      // 浏览器或文件句柄尚未释放，稍后重试。
    }
    if (!fs.existsSync(tempRoot)) return true
    await delay(150)
  }
  return !fs.existsSync(tempRoot)
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-testdata] 参数错误：${error.message}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }

  const startedAt = Date.now()
  let root
  let beforeGit
  try {
    root = assertRepoRoot(DEFAULT_ROOT)
    beforeGit = captureGitStatus(root)
  } catch (error) {
    console.error(`[verify-testdata] 环境错误：${error.message}`)
    process.exitCode = 2
    return
  }
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-testdata-'))
  const summary = { generator: null, faults: null, lease: null }
  let failure = null

  try {
    const backendBin = await ensureBackend(root, options)
    log(`backend=${backendBin}`)

    summary.generator = runGeneratorChecks({ tempRoot, repoRoot: root, log })
    printChecks(summary.generator.checks)
    log('生成器自检全部通过')

    summary.faults = await runFaultChecks({ tempRoot, backendBin, log })
    printChecks(summary.faults.checks)
    log('故障样本核验全部通过')

    summary.lease = await runLeaseVerification({
      repoRoot: root,
      backendBin,
      showcaseDir: summary.generator.showcaseDir,
      log,
    })
    printChecks(summary.lease.checks)
    log('租约实机核验全部通过')

    const afterGit = captureGitStatus(root)
    if (afterGit !== beforeGit) {
      throw new VerificationError(`Git 工作区在验证期间发生变化：\n${afterGit}`)
    }
  } catch (error) {
    failure = error instanceof Error ? error : new VerificationError(String(error))
  }

  if (!(await removeTempDir(tempRoot))) {
    failure = failure || new VerificationError(`临时目录未清理：${tempRoot}`)
  } else {
    log(`临时目录已清理：${tempRoot}`)
  }

  const payload = {
    ok: failure === null,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    generator: summary.generator
      ? {
        showcaseDir: summary.generator.showcaseDir,
        checks: summary.generator.checks.length,
      }
      : null,
    faults: summary.faults ? { digest: summary.faults.digest, cases: summary.faults.cases } : null,
    lease: summary.lease
      ? {
        leaseId: summary.lease.leaseId,
        instance: summary.lease.instance,
        webPort: summary.lease.webPort,
        evidenceDir: summary.lease.evidenceDir,
        reportPath: summary.lease.reportPath,
        historyCount: summary.lease.historyCount,
      }
      : null,
    error: failure ? failure.message : null,
  }

  if (failure) {
    console.error(`[verify-testdata] FAIL | ${failure.message}`)
    printResult(payload)
    if (process.exitCode !== 1) process.exitCode = 1
    return
  }

  console.log('PASS | 端口关闭 | 租约释放 | 临时目录清理 | 源码仓零污染')
  log(`ALL PASS | duration=${Date.now() - startedAt}ms report=${summary.lease?.reportPath || '(none)'}`)
  printResult(payload)
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()
