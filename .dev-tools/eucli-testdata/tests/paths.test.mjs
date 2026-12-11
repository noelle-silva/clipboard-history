import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { REPO_ROOT, validateOutDir } from '../lib/paths.mjs'

function makeTempDir(t, prefix = 'eucli-testdata-paths-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('空路径立即拒绝', () => {
  assert.throws(() => validateOutDir(''), /输出目录不能为空/)
  assert.throws(() => validateOutDir('   '), /输出目录不能为空/)
  assert.throws(() => validateOutDir(null), /输出目录不能为空/)
})

test('仓库源码树内部与包含仓库的目录全部拒绝', () => {
  assert.throws(() => validateOutDir(REPO_ROOT), /仓库源码树/)
  assert.throws(() => validateOutDir(path.join(REPO_ROOT, '.dev-tools')), /仓库源码树/)
  assert.throws(() => validateOutDir(path.dirname(REPO_ROOT)), /仓库源码树/)
})

test('盘符根/文件系统根与系统目录拒绝', () => {
  assert.throws(() => validateOutDir(path.parse(os.tmpdir()).root), /盘符根|仓库源码树/)
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot
    if (systemRoot) assert.throws(() => validateOutDir(systemRoot), /系统目录/)
  } else {
    assert.throws(() => validateOutDir('/etc'), /系统目录/)
  }
})

test('宿主机应用数据目录拒绝', () => {
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || process.env.LOCALAPPDATA
    if (base) {
      assert.throws(
        () => validateOutDir(path.join(base, 'com.fastwindow.clipboardhistory')),
        /应用数据目录/,
      )
    }
  } else {
    const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
    assert.throws(
      () => validateOutDir(path.join(base, 'com.fastwindow.clipboardhistory')),
      /应用数据目录/,
    )
  }
})

test('用户主目录本身拒绝，临时目录子目录放行', (t) => {
  assert.throws(() => validateOutDir(os.homedir()), /用户主目录|应用数据目录/)
  const tempDir = makeTempDir(t)
  const target = path.join(tempDir, 'generated')
  assert.deepEqual(validateOutDir(target), { outDir: path.resolve(target) })
})

test('已存在的文件路径拒绝', (t) => {
  const tempDir = makeTempDir(t)
  const filePath = path.join(tempDir, 'not-a-dir.txt')
  fs.writeFileSync(filePath, 'x')
  assert.throws(() => validateOutDir(filePath), /不是目录/)
})
