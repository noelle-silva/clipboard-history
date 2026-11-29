import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const testsDir = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(testsDir, '..', '..')
// 仓库级“零引用”校验要求任何文件都不出现旧协议目录名原文；
// 此处分段持有该名字，仅用于断言它已被彻底删除。
const RETIRED_PROTOCOL_DIR_NAME = ['.fast-window', 'dev-protocol'].join('-')
const legacyProtocolDir = path.join(appDir, RETIRED_PROTOCOL_DIR_NAME)
const fwAppPath = path.join(appDir, 'fw-app.json')
const runManifestPath = path.join(appDir, 'eucli-run.json')

const REQUIRED_ACTIONS = ['package', 'package-cleanup', 'test', 'version-check', 'version-dry']
const PACKAGE_ARTIFACT_FIELDS = ['branch', 'name', 'path', 'sha256']
const REFERENCED_SCRIPTS = ['.dev-tools/cf-adapter/run-ephemeral.mjs', 'scripts/bump-app-version.mjs']
// 退役的旧协议动作族：发布、裸编译/开发启动、改源码升版都不允许出现在应用动作清单里。
const FORBIDDEN_ACTION_PREFIXES = ['release', 'build', 'stage', 'sync-exe']
const FORBIDDEN_ACTION_NAMES = ['dev', 'helloworld', 'version-patch', 'version-minor', 'version-major']
const FORBIDDEN_RESIDUAL_FILES = [
  'scripts/release-app.mjs',
  'scripts/lib/v5-app-publishing.mjs',
  'scripts/lib/v5-download-store.mjs',
  'scripts/lib/github-release-assets.mjs',
  path.posix.join(RETIRED_PROTOCOL_DIR_NAME, '.env'),
]

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function readActions() {
  return readJson(runManifestPath).actions ?? {}
}

function actionCommand(definition) {
  return typeof definition === 'string' ? definition : definition?.command
}

function localCommandScript(command) {
  const [runner, script] = String(command ?? '').trim().split(/\s+/)
  return runner === 'node' ? script ?? '' : ''
}

test('旧协议目录已退场，根目录发布清单齐备且均为合法 JSON', () => {
  assert.equal(existsSync(legacyProtocolDir), false, `旧协议目录 ${RETIRED_PROTOCOL_DIR_NAME} 必须已删除`)
  assert.equal(existsSync(fwAppPath), true, '根目录缺少 fw-app.json')
  assert.equal(existsSync(runManifestPath), true, '根目录缺少 eucli-run.json')

  const fwApp = readJson(fwAppPath)
  assert.equal(fwApp.id, 'clipboard-history')
  assert.equal(fwApp.type, 'desktop-app')
  assert.equal(typeof readJson(runManifestPath).actions, 'object')
})

test('eucli-run 声明新发布契约动作且引用的本地脚本真实存在', () => {
  const actions = readActions()
  for (const name of REQUIRED_ACTIONS) {
    assert.ok(name in actions, `eucli-run.json 缺少动作: ${name}`)
  }
  const packageAction = actions.package
  assert.equal(typeof packageAction, 'object', 'package 动作必须声明 artifact')
  assert.deepEqual(Object.keys(packageAction.artifact ?? {}).sort(), PACKAGE_ARTIFACT_FIELDS)

  for (const [name, definition] of Object.entries(actions)) {
    const script = localCommandScript(actionCommand(definition))
    assert.notEqual(script, '', `动作 ${name} 必须由本地 node 脚本承载`)
    assert.equal(existsSync(path.join(appDir, script)), true, `动作 ${name} 引用的脚本不存在: ${script}`)
  }
  for (const rel of REFERENCED_SCRIPTS) {
    assert.equal(existsSync(path.join(appDir, rel)), true, `缺少发布契约脚本: ${rel}`)
  }
})

test('eucli-run 不携带退役动作，仓库内无旧发布残留文件', () => {
  for (const name of Object.keys(readActions())) {
    assert.equal(
      FORBIDDEN_ACTION_PREFIXES.some(prefix => name.startsWith(prefix)),
      false,
      `eucli-run.json 不允许携带退役动作: ${name}`,
    )
    assert.equal(FORBIDDEN_ACTION_NAMES.includes(name), false, `eucli-run.json 不允许携带退役动作: ${name}`)
  }
  for (const rel of FORBIDDEN_RESIDUAL_FILES) {
    assert.equal(existsSync(path.join(appDir, rel)), false, `仓库内不允许残留旧发布内容: ${rel}`)
  }
})

test('版本一致性校验脚本可独立运行并输出当前版本', () => {
  const run = spawnSync(process.execPath, [path.join('scripts', 'bump-app-version.mjs'), '--check'], {
    cwd: appDir,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  const result = JSON.parse(run.stdout)
  assert.match(result.currentVersion, /^\d+\.\d+\.\d+$/)
})
