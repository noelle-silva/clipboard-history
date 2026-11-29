import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const EPHEMERAL_BRANCH_PREFIX = '000-ephemeral/pkg-'
const PACKAGE_COMMAND = ['node', '.dev-tools/cf-adapter/index.mjs', 'package']

function cmdQuote(value) {
  const raw = String(value)
  if (!raw) return '""'
  if (!/[\s"^&|<>%]/.test(raw)) return raw
  return `"${raw.replaceAll('%', '%%').replace(/["^]/g, match => `^${match}`)}"`
}

function cfSpawnSpec(args) {
  if (process.platform === 'win32') {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', ['eucli-cf.cmd', ...args].map(cmdQuote).join(' ')],
    }
  }
  return { command: 'eucli-cf', args }
}

function describeCfFailure(stdout, stderr, args, status) {
  try {
    const parsed = JSON.parse(stdout)
    if (parsed?.reason) return String(parsed.reason)
  } catch {
    // stdout 不是 JSON 时退回原始输出
  }
  return String(stderr || '').trim() || String(stdout || '').trim() || `eucli-cf ${args.join(' ')} 退出码 ${status}`
}

function cfJson(args, cwd) {
  const spec = cfSpawnSpec(args)
  const result = spawnSync(spec.command, spec.args, { cwd, encoding: 'utf8' })
  if (result.error) throw result.error
  const stdout = String(result.stdout || '').trim()
  const status = result.status ?? 1
  if (status !== 0) {
    throw new Error(describeCfFailure(stdout, result.stderr, args, status))
  }
  try {
    return JSON.parse(stdout)
  } catch {
    throw new Error(`eucli-cf ${args.join(' ')} 输出不是合法 JSON: ${stdout || '(空)'}`)
  }
}

function waitJob(jobId, cwd) {
  for (let round = 0; round < 6; round += 1) {
    const job = cfJson(['wait', jobId, '--timeout', '300'], cwd)
    if (job.state === 'running') continue
    if (job.state !== 'succeeded') {
      throw new Error(`作业 ${jobId} 未成功（state=${job.state}）: ${job.reason || job.target || ''}`.trim())
    }
    return job
  }
  throw new Error(`作业 ${jobId} 等待超时（6 轮仍未结束）`)
}

function retireBranch(branch, cwd) {
  const job = cfJson(['branch', 'retire', branch], cwd)
  waitJob(job.id, cwd)
  process.stderr.write(`[cf-ephemeral] retired ${branch}\n`)
}

function runCfExec(branch, commandArgs, cwd, opts = {}) {
  const args = ['exec', '--branch', branch, '--', ...commandArgs]
  const spec = cfSpawnSpec(args)
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd,
      stdio: ['ignore', opts.captureStdout ? 'pipe' : 'inherit', 'inherit'],
      shell: false,
    })
    let stdout = ''
    if (opts.captureStdout) {
      child.stdout.on('data', chunk => {
        stdout += chunk
      })
    }
    child.on('error', reject)
    child.on('close', code => resolve({ code: code ?? 0, stdout }))
  })
}

function newEphemeralBranch(kind) {
  return `000-ephemeral/${kind}-${Date.now().toString(36)}-${process.pid}`
}

function createBranchJob(branch) {
  return cfJson(['branch', 'new', branch], repoRoot)
}

function awaitBranchWorktree(jobId, branch) {
  const job = waitJob(jobId, repoRoot)
  if (job.result?.depsStatus === 'failed') throw new Error(`临时分支 ${branch} 依赖准备失败`)
  const worktree = String(job.result?.worktree || '').trim()
  if (!worktree) throw new Error(`临时分支 ${branch} 未返回工作树路径`)
  return worktree
}

async function cmdPackage() {
  const branch = newEphemeralBranch('pkg')
  let created = false
  try {
    const createdJob = createBranchJob(branch)
    created = true
    const worktree = awaitBranchWorktree(createdJob.id, branch)

    const { code, stdout } = await runCfExec(branch, PACKAGE_COMMAND, worktree, { captureStdout: true })
    if (code !== 0) throw new Error(`打包命令退出码 ${code}`)

    let parsed
    try {
      parsed = JSON.parse(stdout.trim())
    } catch {
      throw new Error(`打包命令输出不是合法 JSON: ${stdout.trim() || '(空)'}`)
    }
    if (!parsed?.zipPath) throw new Error('打包命令输出缺少 zipPath')

    process.stdout.write(`${JSON.stringify({ ...parsed, branch })}\n`)
  } catch (error) {
    if (created) {
      try {
        retireBranch(branch, repoRoot)
      } catch (retireError) {
        process.stderr.write(`[cf-ephemeral] 退役 ${branch} 失败: ${retireError.message}\n`)
      }
    }
    process.stderr.write(`[cf-ephemeral] 打包失败: ${error.message}\n`)
    process.exitCode = 1
  }
}

async function cmdPackageCleanup() {
  const targetBranch = String(process.argv[3] || '').trim()
  const retired = []
  if (targetBranch) {
    if (!targetBranch.startsWith(EPHEMERAL_BRANCH_PREFIX)) {
      throw new Error(`拒绝退役非法临时分支 ${JSON.stringify(targetBranch)}（必须以 ${EPHEMERAL_BRANCH_PREFIX} 开头）`)
    }
    retireBranch(targetBranch, repoRoot)
    retired.push(targetBranch)
  } else {
    const status = cfJson(['status'], repoRoot)
    const branches = Array.isArray(status.branches) ? status.branches : []
    for (const entry of branches) {
      const name = String(entry?.name || '')
      if (!name.startsWith(EPHEMERAL_BRANCH_PREFIX)) continue
      retireBranch(name, repoRoot)
      retired.push(name)
    }
  }
  process.stdout.write(`${JSON.stringify({ status: 'ok', retired })}\n`)
}

async function cmdTest() {
  const branch = newEphemeralBranch('test')
  let exitCode = 1
  try {
    const createdJob = createBranchJob(branch)
    const worktree = awaitBranchWorktree(createdJob.id, branch)

    const { code } = await runCfExec(branch, ['npm', 'run', 'test'], worktree)
    exitCode = code
  } finally {
    try {
      retireBranch(branch, repoRoot)
    } catch (retireError) {
      // 退役失败只上报，不改变按测试退出码退出的契约
      process.stderr.write(`[cf-ephemeral] 退役 ${branch} 失败: ${retireError.message}\n`)
    }
  }
  process.exitCode = exitCode
}

async function main() {
  switch (process.argv[2]) {
    case 'package':
      await cmdPackage()
      break
    case 'package-cleanup':
      await cmdPackageCleanup()
      break
    case 'test':
      await cmdTest()
      break
    default:
      throw new Error(`未知子命令: ${process.argv[2] || '(空)'}`)
  }
}

main().catch(error => {
  process.stderr.write(`[cf-ephemeral] ${error?.message || error}\n`)
  process.exitCode = 1
})
