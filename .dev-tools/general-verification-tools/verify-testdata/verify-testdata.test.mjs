import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateFaultOutcome } from './lib/fault-checks.mjs'
import { parseArgs } from './run.mjs'

function snapshot(overrides = {}) {
  return {
    history: [],
    settings: {},
    collections: { rootId: 'root', nodes: { root: { type: 'folder', name: '收藏夹', children: [] } } },
    ...overrides,
  }
}

test('parseArgs：默认值与帮助', () => {
  assert.deepEqual(parseArgs([]), { skipBuild: false, help: false })
  assert.deepEqual(parseArgs(['--skip-build']), { skipBuild: true, help: false })
  assert.deepEqual(parseArgs(['-h']), { skipBuild: false, help: true })
  assert.deepEqual(parseArgs(['--help']), { skipBuild: false, help: true })
})

test('parseArgs：拒绝未知参数', () => {
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('evaluateFaultOutcome：拒绝样本必须命中错误信息且非零退出', () => {
  const caseDef = { id: 'future-schema', expect: 'reject', errorPattern: '数据容器版本过高' }
  const verdict = evaluateFaultOutcome(caseDef, {
    kind: 'exit',
    exitCode: 1,
    stderr: '[clipboard-history-backend] fatal 数据容器版本过高：当前程序支持 1，数据目录为 2',
  })
  assert.equal(verdict.outcome, 'reject')
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'exit', exitCode: 1, stderr: '其他错误' }),
    /缺少预期错误信息/,
  )
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'exit', exitCode: 0, stderr: '数据容器版本过高' }),
    /退出码 0/,
  )
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'ready', snapshot: snapshot(), exitCode: 0, stderr: '' }),
    /错误接受/,
  )
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'timeout', exitCode: null, stderr: 'still running' }),
    /未给出明确拒绝/,
  )
})

test('evaluateFaultOutcome：容错样本按快照期望校验', () => {
  const caseDef = {
    id: 'bad-meta',
    expect: 'ready',
    expectations: { historyContents: ['损坏元数据样本'], metaRewritten: true },
  }
  const verdict = evaluateFaultOutcome(caseDef, {
    kind: 'ready',
    snapshot: snapshot({ history: [{ type: 'text', content: '损坏元数据样本：历史可读' }] }),
    exitCode: null,
    stderr: '',
  })
  assert.equal(verdict.outcome, 'ready')
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'ready', snapshot: snapshot(), exitCode: null, stderr: '' }),
    /缺少预期内容/,
  )
  assert.throws(
    () => evaluateFaultOutcome(caseDef, { kind: 'exit', exitCode: 1, stderr: 'boom' }),
    /未能启动/,
  )
})

test('evaluateFaultOutcome：空历史与单根收藏期望', () => {
  const emptyHistory = {
    id: 'truncated-history',
    expect: 'ready',
    expectations: { historyEmpty: true, historyRewritten: true },
  }
  assert.equal(
    evaluateFaultOutcome(emptyHistory, { kind: 'ready', snapshot: snapshot(), exitCode: null, stderr: '' }).outcome,
    'ready',
  )
  assert.throws(
    () => evaluateFaultOutcome(emptyHistory, {
      kind: 'ready',
      snapshot: snapshot({ history: [{ type: 'text', content: '残留' }] }),
      exitCode: null,
      stderr: '',
    }),
    /历史应为空/,
  )

  const rootOnly = {
    id: 'truncated-collections',
    expect: 'ready',
    expectations: { collectionsOnlyRoot: true },
  }
  assert.equal(
    evaluateFaultOutcome(rootOnly, { kind: 'ready', snapshot: snapshot(), exitCode: null, stderr: '' }).outcome,
    'ready',
  )
  assert.throws(
    () => evaluateFaultOutcome(rootOnly, {
      kind: 'ready',
      snapshot: snapshot({
        collections: {
          rootId: 'root',
          nodes: {
            root: { type: 'folder', name: '收藏夹', children: ['a'] },
            a: { type: 'folder', name: 'A', children: [] },
          },
        },
      }),
      exitCode: null,
      stderr: '',
    }),
    /单根收藏夹/,
  )
})
