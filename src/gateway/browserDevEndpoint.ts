import type { DirectBackgroundEndpoint } from '../ui/directClient'

// 浏览器直连模式专用：从 Vite 开发中间件读取真实 backend-rs 端点。
// 只在 dev-web-harness 设置 CLIPBOARD_HISTORY_BROWSER_DIRECT=1 时通过别名接管
// @tauri-apps/api，正常 Tauri 外壳与生产构建都不会加载本模块。

export type BrowserDevEndpoint = DirectBackgroundEndpoint & {
  dataDir: string
}

const DEV_ENDPOINT_PATH = '/__clipboard_history_dev_endpoint'
const WEBSOCKET_PATTERN = /^ws:\/\/127\.0\.0\.1:\d+$/i
const IMAGE_BASE_PATTERN = /^http:\/\/127\.0\.0\.1:\d+\/images$/i

export async function loadBrowserDevEndpoint(): Promise<BrowserDevEndpoint> {
  const response = await fetch(DEV_ENDPOINT_PATH, { cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`浏览器直连端点不可用（HTTP ${response.status}）`)
  }
  const payload: unknown = await response.json()
  if (!payload || typeof payload !== 'object') {
    throw new Error('浏览器直连端点响应不完整')
  }
  const record = payload as Record<string, unknown>
  const url = String(record.url || '')
  const token = String(record.token || '')
  const imageBaseUrl = String(record.imageBaseUrl || '')
  const dataDir = String(record.dataDir || '')
  if (!WEBSOCKET_PATTERN.test(url)) throw new Error('浏览器直连端点必须是本机 WebSocket 地址')
  if (!IMAGE_BASE_PATTERN.test(imageBaseUrl)) throw new Error('浏览器直连图片服务地址不合法')
  if (!token) throw new Error('浏览器直连端点缺少会话令牌')
  if (!dataDir) throw new Error('浏览器直连端点缺少数据目录')
  return { url, token, imageBaseUrl, dataDir }
}
