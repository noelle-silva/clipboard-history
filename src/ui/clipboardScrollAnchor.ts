export const TOP_SCROLL_THRESHOLD = 2
export const MAX_SCROLL_ANCHORS = 6
export const SCROLL_ANCHOR_DELTA_EPSILON = 0.5

export type ScrollAnchorItem = {
  key: string
  index: number
  offset: number
}

export type ClipboardScrollAnchorState =
  | { mode: 'top'; scrollTop: number }
  | { mode: 'anchored'; scrollTop: number; anchors: ScrollAnchorItem[] }

export type SurvivingAnchorMatch = {
  anchor: ScrollAnchorItem
  nextIndex: number
}

export type WindowResumeGuardState = {
  hiddenOrBlurred: boolean
  resumeGuardUntil: number
}

export function isWindowResumeGuarded(state: WindowResumeGuardState, now: number): boolean {
  return state.hiddenOrBlurred || now <= state.resumeGuardUntil
}

export function captureScrollAnchorState(
  scrollTop: number,
  candidates: readonly ScrollAnchorItem[],
): ClipboardScrollAnchorState {
  const normalizedScrollTop = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0
  if (normalizedScrollTop <= TOP_SCROLL_THRESHOLD || !candidates.length) {
    return { mode: 'top', scrollTop: 0 }
  }
  return {
    mode: 'anchored',
    scrollTop: normalizedScrollTop,
    anchors: candidates.slice(0, MAX_SCROLL_ANCHORS).map(item => ({
      key: item.key,
      index: item.index,
      offset: item.offset,
    })),
  }
}

export function pickSurvivingAnchor(
  anchors: readonly ScrollAnchorItem[],
  nextKeys: readonly string[],
): SurvivingAnchorMatch | null {
  if (!anchors.length || !nextKeys.length) return null

  const indexByKey = new Map<string, number>()
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i]
    if (!indexByKey.has(key)) indexByKey.set(key, i)
  }

  const matches: SurvivingAnchorMatch[] = []
  for (const anchor of anchors) {
    const nextIndex = indexByKey.get(anchor.key)
    if (nextIndex === undefined) continue
    matches.push({ anchor, nextIndex })
  }
  if (!matches.length) return null

  const hasNonTopSurvivor = matches.some(match => match.anchor.index > 0 && match.nextIndex > 0)
  for (const match of matches) {
    const bumpedToTop = match.anchor.index > 0 && match.nextIndex === 0
    const leapedAheadOfNeighbors = match.anchor.index > 0
      && match.nextIndex < match.anchor.index
      && matches.some(other =>
        other.anchor.index > match.anchor.index
        && (other.nextIndex - match.nextIndex) > (other.anchor.index - match.anchor.index),
      )
    if ((bumpedToTop && hasNonTopSurvivor) || leapedAheadOfNeighbors) continue
    return match
  }

  return null
}

export function computeAnchorScrollDelta(currentOffset: number, targetOffset: number): number {
  if (!Number.isFinite(currentOffset) || !Number.isFinite(targetOffset)) return 0
  const delta = currentOffset - targetOffset
  return Math.abs(delta) > SCROLL_ANCHOR_DELTA_EPSILON ? delta : 0
}

export function clampScrollTop(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight)
  if (!Number.isFinite(scrollTop)) return 0
  return Math.min(maxScrollTop, Math.max(0, scrollTop))
}
