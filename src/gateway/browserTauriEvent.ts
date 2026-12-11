// 浏览器直连模式下替代 @tauri-apps/api/event 的最小受控适配：
// 纯浏览器没有宿主事件总线，监听注册后返回可安全调用的解绑函数。

export type BrowserUnlistenFn = () => void

export async function listen<T>(
  _event: string,
  _handler: (event: { payload: T }) => void,
): Promise<BrowserUnlistenFn> {
  return () => {}
}
