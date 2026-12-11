import type { DirectBackgroundEndpoint } from '../ui/directClient'
import { createDirectBackgroundGateway } from './directBackgroundGateway'
import type { ClipboardHistoryGateway } from './types'

export async function createClipboardHistoryGateway(loadEndpoint: () => Promise<DirectBackgroundEndpoint>): Promise<ClipboardHistoryGateway> {
  const background = await createDirectBackgroundGateway(loadEndpoint)
  return {
    state: background.state,
    collections: background.collections,
    clipboard: background.clipboard,
    images: background.images,
    legacy: background.legacy,
    onSnapshot: background.onSnapshot,
    close: background.close,
  }
}
