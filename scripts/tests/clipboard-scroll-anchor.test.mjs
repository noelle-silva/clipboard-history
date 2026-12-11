import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureScrollAnchorState,
  clampScrollTop,
  computeAnchorScrollDelta,
  isWindowResumeGuarded,
  MAX_SCROLL_ANCHORS,
  pickSurvivingAnchor,
} from '../../src/ui/clipboardScrollAnchor.ts'

test('顶部附近滚动捕获为 top 模式，不强行锚定旧条目', () => {
  const state = captureScrollAnchorState(1.5, [
    { key: 'k0', index: 0, offset: -1.5 },
    { key: 'k1', index: 1, offset: 80 },
  ])
  assert.deepEqual(state, { mode: 'top', scrollTop: 0 })
})

test('向下滚动后捕获 anchored 模式，并限制最大锚点数量', () => {
  const candidates = Array.from({ length: 10 }, (_, i) => ({
    key: `k${i + 5}`,
    index: i + 5,
    offset: i * 90 - 12,
  }))
  const state = captureScrollAnchorState(620, candidates)
  assert.equal(state.mode, 'anchored')
  assert.equal(state.scrollTop, 620)
  assert.equal(state.anchors.length, MAX_SCROLL_ANCHORS)
  assert.deepEqual(state.anchors[0], { key: 'k5', index: 5, offset: -12 })
})

test('顶部插入新文本或图片时，仍锚定原可见首项以保持浏览位置不动', () => {
  const anchors = [
    { key: 'k10', index: 10, offset: -8 },
    { key: 'k11', index: 11, offset: 84 },
    { key: 'k12', index: 12, offset: 176 },
  ]
  const nextKeys = [
    'img_new_1',
    'img_new_2',
    'txt_new_3',
    ...Array.from({ length: 15 }, (_, i) => `k${i}`),
  ]

  const match = pickSurvivingAnchor(anchors, nextKeys)
  assert.deepEqual(match, {
    anchor: { key: 'k10', index: 10, offset: -8 },
    nextIndex: 13,
  })
})

test('点击当前可见首项复制导致该项置顶到第 0 条时，跳过置顶项改锚定相邻条目', () => {
  const anchors = [
    { key: 'k10', index: 10, offset: 4 },
    { key: 'k11', index: 11, offset: 96 },
    { key: 'k12', index: 12, offset: 188 },
  ]
  const nextKeys = [
    'k10',
    ...Array.from({ length: 10 }, (_, i) => `k${i}`),
    'k11',
    'k12',
    'k13',
  ]

  const match = pickSurvivingAnchor(anchors, nextKeys)
  assert.deepEqual(match, {
    anchor: { key: 'k11', index: 11, offset: 96 },
    nextIndex: 11,
  })
})

test('可见首项先被复制置顶、随后又在后台插入新项时，仍识别其前跳并锚定原邻项', () => {
  const anchors = [
    { key: 'k10', index: 10, offset: 4 },
    { key: 'k11', index: 11, offset: 96 },
    { key: 'k12', index: 12, offset: 188 },
  ]
  const nextKeys = [
    'new_img_a',
    'new_txt_b',
    'k10',
    ...Array.from({ length: 10 }, (_, i) => `k${i}`),
    'k11',
    'k12',
    'k13',
  ]

  const match = pickSurvivingAnchor(anchors, nextKeys)
  assert.deepEqual(match, {
    anchor: { key: 'k11', index: 11, offset: 96 },
    nextIndex: 13,
  })
})

test('锚定首项被删除时，自动回退到下一条可见锚点', () => {
  const anchors = [
    { key: 'k10', index: 10, offset: 4 },
    { key: 'k11', index: 11, offset: 96 },
  ]
  const nextKeys = ['k0', 'k1', 'k11', 'k12']

  const match = pickSurvivingAnchor(anchors, nextKeys)
  assert.deepEqual(match, {
    anchor: { key: 'k11', index: 11, offset: 96 },
    nextIndex: 2,
  })
})

test('所有锚点均不存在时返回 null', () => {
  const anchors = [{ key: 'k10', index: 10, offset: 4 }]
  assert.equal(pickSurvivingAnchor(anchors, ['other_1', 'other_2']), null)
})

test('偏移量微抖动忽略，真实位移（如图片加载撑开高度）精确补偿', () => {
  assert.equal(computeAnchorScrollDelta(10.3, 10), 0)
  assert.equal(computeAnchorScrollDelta(210, 10), 200)
  assert.equal(computeAnchorScrollDelta(-50, 10), -60)
  assert.equal(clampScrollTop(1200, 1000, 400), 600)
  assert.equal(clampScrollTop(-20, 1000, 400), 0)
})

test('窗口隐藏或失焦期间恢复守卫持续生效，与时间无关', () => {
  const state = { hiddenOrBlurred: true, resumeGuardUntil: 0 }
  assert.equal(isWindowResumeGuarded(state, 0), true)
  assert.equal(isWindowResumeGuarded(state, 10_000), true)
})

test('窗口恢复显示后保护期内维持守卫，超过 resumeGuardUntil 自动解除', () => {
  const state = { hiddenOrBlurred: false, resumeGuardUntil: 1_000 }
  assert.equal(isWindowResumeGuarded(state, 999), true)
  assert.equal(isWindowResumeGuarded(state, 1_000), true)
  assert.equal(isWindowResumeGuarded(state, 1_001), false)
})

test('用户主动滚动解锁后窗口守卫立即解除', () => {
  const released = { hiddenOrBlurred: false, resumeGuardUntil: 0 }
  assert.equal(isWindowResumeGuarded(released, Number.EPSILON), false)
  assert.equal(isWindowResumeGuarded(released, 12_345), false)
})
