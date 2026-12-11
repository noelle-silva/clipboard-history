import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { devServerPort } from './scripts/lib/launch-config.mjs'

const appDir = path.dirname(fileURLToPath(import.meta.url))
const BROWSER_DIRECT_ENV = 'CLIPBOARD_HISTORY_BROWSER_DIRECT'
const DEV_ENDPOINT_ENV = 'CLIPBOARD_HISTORY_DEV_ENDPOINT'
const VITE_CACHE_DIR_ENV = 'CLIPBOARD_HISTORY_VITE_CACHE_DIR'
const DEV_ENDPOINT_PATH = '/__clipboard_history_dev_endpoint'

// 浏览器直连档专用：由 dev-web-harness 注入真实 backend-rs 连接元数据，
// 仅在 serve 且显式开启时暴露，正常 Tauri 开发与生产构建完全不加载。
function browserDirectDevEndpoint(): Plugin | null {
  if (process.env[BROWSER_DIRECT_ENV] !== '1') return null
  return {
    name: 'clipboard-history-browser-direct-dev-endpoint',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0]
        if (pathname !== DEV_ENDPOINT_PATH) {
          next()
          return
        }
        const payload = process.env[DEV_ENDPOINT_ENV]
        if (!payload) {
          res.statusCode = 503
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: '浏览器直连端点元数据尚未注入' }))
          return
        }
        res.statusCode = 200
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(payload)
      })
    },
  }
}

function browserDirectAliases(): Record<string, string> | undefined {
  if (process.env[BROWSER_DIRECT_ENV] !== '1') return undefined
  return {
    '@tauri-apps/api/core': path.join(appDir, 'src', 'gateway', 'browserTauriCore.ts'),
    '@tauri-apps/api/event': path.join(appDir, 'src', 'gateway', 'browserTauriEvent.ts'),
    '@tauri-apps/api/window': path.join(appDir, 'src', 'gateway', 'browserTauriWindow.ts'),
  }
}

const plugins = [react()]
const devEndpointPlugin = browserDirectDevEndpoint()
if (devEndpointPlugin) plugins.push(devEndpointPlugin)

export default defineConfig({
  clearScreen: false,
  plugins,
  server: {
    host: '127.0.0.1',
    // 端口取自启动配置（launch/launch.local.json 的 devServerPort），缺省 1433。
    port: devServerPort(),
    strictPort: true,
    watch: {
      // 排除 Rust 构建产物与发版目录，避免 chokidar 扫描上万文件拖慢依赖预打包与首屏加载。
      ignored: [
        '**/src-tauri/**',
        '**/backend-rs/**',
        '**/dist/**',
        '**/dist-app/**',
        '**/.tmp/**',
      ],
    },
  },
  // 仅从根 index.html 扫描依赖入口，避免默认全仓 glob 把构建产物目录卷入依赖扫描。
  optimizeDeps: {
    entries: ['index.html'],
  },
  // 隔离沙箱可把 Vite 依赖预构建缓存改道到租约临时目录，避免写进源码树。
  cacheDir: process.env[VITE_CACHE_DIR_ENV] || 'node_modules/.vite',
  resolve: {
    alias: browserDirectAliases(),
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: process.env.TAURI_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: !process.env.TAURI_DEBUG ? 'esbuild' : false,
    sourcemap: !!process.env.TAURI_DEBUG,
  },
})
