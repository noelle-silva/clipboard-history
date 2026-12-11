// 上层自由叠层预设：把必备基底与主题原子组合成一站式数据包。
// 纯 Node ESM，零第三方依赖。

export const PRESETS = [
  {
    name: 'minimal',
    description: '仅必备基底：最小合法元数据、设置与根收藏夹骨架',
    base: true,
    topics: [],
  },
  {
    name: 'showcase',
    description: '必备基底 + rich-render：一站式人工/AI 界面目检与真机验证包',
    base: true,
    topics: ['rich-render'],
  },
  {
    name: 'stress',
    description: '必备基底 + bulk-random：固定种子批量历史与收藏夹的高压验证包',
    base: true,
    topics: ['bulk-random'],
  },
  {
    name: 'faults',
    description: '独立故障样本集合：future-version + corrupt-state 子目录，供负向验收',
    base: false,
    topics: ['future-version', 'corrupt-state'],
  },
]

const PRESETS_BY_NAME = new Map(PRESETS.map((preset) => [preset.name, preset]))

export function getPreset(name) {
  return PRESETS_BY_NAME.get(name) || null
}
