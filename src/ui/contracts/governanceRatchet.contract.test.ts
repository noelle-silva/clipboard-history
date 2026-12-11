import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint, type Linter } from 'eslint'
import { describe, expect, it } from 'vitest'
import manifest from './governanceRatchet.json'
import {
  resolveHistoryFiles,
  scanSourceUsage,
  type GovernanceRatchetManifest,
} from './governanceRatchetScan'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const ratchet = manifest as GovernanceRatchetManifest
const historyFiles = resolveHistoryFiles(ratchet)
const USE_EFFECT_HISTORY_FILES = historyFiles.useEffect
const TIMER_HISTORY_FILES = historyFiles.timer
const sourceUsage = scanSourceUsage(repoRoot)
const usageByFile = new Map(sourceUsage.map((entry) => [entry.file, entry]))
const eslint = new ESLint({ cwd: repoRoot })

function governanceMessages(messages: Linter.LintMessage[]): Linter.LintMessage[] {
  return messages.filter(
    (message) => message.ruleId === 'no-restricted-syntax' || message.ruleId === 'no-restricted-imports',
  )
}

async function lintProbe(file: string, sourceText: string): Promise<Linter.LintMessage[]> {
  const results = await eslint.lintText(sourceText, { filePath: path.join(repoRoot, file) })
  return governanceMessages(results[0]?.messages ?? [])
}

function expectGuidance(messages: Linter.LintMessage[], ...snippets: string[]): void {
  const text = messages.map((message) => message.message).join('\n')
  for (const snippet of snippets) expect(text).toContain(snippet)
}

describe('治理棘轮清单', () => {
  const groups = [
    ratchet.useEffectOnlyFiles,
    ratchet.timerOnlyFiles,
    ratchet.useEffectAndTimerFiles,
  ]

  it('三组清单各自无重复且互不重叠', () => {
    for (const group of groups) expect(new Set(group).size).toBe(group.length)
    const allFiles = groups.flat()
    expect(new Set(allFiles).size).toBe(allFiles.length)
  })

  it('登记文件真实存在且确有对应调用，不存在幽灵登记', () => {
    for (const file of ratchet.useEffectOnlyFiles) {
      expect(usageByFile.get(file)?.useEffectCalls ?? 0).toBeGreaterThan(0)
    }
    for (const file of ratchet.timerOnlyFiles) {
      expect(usageByFile.get(file)?.timerCalls ?? 0).toBeGreaterThan(0)
    }
    for (const file of ratchet.useEffectAndTimerFiles) {
      const usage = usageByFile.get(file)
      expect(usage?.useEffectCalls ?? 0).toBeGreaterThan(0)
      expect(usage?.timerCalls ?? 0).toBeGreaterThan(0)
    }
  })

  it('全仓非测试源码的现存调用都已登记在清单内', () => {
    for (const entry of sourceUsage) {
      if (entry.useEffectCalls > 0) expect(USE_EFFECT_HISTORY_FILES).toContain(entry.file)
      if (entry.timerCalls > 0) expect(TIMER_HISTORY_FILES).toContain(entry.file)
    }
  })

  it('全仓调用总次数不超过基线，只允许减少', () => {
    const totals = sourceUsage.reduce(
      (accumulator, entry) => ({
        useEffect: accumulator.useEffect + entry.useEffectCalls,
        timer: accumulator.timer + entry.timerCalls,
      }),
      { useEffect: 0, timer: 0 },
    )
    expect(totals.useEffect).toBeLessThanOrEqual(ratchet.baselineCalls.useEffect)
    expect(totals.timer).toBeLessThanOrEqual(ratchet.baselineCalls.timer)
  })
})

describe('ESLint 负向反证', () => {
  it('非清单文件导入并调用 useEffect 会被拦截且给出根因指引', async () => {
    const messages = await lintProbe(
      'src/ui/contracts/governanceProbe.ts',
      "import { useEffect } from 'react'\nexport function probe() { useEffect(() => { void 0 }, []) }\n",
    )
    expect(messages).toHaveLength(2)
    expect(messages.every((message) => message.severity === 2)).toBe(true)
    expectGuidance(messages, 'useEffect', '渲染期派生计算', 'useSyncExternalStore')
  })

  it('非清单文件调用 React.useEffect 会被拦截', async () => {
    const messages = await lintProbe(
      'src/ui/contracts/governanceProbe.ts',
      "import * as React from 'react'\nexport function probe() { React.useEffect(() => { void 0 }, []) }\n",
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.ruleId).toBe('no-restricted-syntax')
    expectGuidance(messages, 'React.useEffect', 'key 重置组件状态', '受控底层封装')
  })

  it('非清单文件裸调与成员调用原生定时器会被拦截', async () => {
    const messages = await lintProbe(
      'src/ui/contracts/governanceProbe.ts',
      [
        'export function probe() {',
        '  setTimeout(() => { void 0 }, 1)',
        '  window.setInterval(() => { void 0 }, 1)',
        '  requestAnimationFrame(() => { void 0 })',
        '  window.requestIdleCallback(() => { void 0 })',
        '}',
        '',
      ].join('\n'),
    )
    expect(messages).toHaveLength(4)
    expect(messages.every((message) => message.severity === 2)).toBe(true)
    expectGuidance(messages, 'setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', '事件驱动', '受控底层调度封装')
  })

  it('非清单文件导入 @tauri-apps/api/core 会被拦截', async () => {
    const messages = await lintProbe(
      'src/ui/contracts/governanceProbe.ts',
      "import { invoke } from '@tauri-apps/api/core'\nexport function probe() { void invoke('app_ready') }\n",
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.ruleId).toBe('no-restricted-imports')
    expectGuidance(messages, '受控 @tauri-apps 适配隔离', 'hostGateway')
  })

  it('已登记 useEffect 的文件仍拦截定时器', async () => {
    const messages = await lintProbe(
      'src/ui/App.tsx',
      'export function probe() { setTimeout(() => { void 0 }, 1) }\n',
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.ruleId).toBe('no-restricted-syntax')
    expectGuidance(messages, 'setTimeout', '事件驱动')
  })

  it('已登记定时器的文件仍拦截 useEffect', async () => {
    const messages = await lintProbe(
      'src/ui/toast.ts',
      "import * as React from 'react'\nexport function probe() { React.useEffect(() => { void 0 }, []) }\n",
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.ruleId).toBe('no-restricted-syntax')
    expectGuidance(messages, 'React.useEffect', '渲染期派生计算')
  })

  it('清单内对应类别的历史用法不被误报', async () => {
    const appMessages = await lintProbe(
      'src/ui/App.tsx',
      "import * as React from 'react'\nexport function probe() { React.useEffect(() => { void 0 }, []) }\n",
    )
    expect(appMessages).toHaveLength(0)

    const toastMessages = await lintProbe(
      'src/ui/toast.ts',
      'export function probe() { setTimeout(() => { void 0 }, 1) }\n',
    )
    expect(toastMessages).toHaveLength(0)

    const bothMessages = await lintProbe(
      'src/ui/components/SortableDnd.tsx',
      [
        "import * as React from 'react'",
        'export function probe() {',
        '  React.useEffect(() => { void 0 }, [])',
        '  window.setTimeout(() => { void 0 }, 1)',
        '}',
        '',
      ].join('\n'),
    )
    expect(bothMessages).toHaveLength(0)
  })
})
