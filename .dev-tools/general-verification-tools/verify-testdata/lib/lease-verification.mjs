// 租约实机核验：经真实 eucli-inst 申请命名租约，先灌入 showcase 数据，再拉起进程树，
// 完成后停止实例、释放租约并硬核验端口关闭、账本零残留与保护报告干净。
// 纯 Node ESM，零第三方依赖。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { waitForPortClosed } from '../../lib/process-probe.mjs'
import { listLeases } from '../../lib/runtime.mjs'
import { digestTree } from '../../../eucli-testdata/lib/fs-utils.mjs'
import { VerificationError } from './errors.mjs'
import { verifyShowcaseInLease } from './showcase-verification.mjs'

const MANIFEST_PATH = 'launch/eucli-inst.toml'

function eucliInstBin() {
  return process.platform === 'win32' ? 'eucli-inst.exe' : 'eucli-inst'
}

function parseEnvelope(result, label) {
  let payload = null
  try {
    payload = JSON.parse(String(result.stdout || '').trim())
  } catch {
    // 下方按失败处理。
  }
  if (result.status !== 0 || !payload?.ok) {
    const message = payload?.error?.message || payload?.error?.code || String(result.stderr || '').trim() || `exit=${result.status}`
    const error = new VerificationError(`eucli-inst ${label} 失败：${message}`)
    error.notFound = payload?.error?.code === 'NOT_FOUND'
    throw error
  }
  return payload.data
}

function runEucliInst(args, { repoRoot, label }) {
  const result = spawnSync(eucliInstBin(), args, {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1' },
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) throw result.error
  return parseEnvelope(result, label)
}

function leaseArgs(commandParts, leaseName, repoRoot, backendBin) {
  const args = [...commandParts, '--name', leaseName, '--repo', repoRoot, '--manifest', MANIFEST_PATH]
  if (backendBin) args.push('--var', `backend_bin=${backendBin}`)
  args.push('--json')
  return args
}

function assertLeaseRecord(record, label) {
  if (!record?.leaseId || !record?.instance || !record?.dirs?.data || !record?.dirs?.temp || !record?.dirs?.evidence) {
    throw new VerificationError(`${label} 返回的租约记录不完整：${JSON.stringify(record)}`)
  }
  if (!Number.isInteger(record.ports?.web)) {
    throw new VerificationError(`${label} 未分配 web 端口：${JSON.stringify(record.ports)}`)
  }
  return record
}

function copyShowcaseIntoData(showcaseDir, dataDir) {
  const existing = fs.readdirSync(dataDir)
  if (existing.length > 0) {
    throw new VerificationError(`租约 data 目录应为空，实际包含：${existing.join(', ')}`)
  }
  for (const entry of fs.readdirSync(showcaseDir, { withFileTypes: true })) {
    fs.cpSync(path.join(showcaseDir, entry.name), path.join(dataDir, entry.name), { recursive: true })
  }
  const sourceDigest = digestTree(showcaseDir).digest
  const targetDigest = digestTree(dataDir).digest
  if (sourceDigest !== targetDigest) {
    throw new VerificationError('showcase 数据灌入租约 data 目录后摘要不一致')
  }
  return targetDigest
}

function uniqueLeaseName() {
  return `verify-testdata-${process.pid.toString(36)}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
}

function assertNoResidualLease(leaseId, leaseName) {
  const leases = listLeases()
  const residual = leases.filter((lease) => lease.leaseId === leaseId || lease.name === leaseName)
  if (residual.length > 0) {
    throw new VerificationError(`租约账本存在残留：${residual.map((lease) => `${lease.leaseId}(${lease.state})`).join(', ')}`)
  }
}

/**
 * 完整租约核验流程。无论成功失败，都会尝试停止实例、释放租约并关闭端口。
 */
export async function runLeaseVerification({ repoRoot, backendBin, showcaseDir, log = () => {} }) {
  const leaseName = uniqueLeaseName()
  const checks = []
  let acquired = null
  let running = null
  let webPort = null
  let primaryError = null
  let verification = null

  try {
    log(`申请命名租约：${leaseName}`)
    acquired = assertLeaseRecord(
      runEucliInst(leaseArgs(['lease', 'acquire'], leaseName, repoRoot, backendBin), { repoRoot, label: 'lease acquire' }),
      'lease acquire',
    )
    checks.push({ name: '申请隔离租约', ok: true, detail: acquired.leaseId })

    log(`灌入 showcase 数据：${showcaseDir} -> ${acquired.dirs.data}`)
    const digest = copyShowcaseIntoData(showcaseDir, acquired.dirs.data)
    checks.push({ name: 'showcase 数据灌入租约 data 目录', ok: true, detail: digest })

    log('拉起真实 backend-rs + Vite 进程树')
    running = assertLeaseRecord(
      runEucliInst(leaseArgs(['up'], leaseName, repoRoot, backendBin), { repoRoot, label: 'up' }),
      'up',
    )
    if (running.leaseId !== acquired.leaseId) {
      throw new VerificationError(`up 返回的租约 ID 与申请结果不一致：${running.leaseId} != ${acquired.leaseId}`)
    }
    webPort = running.ports.web
    checks.push({ name: '实例进程树就绪', ok: true, detail: `instance=${running.instance} web=${webPort}` })

    verification = await verifyShowcaseInLease({
      webPort,
      leaseDataDir: running.dirs.data,
      tempDir: running.dirs.temp,
      showcaseDir,
      evidenceDir: running.dirs.evidence,
      leaseInfo: { leaseId: running.leaseId, instance: running.instance, name: leaseName },
      log,
    })
    checks.push(...verification.checks)
  } catch (error) {
    primaryError = error
  } finally {
    const cleanupErrors = []
    try {
      if (running || acquired) {
        const down = runEucliInst(['down', leaseName, '--json'], { repoRoot, label: 'down' })
        const protectReport = down?.protectReport
        if (protectReport && protectReport.clean !== true) {
          cleanupErrors.push(new VerificationError(`保护核验未通过：${JSON.stringify(protectReport)}`))
        } else {
          checks.push({ name: '零污染保护核验通过', ok: true, detail: protectReport ? 'clean' : '无保护基线' })
        }
      }
    } catch (error) {
      if (!error.notFound) cleanupErrors.push(error)
    }
    try {
      if (webPort) {
        const closed = await waitForPortClosed(webPort)
        if (!closed) cleanupErrors.push(new VerificationError(`web 端口未关闭：${webPort}`))
        else checks.push({ name: 'web 端口已关闭', ok: true, detail: String(webPort) })
      }
    } catch (error) {
      cleanupErrors.push(error)
    }
    try {
      if (acquired) runEucliInst(['lease', 'release', acquired.leaseId, '--json'], { repoRoot, label: 'lease release' })
    } catch (error) {
      if (!error.notFound) cleanupErrors.push(error)
    }
    try {
      if (acquired) {
        assertNoResidualLease(acquired.leaseId, leaseName)
        checks.push({ name: '租约账本无残留', ok: true, detail: acquired.leaseId })
      }
    } catch (error) {
      cleanupErrors.push(error)
    }

    if (!primaryError && cleanupErrors.length > 0) primaryError = cleanupErrors[0]
    if (primaryError && cleanupErrors.length > 0) {
      log(`清理阶段另有错误：${cleanupErrors.map((error) => error.message).join(' | ')}`)
    }
  }

  if (primaryError) throw primaryError
  return {
    leaseId: running?.leaseId || acquired?.leaseId,
    instance: running?.instance || acquired?.instance,
    name: leaseName,
    webPort,
    dataDir: running?.dirs?.data || acquired?.dirs?.data,
    evidenceDir: running?.dirs?.evidence || acquired?.dirs?.evidence,
    reportPath: verification?.reportPath || null,
    historyCount: verification?.historyCount ?? null,
    checks,
  }
}
