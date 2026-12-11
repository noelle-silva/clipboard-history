// 生成器编排：解析预设/主题为计划，合并必备基底与主题产出并统一落盘。
// 纯 Node ESM，零第三方依赖。
import {
  DEFAULT_COUNT,
  DEFAULT_PRESET,
  DEFAULT_SEED,
  MAX_COUNT,
  THEME_IDS,
} from './constants.mjs'
import { normalizeSeed } from './deterministic.mjs'
import { PRESETS, getPreset } from './presets.mjs'
import { DataStore, prepareOutputDir } from './store.mjs'
import { TOPICS, requireTopic } from '../topics/index.mjs'

export class PlanError extends Error {}

/** 把批量计数规范为 1..MAX_COUNT；非法值立即报错。 */
export function normalizeCount(raw) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_COUNT) {
    throw new PlanError(`计数必须是 1-${MAX_COUNT} 之间的整数：${raw}`)
  }
  return value
}

/**
 * 解析生成计划：
 * - 未给预设与主题时使用默认预设 showcase；
 * - 预设声明基底与固定主题，显式 --topic 作为额外叠层；
 * - 只要选中了数据主题就保证必备基底存在；纯故障主题不写基底；
 * - 所有名字与参数在生成前校验，非法输入快速失败。
 */
export function resolvePlan({ preset = null, topics = [], seed = DEFAULT_SEED, count = DEFAULT_COUNT } = {}) {
  const normalizedSeed = normalizeSeed(seed)
  const normalizedCount = normalizeCount(count)
  if (preset && !getPreset(preset)) throw new PlanError(`未知预设：${preset}`)
  if (!preset && topics.length === 0) preset = DEFAULT_PRESET

  const presetDef = preset ? getPreset(preset) : null
  const selected = []
  const seen = new Set()
  const addTopic = (name) => {
    if (seen.has(name)) return
    const topic = TOPICS.find((candidate) => candidate.name === name)
    if (!topic) throw new PlanError(`未知主题：${name}`)
    seen.add(name)
    selected.push(topic)
  }

  for (const name of presetDef ? presetDef.topics : []) addTopic(name)
  for (const name of topics) addTopic(name)
  if (selected.length === 0 && !(presetDef && presetDef.base)) {
    throw new PlanError('生成计划为空：请指定至少一个主题或预设')
  }

  const includeBase = Boolean(presetDef && presetDef.base) || selected.some((topic) => topic.scope === 'data')
  return {
    preset: presetDef ? presetDef.name : null,
    topics: selected.map((topic) => topic.name),
    includeBase,
    seed: normalizedSeed,
    count: normalizedCount,
    bulkSelected: selected.some((topic) => topic.name === 'bulk-random'),
  }
}

/** 生成数据目录；返回可直接打印或 JSON 序列化的结果摘要。 */
export function generate({ outDir, plan, append = false, reset = false }) {
  if (!plan || typeof plan !== 'object') throw new PlanError('缺少生成计划')
  const prepared = prepareOutputDir(outDir, { append, reset })
  const store = prepared.append ? DataStore.forAppend(outDir) : DataStore.fresh(outDir)
  const batches = prepared.append ? (store.marker?.batches || 0) + 1 : 1

  if (plan.includeBase) store.applyScaffold()
  for (const name of plan.topics) {
    const topic = requireTopic(name)
    const result = topic.build({ seed: plan.seed, count: plan.count })
    if (topic.scope === 'data') {
      if (result.history) store.mergeHistory(result.history, { append: prepared.append })
      if (result.collections) store.mergeCollections(result.collections)
      if (result.settings) store.applySettings(result.settings)
    }
    if (result.files) store.registerFiles(result.files)
  }

  if (!store.dataEnabled && store.extraFiles.size === 0) {
    throw new PlanError('生成计划没有产出任何数据或样本文件')
  }
  const summary = store.write({ plan, batches })
  return {
    ok: true,
    plan: {
      preset: plan.preset,
      topics: plan.topics,
      includeBase: plan.includeBase,
      seed: plan.seed,
      count: plan.count,
    },
    append: prepared.append,
    reset: Boolean(reset),
    ...summary,
  }
}

/** 能力清单：供 `list` 子命令与测试消费。 */
export function listCapabilities() {
  return {
    generator: 'eucli-testdata',
    defaults: {
      preset: DEFAULT_PRESET,
      seed: DEFAULT_SEED,
      count: DEFAULT_COUNT,
    },
    presets: PRESETS.map((preset) => ({
      name: preset.name,
      description: preset.description,
      base: preset.base,
      topics: [...preset.topics],
    })),
    topics: TOPICS.map((topic) => ({
      name: topic.name,
      scope: topic.scope,
      description: topic.description,
    })),
    themes: THEME_IDS,
  }
}
