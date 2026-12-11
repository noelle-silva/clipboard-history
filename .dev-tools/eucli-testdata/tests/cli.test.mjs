import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { run } from '../cli.mjs'

function makeTempDir(t, prefix = 'eucli-testdata-cli-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createIo() {
  let stdout = ''
  let stderr = ''
  return {
    io: {
      stdout: { write: (chunk) => { stdout += chunk } },
      stderr: { write: (chunk) => { stderr += chunk } },
      env: process.env,
    },
    get stdout() { return stdout },
    get stderr() { return stderr },
  }
}

test('list --json 输出稳定能力清单', async () => {
  const capture = createIo()
  const code = await run(['list', '--json'], capture.io)
  assert.equal(code, 0)
  const payload = JSON.parse(capture.stdout.trim())
  assert.equal(payload.generator, 'eucli-testdata')
  assert.ok(payload.presets.some((preset) => preset.name === 'showcase'))
  assert.ok(payload.topics.some((topic) => topic.name === 'rich-render'))
})

test('list 人类可读输出包含预设与主题', async () => {
  const capture = createIo()
  assert.equal(await run(['list'], capture.io), 0)
  assert.match(capture.stdout, /预设：/)
  assert.match(capture.stdout, /showcase/)
  assert.match(capture.stdout, /rich-render/)
})

test('generate 缺少 --out、未知参数与未知主题均返回 2', async (t) => {
  const root = makeTempDir(t)
  const empty = createIo()
  assert.equal(await run(['generate'], empty.io), 2)
  assert.match(empty.stderr, /--out/)

  const unknown = createIo()
  assert.equal(await run(['generate', '--out', path.join(root, 'x'), '--bogus'], unknown.io), 2)
  assert.match(unknown.stderr, /未知参数/)

  const unknownTopic = createIo()
  assert.equal(
    await run(['generate', '--out', path.join(root, 'y'), '--topic', 'missing'], unknownTopic.io),
    2,
  )
  assert.match(unknownTopic.stderr, /未知主题/)

  const unknownPreset = createIo()
  assert.equal(
    await run(['generate', '--out', path.join(root, 'z'), '--preset', 'missing'], unknownPreset.io),
    2,
  )
  assert.match(unknownPreset.stderr, /未知预设/)
})

test('--count 仅允许与 bulk-random 组合', async (t) => {
  const root = makeTempDir(t)
  const capture = createIo()
  const code = await run(['generate', '--out', path.join(root, 'a'), '--preset', 'showcase', '--count', '5'], capture.io)
  assert.equal(code, 2)
  assert.match(capture.stderr, /--count 仅适用于 bulk-random/)

  const okCapture = createIo()
  const okCode = await run(['generate', '--out', path.join(root, 'b'), '--preset', 'stress', '--count', '5', '--json'], okCapture.io)
  assert.equal(okCode, 0)
  assert.equal(JSON.parse(okCapture.stdout.trim()).history, 5)
})

test('--append 与 --reset 互斥，非法目标返回 2', async () => {
  const conflict = createIo()
  assert.equal(await run(['generate', '--out', 'somewhere', '--append', '--reset'], conflict.io), 2)
  assert.match(conflict.stderr, /不能同时使用/)

  const repo = createIo()
  assert.equal(await run(['generate', '--out', '.', '--preset', 'minimal'], repo.io), 2)
  assert.match(repo.stderr, /仓库源码树/)
})

test('generate --json 输出结构化摘要', async (t) => {
  const root = makeTempDir(t)
  const outDir = path.join(root, 'data')
  const capture = createIo()
  const code = await run(['generate', '--out', outDir, '--preset', 'showcase', '--json'], capture.io)
  assert.equal(code, 0)
  const payload = JSON.parse(capture.stdout.trim())
  assert.equal(payload.ok, true)
  assert.equal(payload.plan.preset, 'showcase')
  assert.equal(payload.history, 8)
  assert.equal(payload.append, false)
  assert.equal(fs.existsSync(path.join(outDir, '_meta.json')), true)
})

test('--seed 0 是合法固定种子', async (t) => {
  const root = makeTempDir(t)
  const capture = createIo()
  const code = await run(['generate', '--out', path.join(root, 'seed-zero'), '--preset', 'stress', '--seed', '0', '--count', '3', '--json'], capture.io)
  assert.equal(code, 0)
  assert.equal(JSON.parse(capture.stdout.trim()).plan.seed, 0)
})
