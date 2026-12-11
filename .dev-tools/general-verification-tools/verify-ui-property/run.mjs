#!/usr/bin/env node
/**
 * 随机 UI 属性探索原子：经真实 eucli-inst 租约拉起 backend-rs + Vite，
 * 在隔离无头浏览器内执行固定种子的随机界面操作序列，逐步校验时序不变量。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--seed <n>] [--steps <n>] [--skip-build] [--help]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  enableDiagnostics,
  evaluate,
  launchBrowser,
  navigate,
  pressEscape,
  setInputValue,
  waitForExpression,
} from '../lib/cdp.mjs'
import { waitForPortClosed } from '../lib/process-probe.mjs'
import { BackendBinaryError, ensureBackendBinary } from '../lib/backend-binary.mjs'
import {
  assertLeaseReleased,
  assertRepoRoot,
  captureGitStatus,
  findResult,
  listLeases,
  runStreaming,
  writeReport,
} from '../lib/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const RESULT_MARKER = '[verify-ui-property] RESULT '
const MANIFEST_PATH = 'launch/eucli-inst.toml'
const DEFAULT_SEED = 20261211
const DEFAULT_STEPS = 30
const MAX_STEPS = 400
const REGRESSION_DIR = path.join('backend-rs', 'proptest-regressions')

const USAGE = `用法：node run.mjs [选项]

选项：
  --seed <n>    固定随机种子（默认 20261211，亦可由 PROPERTY_SEED 提供）
  --steps <n>   随机操作步数（默认 30，范围 1-${MAX_STEPS}）
  --skip-build  backend-rs 可执行文件缺失时不自动构建，直接失败
  -h, --help    显示本帮助

流程：
  1. 确保 backend-rs 可执行文件存在；源码晚于二进制时自动重建；
  2. 通过 eucli-inst run 托管 launch/eucli-inst.toml，在隔离目录内执行随机 UI 操作；
  3. 每步硬校验 0 console error / 0 pageerror / 根节点挂载可交互；
  4. 失败时输出确切 seed、失败步号与完整操作轨迹；
  5. 外层核验租约释放、端口关闭、源码树零污染与无 proptest-regressions 残留。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

class VerificationError extends Error {}

/* ------------------------------------------------------------------ */
/* 参数与环境                                                          */
/* ------------------------------------------------------------------ */

function parseIntegerOption(name, raw, { min, max }) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new VerificationError(`${name} 必须是 ${min}-${max} 之间的整数：${raw}`)
  }
  return value
}

function parseArgs(argv) {
  const envSeed = String(process.env.PROPERTY_SEED || '').trim()
  const options = {
    seed: envSeed ? parseIntegerOption('PROPERTY_SEED', envSeed, { min: 0, max: 0xffffffff }) : DEFAULT_SEED,
    steps: DEFAULT_STEPS,
    skipBuild: false,
    inner: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--skip-build') {
      options.skipBuild = true
      continue
    }
    if (token === '--inner') {
      options.inner = true
      continue
    }
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    if (token === '--seed' || token === '--steps') {
      const raw = argv[index + 1]
      if (raw === undefined) throw new VerificationError(`${token} 缺少取值`)
      index += 1
      if (token === '--seed') options.seed = parseIntegerOption('--seed', raw, { min: 0, max: 0xffffffff })
      else options.steps = parseIntegerOption('--steps', raw, { min: 1, max: MAX_STEPS })
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

function requiredEnv(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new VerificationError(`缺少环境变量 ${name}`)
  return value
}

function requiredPort(name) {
  const raw = requiredEnv(name)
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new VerificationError(`环境变量 ${name} 不是合法端口：${raw}`)
  }
  return port
}

function samePath(left, right) {
  const normalize = (value) => path.resolve(value).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

async function loadDevEndpoint(webPort) {
  const response = await fetch(`http://127.0.0.1:${webPort}/__clipboard_history_dev_endpoint`, { cache: 'no-store' })
  if (!response.ok) throw new VerificationError(`开发端点不可用（HTTP ${response.status}）`)
  const payload = await response.json()
  const url = String(payload?.url || '')
  const token = String(payload?.token || '')
  const imageBaseUrl = String(payload?.imageBaseUrl || '')
  const dataDir = String(payload?.dataDir || '')
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new VerificationError(`后台 WebSocket 地址不合法：${url}`)
  if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(imageBaseUrl)) throw new VerificationError(`图片服务地址不合法：${imageBaseUrl}`)
  if (!token) throw new VerificationError('开发端点缺少会话令牌')
  if (!dataDir) throw new VerificationError('开发端点缺少数据目录')
  return { url, token, imageBaseUrl, dataDir }
}

/* ------------------------------------------------------------------ */
/* 确定性随机数（mulberry32）                                           */
/* ------------------------------------------------------------------ */

function createRandom(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int(maxExclusive) {
      return maxExclusive <= 0 ? 0 : Math.floor(next() * maxExclusive)
    },
    pick(list) {
      return list[this.int(list.length)]
    },
    bool(probability = 0.5) {
      return next() < probability
    },
  }
}

const TEXT_TOKENS = [
  '',
  ' ',
  '\n',
  '\t',
  '\0',
  '__proto__',
  'constructor',
  'prototype',
  '<script>',
  '&',
  '"',
  "'",
  '../',
  '..\\',
  '/',
  '\\',
  '😀',
  '👩‍👩‍👧‍👦',
  '中文',
  '𠮷',
  '%',
  '_',
  'clipboard-image-abcdef12.png',
  'img:abcdef12',
]

function randomText(rng, { maxTokens = 6, maxLength = 160 } = {}) {
  let text = ''
  const tokens = rng.int(maxTokens + 1)
  for (let index = 0; index < tokens; index += 1) {
    text += rng.pick(TEXT_TOKENS)
    if (rng.bool(0.25)) text += String(rng.int(10_000))
  }
  return text.slice(0, maxLength)
}

function nonEmptyText(rng, prefix, options) {
  const text = randomText(rng, options)
  return text.trim() ? text : `${prefix}${rng.int(10_000)}`
}

/* ------------------------------------------------------------------ */
/* 页面探测与基础交互                                                  */
/* ------------------------------------------------------------------ */

const FOLDER_CARD_FILTER = `Array.from(document.querySelectorAll('[role="button"]')).filter((node) => node instanceof HTMLElement && Array.from(node.querySelectorAll('.MuiChip-label')).some((label) => /^\\d+ 项$/.test((label.textContent || '').trim())))`

async function readPageState(connection) {
  return await evaluate(
    connection,
    `(() => {
      const app = document.querySelector('#app')
      const topbar = document.querySelector('[data-area="topbar"]')
      const bodyText = document.body ? document.body.innerText : ''
      return {
        appMounted: !!app && app.childElementCount > 0,
        topbarMounted: !!topbar,
        ready: !!topbar && !!topbar.querySelector('[aria-label="剪贴板历史"]:not([disabled])'),
        bodyLength: bodyText.length,
        errorBanner: bodyText.includes('剪贴板历史启动失败'),
        dialogCount: document.querySelectorAll('[role="dialog"]').length,
        menuCount: document.querySelectorAll('[role="menu"]').length,
        clearSearch: !!document.querySelector('[aria-label="清空搜索栏"]'),
      }
    })()`,
  )
}

function describeDiagnostics(diagnostics) {
  return JSON.stringify({
    consoleErrors: diagnostics.consoleErrors,
    pageErrors: diagnostics.pageErrors,
  })
}

async function assertHealth(connection, diagnostics, context) {
  const state = await readPageState(connection)
  if (diagnostics.consoleErrors.length) {
    throw new Error(`${context} 出现 console.error：${describeDiagnostics(diagnostics)}`)
  }
  if (diagnostics.pageErrors.length) {
    throw new Error(`${context} 出现未捕获页面异常：${describeDiagnostics(diagnostics)}`)
  }
  if (!state.appMounted) throw new Error(`${context} 页面根节点未挂载（疑似白屏/崩溃）`)
  if (!state.topbarMounted) throw new Error(`${context} 顶栏未挂载`)
  if (!state.ready) throw new Error(`${context} 页面未就绪或顶栏按钮不可交互`)
  if (state.errorBanner) throw new Error(`${context} 页面出现启动失败提示`)
  if (state.bodyLength <= 0) throw new Error(`${context} 页面正文为空（疑似白屏）`)
  return state
}

async function waitForDialogClosed(connection, label, timeoutMs = 10_000) {
  await waitForExpression(connection, "document.querySelector('[role=\"dialog\"]') === null", { label, timeoutMs })
}

async function clickButtonWithin(connection, scopeSelector, text) {
  return await evaluate(
    connection,
    `(() => {
      const scope = document.querySelector(${JSON.stringify(scopeSelector)})
      if (!(scope instanceof HTMLElement)) return false
      const label = ${JSON.stringify(text)}
      const button = Array.from(scope.querySelectorAll('button')).find((node) => !node.disabled && (node.textContent || '').trim().includes(label))
      if (!(button instanceof HTMLElement)) return false
      button.click()
      return true
    })()`,
  )
}

async function clickVisibleButton(connection, text) {
  return await evaluate(
    connection,
    `(() => {
      const label = ${JSON.stringify(text)}
      const button = Array.from(document.querySelectorAll('button')).find((node) => !node.disabled && (node.textContent || '').trim() === label)
      if (!(button instanceof HTMLElement)) return false
      button.click()
      return true
    })()`,
  )
}

async function clickAria(connection, label) {
  return await evaluate(
    connection,
    `(() => {
      const node = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})
      if (!(node instanceof HTMLButtonElement) || node.disabled) return false
      node.click()
      return true
    })()`,
  )
}

async function ensureView(connection, view) {
  const label = view === 'folders' ? '收藏夹' : '剪贴板历史'
  if (!(await clickAria(connection, label))) throw new Error(`无法切换视图：${label}`)
  if (view === 'folders') {
    await waitForExpression(
      connection,
      "Array.from(document.querySelectorAll('button')).some((node) => !node.disabled && (node.textContent || '').trim() === '新建收藏夹')",
      { label: '收藏夹视图就绪', timeoutMs: 10_000 },
    )
  } else {
    await waitForExpression(connection, "document.body.innerText.includes('剪贴板历史为空') || document.querySelector('[role=\"list\"]') !== null", {
      label: '剪贴板视图就绪',
      timeoutMs: 10_000,
    })
  }
}

async function ensureRootFolder(connection) {
  await evaluate(
    connection,
    `(() => {
      const button = document.querySelector('nav button')
      if (button instanceof HTMLElement) button.click()
      return true
    })()`,
  )
  await delay(80)
  await waitForExpression(connection, "document.querySelectorAll('nav button').length === 1", {
    label: '回到根收藏夹',
    timeoutMs: 8_000,
  })
}

async function countFolderCards(connection) {
  return await evaluate(connection, `(() => (${FOLDER_CARD_FILTER}).length)()`)
}

async function closeTransientUi(connection) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const state = await readPageState(connection)
    if (!state.dialogCount && !state.menuCount) break
    await pressEscape(connection)
    await delay(100)
  }
  await evaluate(connection, "document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })); true")
  await delay(80)
  const state = await readPageState(connection)
  if (state.dialogCount || state.menuCount) {
    throw new Error(`残留对话框/菜单无法关闭：dialogs=${state.dialogCount} menus=${state.menuCount}`)
  }
  if (state.clearSearch) {
    await evaluate(
      connection,
      `(() => {
        const node = document.querySelector('[aria-label="清空搜索栏"]')
        if (node instanceof HTMLElement) node.click()
        return true
      })()`,
    )
    await waitForExpression(connection, "document.querySelector('[aria-label=\"清空搜索栏\"]') === null", {
      label: '清空搜索栏',
      timeoutMs: 5_000,
    })
  }
}

async function pressKey(connection, { key, code, vk, modifiers = 0 }) {
  const payload = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
  await connection.send('Input.dispatchKeyEvent', { type: 'keyDown', ...payload })
  await connection.send('Input.dispatchKeyEvent', { type: 'keyUp', ...payload })
}

/* ------------------------------------------------------------------ */
/* 操作实现                                                            */
/* ------------------------------------------------------------------ */

async function createFolderViaUi(connection, rng) {
  await ensureView(connection, 'folders')
  await ensureRootFolder(connection)
  if (!(await clickVisibleButton(connection, '新建收藏夹'))) throw new Error('未找到新建收藏夹按钮')
  await waitForExpression(connection, "document.querySelector('[role=\"dialog\"] input') !== null", { label: '新建收藏夹对话框' })
  const name = nonEmptyText(rng, '属性探索收藏夹', { maxTokens: 4, maxLength: 80 })
  if (!(await setInputValue(connection, '[role="dialog"] input', name))) throw new Error('无法填写收藏夹名称')
  if (!(await clickButtonWithin(connection, '[role="dialog"]', '创建'))) throw new Error('未找到创建按钮')
  await waitForDialogClosed(connection, '新建收藏夹完成')
  return name
}

async function createItemViaUi(connection, rng) {
  await ensureView(connection, 'folders')
  await ensureRootFolder(connection)
  if (!(await clickVisibleButton(connection, '新建条目'))) throw new Error('未找到新建条目按钮')
  await waitForExpression(
    connection,
    "document.querySelector('[role=\"dialog\"] textarea') !== null",
    { label: '新建条目对话框' },
  )
  const title = nonEmptyText(rng, '属性标题', { maxTokens: 3, maxLength: 60 })
  const content = nonEmptyText(rng, '属性正文', { maxTokens: 5, maxLength: 240 })
  if (!(await setInputValue(connection, '[role="dialog"] input', title))) throw new Error('无法填写条目标题')
  if (!(await setInputValue(connection, '[role="dialog"] textarea', content))) throw new Error('无法填写条目正文')
  if (!(await clickButtonWithin(connection, '[role="dialog"]', '添加'))) throw new Error('未找到添加按钮')
  await waitForDialogClosed(connection, '新建条目完成')
  return `${title.length}/${content.length}`
}

async function openFolderContextMenu(connection, index) {
  return await evaluate(
    connection,
    `(() => {
      const cards = ${FOLDER_CARD_FILTER}
      if (!cards.length) return false
      const card = cards[${index} % cards.length]
      const rect = card.getBoundingClientRect()
      card.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: Math.max(8, Math.min(window.innerWidth - 16, rect.left + 12)),
        clientY: Math.max(8, Math.min(window.innerHeight - 16, rect.top + 12)),
      }))
      return true
    })()`,
  )
}

async function renameFolderViaUi(connection, rng) {
  await ensureView(connection, 'folders')
  await ensureRootFolder(connection)
  const count = await countFolderCards(connection)
  if (!count) return 'skip: 没有可重命名的收藏夹'
  if (!(await openFolderContextMenu(connection, rng.int(count)))) return 'skip: 收藏夹卡片不可用'
  await waitForExpression(connection, "document.querySelector('[role=\"menu\"]') !== null", { label: '收藏夹右键菜单' })
  if (!(await clickButtonWithin(connection, '[role="menu"]', '编辑'))) throw new Error('右键菜单缺少编辑按钮')
  await waitForExpression(connection, "document.querySelector('[role=\"dialog\"] input') !== null", { label: '编辑收藏夹对话框' })
  const name = nonEmptyText(rng, '重命名收藏夹', { maxTokens: 4, maxLength: 80 })
  if (!(await setInputValue(connection, '[role="dialog"] input', name))) throw new Error('无法填写新收藏夹名称')
  if (!(await clickButtonWithin(connection, '[role="dialog"]', '保存'))) throw new Error('编辑对话框缺少保存按钮')
  await waitForDialogClosed(connection, '重命名完成')
  return name
}

async function deleteFolderViaUi(connection, rng) {
  await ensureView(connection, 'folders')
  await ensureRootFolder(connection)
  const count = await countFolderCards(connection)
  if (!count) return 'skip: 没有可删除的收藏夹'
  const clicked = await evaluate(
    connection,
    `(() => {
      const cards = ${FOLDER_CARD_FILTER}
      if (!cards.length) return false
      const card = cards[${rng.int(count)} % cards.length]
      const button = card.querySelector('button[title="删除"]')
      if (!(button instanceof HTMLElement)) return false
      button.click()
      return true
    })()`,
  )
  if (!clicked) return 'skip: 收藏夹卡片缺少删除按钮'
  await waitForExpression(connection, "document.querySelector('button[title=\"再点一次确认删除\"]') !== null", {
    label: '删除二次确认',
    timeoutMs: 5_000,
  })
  const armed = await evaluate(
    connection,
    `(() => {
      const button = document.querySelector('button[title="再点一次确认删除"]')
      if (!(button instanceof HTMLElement)) return false
      button.click()
      return true
    })()`,
  )
  if (!armed) throw new Error('删除二次确认按钮消失')
  await waitForExpression(connection, "document.querySelector('button[title=\"再点一次确认删除\"]') === null", {
    label: '删除完成',
    timeoutMs: 8_000,
  })
  return `剩余 ${Math.max(0, count - 1)} 个根收藏夹`
}

async function navigateFolderViaUi(connection, rng) {
  await ensureView(connection, 'folders')
  await ensureRootFolder(connection)
  const count = await countFolderCards(connection)
  if (!count) return 'skip: 没有可进入的收藏夹'
  const clicked = await evaluate(
    connection,
    `(() => {
      const cards = ${FOLDER_CARD_FILTER}
      if (!cards.length) return false
      const card = cards[${rng.int(count)} % cards.length]
      card.click()
      return true
    })()`,
  )
  if (!clicked) return 'skip: 收藏夹卡片不可点击'
  await waitForExpression(connection, "document.querySelectorAll('nav button').length > 1", {
    label: '进入子收藏夹',
    timeoutMs: 8_000,
  })
  await ensureRootFolder(connection)
  return '进入并返回根收藏夹'
}

async function toggleSettingsViaUi(connection) {
  if (!(await clickAria(connection, '设置'))) throw new Error('未找到设置按钮')
  await waitForExpression(connection, "document.querySelector('input[role=\"switch\"]') !== null", { label: '设置面板打开' })
  const toggled = await evaluate(
    connection,
    `(() => {
      const node = document.querySelector('input[role="switch"]')
      if (!(node instanceof HTMLElement)) return false
      node.click()
      return true
    })()`,
  )
  if (!toggled) throw new Error('无法切换自动监控开关')
  await delay(250)
  if (!(await clickAria(connection, '设置'))) throw new Error('无法关闭设置面板')
  await waitForExpression(connection, "document.querySelector('input[role=\"switch\"]') === null", { label: '设置面板关闭' })
  return '自动监控开关切换'
}

async function searchViaUi(connection, rng) {
  const query = rng.bool(0.2) ? '' : randomText(rng, { maxTokens: 5, maxLength: 120 })
  if (!(await setInputValue(connection, '[data-area="topbar"] input', query))) throw new Error('未找到顶栏搜索输入框')
  await delay(120)
  const state = await readPageState(connection)
  if (state.clearSearch) {
    await evaluate(
      connection,
      `(() => {
        const node = document.querySelector('[aria-label="清空搜索栏"]')
        if (node instanceof HTMLElement) node.click()
        return true
      })()`,
    )
  }
  return `查询长度 ${query.length}`
}

async function toggleSearchScopeViaUi(connection) {
  await ensureView(connection, 'folders')
  const clickedCurrent = await clickVisibleButton(connection, '当前')
  if (!clickedCurrent) {
    const clickedGlobal = await clickVisibleButton(connection, '全局')
    if (!clickedGlobal) throw new Error('未找到检索范围切换按钮')
    await waitForExpression(connection, "Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '当前')", {
      label: '检索范围切回当前',
    })
    return '全局 -> 当前'
  }
  await waitForExpression(connection, "Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '全局')", {
    label: '检索范围切到全局',
  })
  return '当前 -> 全局'
}

async function recentFoldersViaUi(connection) {
  await ensureView(connection, 'clipboard')
  if (!(await clickVisibleButton(connection, '最近收藏夹'))) throw new Error('未找到最近收藏夹按钮')
  await waitForExpression(connection, "document.body.innerText.includes('最近打开')", { label: '最近收藏夹菜单' })
  await evaluate(connection, "document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })); true")
  await waitForExpression(connection, "!document.body.innerText.includes('最近打开')", { label: '最近收藏夹菜单关闭', timeoutMs: 5_000 })
  return '打开并关闭最近收藏夹菜单'
}

async function scrollViaUi(connection, rng) {
  return await evaluate(
    connection,
    `(() => {
      const viewport = document.querySelector('[role="region"][aria-label="剪贴板历史内容"]')
      if (!(viewport instanceof HTMLElement)) return 'skip: 未找到滚动容器'
      viewport.scrollTop = ${rng.bool() ? 'viewport.scrollHeight' : '0'}
      return 'scrollTop=' + viewport.scrollTop + '/' + viewport.scrollHeight
    })()`,
  )
}

async function keyboardViaUi(connection) {
  const tab = { key: 'Tab', code: 'Tab', vk: 9 }
  for (let index = 0; index < 3; index += 1) {
    await pressKey(connection, tab)
    await delay(40)
  }
  await pressKey(connection, { ...tab, modifiers: 8 })
  await pressKey(connection, { key: 'ArrowDown', code: 'ArrowDown', vk: 40 })
  await pressKey(connection, { key: 'ArrowUp', code: 'ArrowUp', vk: 38 })
  await pressEscape(connection)
  return 'Tab/Shift+Tab/方向键/Escape'
}

async function switchViewViaUi(connection, rng) {
  const view = rng.bool(0.5) ? 'folders' : 'clipboard'
  await ensureView(connection, view)
  return view
}

const OPERATIONS = [
  { name: 'switch-view', run: switchViewViaUi },
  { name: 'search', run: searchViaUi },
  { name: 'create-folder', run: async (connection, rng) => ({ detail: await createFolderViaUi(connection, rng) }) },
  { name: 'create-item', run: async (connection, rng) => ({ detail: await createItemViaUi(connection, rng) }) },
  { name: 'rename-folder', run: async (connection, rng) => ({ detail: await renameFolderViaUi(connection, rng) }) },
  { name: 'delete-folder', run: async (connection, rng) => ({ detail: await deleteFolderViaUi(connection, rng) }) },
  { name: 'navigate-folder', run: async (connection, rng) => ({ detail: await navigateFolderViaUi(connection, rng) }) },
  { name: 'toggle-settings', run: async (connection) => ({ detail: await toggleSettingsViaUi(connection) }) },
  { name: 'toggle-search-scope', run: async (connection) => ({ detail: await toggleSearchScopeViaUi(connection) }) },
  { name: 'recent-folders', run: async (connection) => ({ detail: await recentFoldersViaUi(connection) }) },
  { name: 'scroll', run: async (connection, rng) => ({ detail: await scrollViaUi(connection, rng) }) },
  { name: 'keyboard', run: async (connection) => ({ detail: await keyboardViaUi(connection) }) },
]

function normalizeOperationResult(result) {
  if (typeof result === 'string') return { detail: result }
  if (result && typeof result === 'object') return { detail: String(result.detail ?? '') }
  return { detail: '' }
}

function printableDetail(detail) {
  return String(detail || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
}

/* ------------------------------------------------------------------ */
/* 内层探索                                                            */
/* ------------------------------------------------------------------ */

function buildReport({ ok, error, seed, steps, startedAt, endpoint, webPort, leaseId, instance, dataDir, trace, diagnostics, failedStep }) {
  return {
    tool: 'verify-ui-property',
    ok,
    error: error ? String(error.message || error) : null,
    seed,
    steps,
    failedStep,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    leaseId,
    instance,
    webPort,
    dataDir,
    endpoint: endpoint
      ? { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir, token: '[redacted]' }
      : null,
    trace,
    consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
    pageErrors: diagnostics ? diagnostics.pageErrors : [],
  }
}

async function runInner(options) {
  const startedAt = Date.now()
  const webPort = requiredPort('EUCLI_INST_PORT_WEB')
  const evidenceDir = path.resolve(requiredEnv('EUCLI_INST_EVIDENCE_DIR'))
  const dataDir = path.resolve(requiredEnv('EUCLI_INST_DATA_DIR'))
  const tempDir = path.resolve(requiredEnv('EUCLI_INST_TEMP_DIR'))
  const leaseId = requiredEnv('EUCLI_INST_LEASE_ID')
  const instance = requiredEnv('EUCLI_INST_INSTANCE')
  const trace = []
  let endpoint = null
  let diagnostics = null
  let browser = null
  let connection = null
  let currentStep = 0
  let currentAction = 'startup'

  try {
    endpoint = await loadDevEndpoint(webPort)
    if (!samePath(endpoint.dataDir, dataDir)) throw new VerificationError(`开发端点数据目录不等于隔离 data 目录：${endpoint.dataDir}`)
    if (!fs.existsSync(path.join(dataDir, '_meta.json'))) throw new VerificationError(`backend-rs 未在隔离目录写入数据：${dataDir}`)

    browser = await launchBrowser({ userDataDir: path.join(tempDir, 'ui-property-browser-profile') })
    connection = await browser.openBlankPage()
    diagnostics = await enableDiagnostics(connection)
    await navigate(connection, `http://127.0.0.1:${webPort}/`)
    await waitForExpression(
      connection,
      `(() => {
        const topbar = document.querySelector('[data-area="topbar"]')
        const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
        return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
      })()`,
      { label: '页面挂载并连上 backend-rs', timeoutMs: 30_000 },
    )
    await assertHealth(connection, diagnostics, '启动')

    const rng = createRandom(options.seed)
    trace.push({ step: 0, action: 'setup', detail: `seed=${options.seed} steps=${options.steps}` })
    const setupFolder = await createFolderViaUi(connection, rng)
    await assertHealth(connection, diagnostics, '初始化收藏夹')
    trace.push({ step: 0, action: 'setup-create-folder', detail: setupFolder })

    for (let step = 1; step <= options.steps; step += 1) {
      currentStep = step
      await closeTransientUi(connection)
      const operation = rng.pick(OPERATIONS)
      currentAction = operation.name
      const result = normalizeOperationResult(await operation.run(connection, rng))
      await delay(120)
      await assertHealth(connection, diagnostics, `step ${step} ${operation.name}`)
      trace.push({ step, action: operation.name, detail: result.detail, skipped: result.detail.startsWith('skip:') })
    }

    await closeTransientUi(connection)
    currentAction = 'settle'
    await delay(400)
    await assertHealth(connection, diagnostics, '收尾')

    const report = buildReport({
      ok: true,
      error: null,
      seed: options.seed,
      steps: options.steps,
      startedAt,
      endpoint,
      webPort,
      leaseId,
      instance,
      dataDir,
      trace,
      diagnostics,
    })
    const reportPath = writeReport(evidenceDir, 'ui-property-report.json', report)
    for (const entry of trace) console.log(`[verify-ui-property] trace #${entry.step} ${entry.action} | ${printableDetail(entry.detail)}`)
    console.log(`[verify-ui-property] PASS | seed=${options.seed} steps=${options.steps} report=${reportPath}`)
    printResult({ ok: true, seed: options.seed, steps: options.steps, webPort, leaseId, instance, trace, reportPath })
  } catch (error) {
    const report = buildReport({
      ok: false,
      error,
      seed: options.seed,
      steps: options.steps,
      failedStep: currentStep,
      startedAt,
      endpoint,
      webPort,
      leaseId,
      instance,
      dataDir,
      trace,
      diagnostics,
    })
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(
          connection,
          `(() => ({
            text: document.body ? document.body.innerText.slice(0, 2000) : '',
            dialogs: document.querySelectorAll('[role="dialog"]').length,
            menus: document.querySelectorAll('[role="menu"]').length,
            navButtons: document.querySelectorAll('nav button').length,
            navText: Array.from(document.querySelectorAll('nav button')).map((node) => (node.textContent || '').trim()),
            activeTag: document.activeElement ? document.activeElement.tagName : null,
          }))()`,
        )
      } catch {
        // 页面可能已关闭。
      }
    }
    report.pageSnapshot = pageSnapshot
    let reportPath = null
    try {
      reportPath = writeReport(evidenceDir, 'ui-property-report.json', report)
    } catch (writeError) {
      console.error(`[verify-ui-property] 证据写入失败：${writeError.message}`)
    }
    console.error(`[verify-ui-property] FAIL | seed=${options.seed} step=${currentStep} action=${currentAction} | ${error instanceof Error ? error.message : String(error)}`)
    for (const entry of trace) console.error(`[verify-ui-property] trace #${entry.step} ${entry.action} | ${printableDetail(entry.detail)}`)
    if (pageSnapshot) console.error(`[verify-ui-property] 页面快照：${JSON.stringify(pageSnapshot)}`)
    if (reportPath) console.error(`[verify-ui-property] report=${reportPath}`)
    printResult({
      ok: false,
      seed: options.seed,
      steps: options.steps,
      failedStep: currentStep,
      action: currentAction,
      error: String(error instanceof Error ? error.message : error),
      trace,
      webPort,
      leaseId,
      instance,
      reportPath,
    })
    process.exitCode = 1
  } finally {
    diagnostics?.dispose()
    connection?.close()
    if (browser) await browser.close()
  }
}

function printResult(payload) {
  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(payload)}\n`)
}

/* ------------------------------------------------------------------ */
/* 外层编排                                                            */
/* ------------------------------------------------------------------ */

async function ensureBackend(root, options) {
  try {
    return await ensureBackendBinary(root, {
      skipBuild: options.skipBuild,
      log: (line) => console.log(`[verify-ui-property] ${line}`),
    })
  } catch (error) {
    if (error instanceof BackendBinaryError) throw new VerificationError(error.message)
    throw error
  }
}

async function runOuter(options) {
  const root = assertRepoRoot(DEFAULT_ROOT)
  const backendBin = await ensureBackend(root, options)
  console.log(`[verify-ui-property] backend=${backendBin} seed=${options.seed} steps=${options.steps}`)
  const before = captureGitStatus(root)

  const eucliInst = process.platform === 'win32' ? 'eucli-inst.exe' : 'eucli-inst'
  const args = [
    'run',
    '--manifest', MANIFEST_PATH,
    '--var', `backend_bin=${backendBin}`,
    '--',
    process.execPath, SCRIPT_PATH, '--inner',
    '--seed', String(options.seed),
    '--steps', String(options.steps),
  ]
  console.log(`[verify-ui-property] > ${eucliInst} ${args.join(' ')}`)
  const run = await runStreaming(eucliInst, args, { cwd: root })

  const result = findResult(run.stdoutLines, RESULT_MARKER)
  if (run.code !== 0) {
    if (result && !result.ok) {
      throw new VerificationError(
        `内层探索失败（seed=${result.seed} step=${result.failedStep} action=${result.action}）：${result.error}`,
      )
    }
    throw new VerificationError(`eucli-inst run 失败（exit=${run.code}${run.signal ? ` signal=${run.signal}` : ''}）`)
  }
  if (!result) throw new VerificationError('内层探索未输出结构化结果')
  if (!result.ok) {
    throw new VerificationError(`内层探索失败：seed=${result.seed} step=${result.failedStep} action=${result.action} ${result.error}`)
  }

  const portClosed = await waitForPortClosed(result.webPort)
  if (!portClosed) throw new VerificationError(`端口未关闭：${result.webPort}`)
  const leases = listLeases()
  const released = assertLeaseReleased(leases, { leaseId: result.leaseId, instance: result.instance })
  const regressions = path.join(root, REGRESSION_DIR)
  if (fs.existsSync(regressions)) throw new VerificationError(`源码树残留 proptest-regressions：${regressions}`)
  const after = captureGitStatus(root)
  if (after !== before) {
    throw new VerificationError(`Git 工作区在探索期间发生变化：\n${after}`)
  }

  console.log(`PASS | 端口关闭 | port=${result.webPort}`)
  console.log(`PASS | 租约释放 | lease=${result.leaseId} ledger=${released.length}`)
  console.log(`PASS | 源码仓零污染 | git status 前后一致且无 proptest-regressions`)
  console.log(`[verify-ui-property] ALL PASS | seed=${result.seed} steps=${result.steps}`)
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-ui-property] 参数错误：${error.message}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }

  try {
    if (options.inner) await runInner(options)
    else await runOuter(options)
  } catch (error) {
    console.error(`[verify-ui-property] ${error instanceof Error ? error.message : String(error)}`)
    if (process.exitCode !== 1) process.exitCode = error instanceof VerificationError ? 1 : 2
  }
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()
