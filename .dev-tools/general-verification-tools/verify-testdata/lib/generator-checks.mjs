// 测试数据生成器自检：确定性、追加防重、安全重置与非法目标拒绝。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { digestTree } from '../../../eucli-testdata/lib/fs-utils.mjs'
import { VerificationError } from './errors.mjs'

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url))
const GENERATOR_CLI = path.resolve(LIB_DIR, '..', '..', '..', 'eucli-testdata', 'cli.mjs')

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function nodeIds(collections) {
  return new Set(Object.keys(collections.nodes))
}

function historyKeys(history) {
  return new Set(history.map((item) => `${item.type}\n${item.content}`))
}

function makeRunner(cwd, checks) {
  return (args, { expectStatus = 0, label = args.join(' ') } = {}) => {
    const result = spawnSync(process.execPath, [GENERATOR_CLI, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1' },
      maxBuffer: 32 * 1024 * 1024,
    })
    if (result.error) throw result.error
    if (result.status !== expectStatus) {
      throw new VerificationError(
        `${label} 退出码不符：期望 ${expectStatus}，实际 ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
      )
    }
    let json = null
    if (result.status === 0 && args.includes('--json')) {
      try {
        json = JSON.parse(result.stdout.trim())
      } catch (error) {
        throw new VerificationError(`${label} 未输出合法 JSON：${error.message}\n${result.stdout}`)
      }
    }
    checks.push({ name: label, ok: true, detail: `exit=${result.status}` })
    return { ...result, json }
  }
}

function buildInvalidTargets(repoRoot) {
  const targets = [
    { name: '空路径', value: '' },
    { name: '仓库根目录', value: repoRoot },
    { name: '仓库内子目录', value: path.join(repoRoot, 'dist-app') },
    { name: '包含仓库的祖先目录', value: path.dirname(repoRoot) },
    { name: '文件系统根', value: path.parse(os.tmpdir()).root },
  ]
  if (process.platform === 'win32') {
    if (process.env.SystemRoot) targets.push({ name: '系统目录', value: process.env.SystemRoot })
    for (const base of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
      if (base) {
        targets.push({ name: '宿主机应用数据目录', value: path.join(base, 'com.fastwindow.clipboardhistory') })
        break
      }
    }
  } else {
    targets.push({ name: '系统目录', value: '/etc' })
  }
  return targets
}

/**
 * 在系统临时目录执行全部生成器自检，并返回可灌入租约的 showcase 目录。
 */
export function runGeneratorChecks({ tempRoot, repoRoot, log = () => {} }) {
  const checks = []
  const run = makeRunner(tempRoot, checks)
  log('生成器自检：确定性与结构')

  const showcaseA = path.join(tempRoot, 'showcase-a')
  const showcaseB = path.join(tempRoot, 'showcase-b')
  const stressA = path.join(tempRoot, 'stress-a')
  const stressB = path.join(tempRoot, 'stress-b')
  const stressSeedA = path.join(tempRoot, 'stress-seed-a')
  const stressSeedB = path.join(tempRoot, 'stress-seed-b')

  run(['generate', '--out', showcaseA, '--preset', 'showcase', '--json'], { label: '生成 showcase 首次' })
  run(['generate', '--out', showcaseB, '--preset', 'showcase', '--json'], { label: '生成 showcase 第二次' })
  const showcaseDigestA = digestTree(showcaseA).digest
  const showcaseDigestB = digestTree(showcaseB).digest
  if (showcaseDigestA !== showcaseDigestB) {
    throw new VerificationError('showcase 同参数两次生成不一致（确定性失败）')
  }
  checks.push({ name: 'showcase 同参数字节级确定', ok: true, detail: showcaseDigestA })

  run(['generate', '--out', stressA, '--preset', 'stress', '--seed', '20261211', '--count', '8', '--json'], {
    label: '生成 stress 同种子 A',
  })
  run(['generate', '--out', stressB, '--preset', 'stress', '--seed', '20261211', '--count', '8', '--json'], {
    label: '生成 stress 同种子 B',
  })
  if (digestTree(stressA).digest !== digestTree(stressB).digest) {
    throw new VerificationError('stress 同种子两次生成不一致（确定性失败）')
  }
  checks.push({ name: 'stress 同种子字节级确定', ok: true, detail: digestTree(stressA).digest })

  run(['generate', '--out', stressSeedA, '--preset', 'stress', '--seed', '111', '--count', '8', '--json'], {
    label: '生成 stress 种子 111',
  })
  run(['generate', '--out', stressSeedB, '--preset', 'stress', '--seed', '222', '--count', '8', '--json'], {
    label: '生成 stress 种子 222',
  })
  if (digestTree(stressSeedA).digest === digestTree(stressSeedB).digest) {
    throw new VerificationError('不同种子产出了相同数据（种子未生效）')
  }
  checks.push({ name: '不同种子产出不同数据', ok: true })

  log('生成器自检：追加防重')
  const beforeCollections = readJson(path.join(showcaseA, 'collections.json'))
  const beforeHistory = readJson(path.join(showcaseA, 'history.json'))
  const beforeIds = nodeIds(beforeCollections)
  const beforeKeys = historyKeys(beforeHistory)
  run(['generate', '--out', showcaseA, '--preset', 'showcase', '--append', '--json'], { label: '追加第二批 showcase' })
  const appendedCollections = readJson(path.join(showcaseA, 'collections.json'))
  const appendedHistory = readJson(path.join(showcaseA, 'history.json'))
  const appendedIds = nodeIds(appendedCollections)
  const appendedKeys = historyKeys(appendedHistory)
  const appendMarker = readJson(path.join(showcaseA, '.eucli-testdata.json'))
  for (const id of beforeIds) {
    if (!appendedIds.has(id)) throw new VerificationError(`追加后丢失既有收藏节点：${id}`)
  }
  for (const key of beforeKeys) {
    if (!appendedKeys.has(key)) throw new VerificationError(`追加后丢失既有历史内容：${key}`)
  }
  if (appendedIds.size <= beforeIds.size) throw new VerificationError('追加后收藏节点数量未增长')
  if (appendedKeys.size <= beforeKeys.size) throw new VerificationError('追加后历史条目数量未增长')
  if (appendedIds.size !== Object.keys(appendedCollections.nodes).length) throw new VerificationError('追加后收藏节点 ID 不唯一')
  if (appendMarker.batches !== 2) throw new VerificationError(`追加后批次号应为 2，实际 ${appendMarker.batches}`)
  checks.push({
    name: '追加防重且不覆盖既有条目',
    ok: true,
    detail: `nodes=${beforeIds.size}->${appendedIds.size} history=${beforeKeys.size}->${appendedKeys.size}`,
  })

  run(['generate', '--out', showcaseA, '--topic', 'bulk-random', '--count', '8', '--append', '--json'], {
    label: '叠层追加 bulk-random 主题',
  })
  const layeredHistory = readJson(path.join(showcaseA, 'history.json'))
  const layeredCollections = readJson(path.join(showcaseA, 'collections.json'))
  if (layeredHistory.length <= appendedHistory.length) throw new VerificationError('叠层追加后历史条目未增长')
  const layeredBulkIds = [...nodeIds(layeredCollections)].filter((id) => id.startsWith('bulk-'))
  if (layeredBulkIds.length === 0) throw new VerificationError('叠层追加后缺少 bulk-random 收藏节点')
  checks.push({ name: '叠层追加新主题', ok: true, detail: `history=${layeredHistory.length} bulkNodes=${layeredBulkIds.length}` })

  log('生成器自检：安全重置')
  const strayPath = path.join(showcaseA, 'stray.txt')
  fs.writeFileSync(strayPath, 'stray\n', 'utf8')
  run(['generate', '--out', showcaseA, '--preset', 'minimal', '--reset', '--json'], { label: '重置生成器目录' })
  if (fs.existsSync(strayPath)) throw new VerificationError('重置后仍残留无关文件')
  const resetMarker = readJson(path.join(showcaseA, '.eucli-testdata.json'))
  if (resetMarker.batches !== 1) throw new VerificationError('重置后批次号未回到 1')
  const resetHistory = readJson(path.join(showcaseA, 'history.json'))
  if (resetHistory.length !== 0) throw new VerificationError('minimal 重置后历史应为空')
  checks.push({ name: '安全重置清空并重建', ok: true })

  const foreignDir = path.join(tempRoot, 'foreign-dir')
  fs.mkdirSync(foreignDir, { recursive: true })
  const keepPath = path.join(foreignDir, 'keep.txt')
  fs.writeFileSync(keepPath, 'keep\n', 'utf8')
  run(['generate', '--out', foreignDir, '--preset', 'minimal', '--reset'], {
    expectStatus: 2,
    label: '拒绝重置无标记目录',
  })
  if (!fs.existsSync(keepPath)) throw new VerificationError('拒绝重置时误删了陌生目录内容')
  run(['generate', '--out', foreignDir, '--preset', 'minimal', '--append'], {
    expectStatus: 2,
    label: '拒绝追加无标记目录',
  })
  checks.push({ name: '拒绝触碰无标记陌生目录', ok: true })

  log('生成器自检：非法目标拒绝')
  for (const target of buildInvalidTargets(repoRoot)) {
    run(['generate', '--out', target.value, '--preset', 'minimal'], {
      expectStatus: 2,
      label: `拒绝${target.name}`,
    })
  }

  const showcaseReady = path.join(tempRoot, 'showcase-ready')
  run(['generate', '--out', showcaseReady, '--preset', 'showcase', '--json'], { label: '生成最终 showcase' })
  const finalHistory = readJson(path.join(showcaseReady, 'history.json'))
  if (finalHistory.length === 0) throw new VerificationError('最终 showcase 历史为空')
  checks.push({
    name: '最终 showcase 可用于租约灌入',
    ok: true,
    detail: `history=${finalHistory.length} images=${fs.readdirSync(path.join(showcaseReady, 'output-images')).length}`,
  })

  return { showcaseDir: showcaseReady, checks }
}
