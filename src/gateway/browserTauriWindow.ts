// 浏览器直连模式下替代 @tauri-apps/api/window 的最小受控适配：
// 浏览器标签页没有独立窗口控制，全部指令保持无操作以维持界面可渲染。

type BrowserWindowHandle = {
  hide(): Promise<void>
  startDragging(): Promise<void>
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
}

const browserWindow: BrowserWindowHandle = {
  async hide() { return undefined },
  async startDragging() { return undefined },
  async minimize() { return undefined },
  async toggleMaximize() { return undefined },
}

export function getCurrentWindow(): BrowserWindowHandle {
  return browserWindow
}
