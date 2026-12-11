// backend-rs WebSocket RPC 最小客户端：请求/响应按 id 配对。
// 纯 Node ESM，零第三方依赖（使用 Node 全局 WebSocket）。
import { VerificationError } from './errors.mjs'

export class BackendRpcClient {
  static async connect(url, token, { timeoutMs = 10_000 } = {}) {
    const socket = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new VerificationError('后台 WebSocket 连接超时')), timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new VerificationError('后台 WebSocket 连接失败'))
      }, { once: true })
    })
    return new BackendRpcClient(socket)
  }

  constructor(socket) {
    this.socket = socket
    this.sequence = 0
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      let frame
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (frame?.type !== 'response') return
      const entry = this.pending.get(String(frame.id || ''))
      if (!entry) return
      this.pending.delete(entry.id)
      clearTimeout(entry.timer)
      if (frame.ok) entry.resolve(frame.result)
      else entry.reject(new VerificationError(String(frame.error?.message || '后台请求失败')))
    })
    socket.addEventListener('close', () => this.rejectAll(new VerificationError('后台 WebSocket 已关闭')))
  }

  request(method, params = {}, { timeoutMs = 15_000 } = {}) {
    const id = `verify-testdata-${Date.now()}-${++this.sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new VerificationError(`后台请求超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { id, resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, type: 'request', method, params }))
    })
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  close() {
    try {
      this.socket.close()
    } catch {
      // 已关闭。
    }
  }
}
