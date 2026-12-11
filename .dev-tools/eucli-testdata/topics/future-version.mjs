// future-version：冻结的跨版本样本，元数据版本明确高于当前程序支持值。
// 用于验证 backend-rs 对向前版本数据的明确拒收语义。
// 纯 Node ESM，零第三方依赖。
import { BASE_TIMESTAMP, DEFAULT_SETTINGS } from '../lib/constants.mjs'
import { stableJsonText } from '../lib/deterministic.mjs'

function historyMarker(text) {
  return [{ type: 'text', content: text, time: BASE_TIMESTAMP }]
}

/** 构建 future-version 主题的冻结样本集合。 */
export function buildFutureVersion() {
  return {
    files: {
      'future-version/schema-newer/_meta.json': stableJsonText({
        schemaVersion: 2,
        dataVersion: 2,
        updatedAt: BASE_TIMESTAMP,
      }),
      'future-version/schema-newer/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'future-version/schema-newer/history.json': stableJsonText(historyMarker('未来版本样本：容器版本过高应被拒绝')),
      'future-version/data-newer/_meta.json': stableJsonText({
        schemaVersion: 1,
        dataVersion: 3,
        updatedAt: BASE_TIMESTAMP,
      }),
      'future-version/data-newer/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'future-version/data-newer/history.json': stableJsonText(historyMarker('未来版本样本：业务数据版本过高应被拒绝')),
    },
  }
}

export const futureVersionTopic = {
  name: 'future-version',
  scope: 'fault',
  description: '冻结的高于当前 schema/数据版本的元数据样本，验证跨版本拒收语义',
  build: buildFutureVersion,
}
