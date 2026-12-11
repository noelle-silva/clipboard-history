// corrupt-state：冻结的损坏/截断 JSON 与坏元数据样本，验证 backend-rs 的明确容错或快速失败。
// 纯 Node ESM，零第三方依赖。
import { BASE_TIMESTAMP, DEFAULT_SETTINGS, DATA_VERSION, STORAGE_SCHEMA_VERSION } from '../lib/constants.mjs'
import { stableJsonText } from '../lib/deterministic.mjs'
import { createCollectionsDoc } from '../lib/scaffold.mjs'

function validMeta() {
  return stableJsonText({
    schemaVersion: STORAGE_SCHEMA_VERSION,
    dataVersion: DATA_VERSION,
    updatedAt: BASE_TIMESTAMP,
  })
}

function historyMarker(text) {
  return stableJsonText([{ type: 'text', content: text, time: BASE_TIMESTAMP }])
}

/** 构建 corrupt-state 主题的冻结样本集合。 */
export function buildCorruptState() {
  return {
    files: {
      'corrupt-state/bad-meta/_meta.json': '{"schemaVersion": 1,',
      'corrupt-state/bad-meta/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'corrupt-state/bad-meta/collections.json': stableJsonText(createCollectionsDoc()),
      'corrupt-state/bad-meta/history.json': historyMarker('损坏元数据样本：损坏 meta 不应阻断历史读取'),

      'corrupt-state/truncated-history/_meta.json': validMeta(),
      'corrupt-state/truncated-history/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'corrupt-state/truncated-history/history.json': '[{"type":"text","content":"截断的历史样本',

      'corrupt-state/truncated-collections/_meta.json': validMeta(),
      'corrupt-state/truncated-collections/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'corrupt-state/truncated-collections/collections.json': '{"version":2,"rootId":"root","nodes":{',
      'corrupt-state/truncated-collections/history.json': historyMarker('截断收藏样本：历史仍应可读'),

      'corrupt-state/bad-migrations/_meta.json': validMeta(),
      'corrupt-state/bad-migrations/settings.json': stableJsonText(DEFAULT_SETTINGS),
      'corrupt-state/bad-migrations/_migrations.json': 'not-json',
      'corrupt-state/bad-migrations/history.json': historyMarker('损坏迁移日志样本：必须快速失败'),
    },
  }
}

export const corruptStateTopic = {
  name: 'corrupt-state',
  scope: 'fault',
  description: '冻结的损坏/截断 JSON 与坏元数据样本，验证损坏目录明确容错或报错',
  build: buildCorruptState,
}
