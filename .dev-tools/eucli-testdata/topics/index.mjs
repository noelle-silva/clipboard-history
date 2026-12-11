// 主题原子注册表：每个主题独立可直调，元数据与构建函数集中登记。
// 纯 Node ESM，零第三方依赖。
import { bulkRandomTopic } from './bulk-random.mjs'
import { corruptStateTopic } from './corrupt-state.mjs'
import { futureVersionTopic } from './future-version.mjs'
import { richRenderTopic } from './rich-render.mjs'

export const TOPICS = [richRenderTopic, bulkRandomTopic, futureVersionTopic, corruptStateTopic]

const TOPICS_BY_NAME = new Map(TOPICS.map((topic) => [topic.name, topic]))

export function requireTopic(name) {
  const topic = TOPICS_BY_NAME.get(name)
  if (!topic) throw new Error(`未知主题：${name}`)
  return topic
}
