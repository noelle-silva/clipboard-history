import { loadBrowserDevEndpoint } from './browserDevEndpoint'

// 浏览器直连模式下替代 @tauri-apps/api/core 的最小受控适配：
// 后台端点改从开发中间件获取，其余宿主命令返回浏览器沙箱里成立的固定值。

type BrowserLaunchInfo = {
  launched: boolean
  standalone: boolean
  mode: string
}

type BrowserDataDirStatus = {
  dataDir: string
  defaultDataDir: string
  configuredDataDir: string | null
  writable: boolean
  error: string | null
}

export async function invoke<T>(command: string, _args?: Record<string, unknown>): Promise<T> {
  switch (command) {
    case 'backend_endpoint':
      return await loadBrowserDevEndpoint() as T
    case 'data_dir_status': {
      const endpoint = await loadBrowserDevEndpoint()
      const status: BrowserDataDirStatus = {
        dataDir: endpoint.dataDir,
        defaultDataDir: endpoint.dataDir,
        configuredDataDir: endpoint.dataDir,
        writable: true,
        error: null,
      }
      return status as T
    }
    case 'fw_initial_command':
      return null as T
    case 'fw_launch_info': {
      const info: BrowserLaunchInfo = { launched: false, standalone: false, mode: 'browser-direct' }
      return info as T
    }
    case 'app_ready':
    case 'hide_to_tray':
      return undefined as T
    default:
      throw new Error(`浏览器直连模式不支持宿主命令：${command}`)
  }
}
