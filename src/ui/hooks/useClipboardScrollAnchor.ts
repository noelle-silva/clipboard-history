import * as React from 'react'
import { CLIPBOARD_PAGE_SIZE } from '../../shared/constants'
import {
  captureScrollAnchorState,
  clampScrollTop,
  computeAnchorScrollDelta,
  MAX_SCROLL_ANCHORS,
  pickSurvivingAnchor,
  TOP_SCROLL_THRESHOLD,
  type ClipboardScrollAnchorState,
  type ScrollAnchorItem,
} from '../clipboardScrollAnchor'
import { clipboardItemDomId } from './useClipboardKeyboardSelection'

const PROGRAMMATIC_SCROLL_GUARD_MS = 140
const WINDOW_RESUME_GUARD_MS = 220
const TRAILING_ANCHOR_LOOKAHEAD = 2

function getContentScrollViewport(): HTMLElement | null {
  const root = document.querySelector('[data-area="content"]')
  return root instanceof HTMLElement ? root : null
}

function collectVisibleAnchorCandidates(
  viewport: HTMLElement,
  listElement: HTMLElement,
): ScrollAnchorItem[] {
  const vpRect = viewport.getBoundingClientRect()
  if (vpRect.height <= 0) return []

  const nodes = listElement.querySelectorAll<HTMLElement>('[data-clipboard-key]')
  const candidates: ScrollAnchorItem[] = []
  let trailingRemaining = TRAILING_ANCHOR_LOOKAHEAD
  let sawVisible = false

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    const key = node.dataset.clipboardKey
    if (!key) continue
    const rect = node.getBoundingClientRect()
    const isVisible = rect.bottom > vpRect.top && rect.top < vpRect.bottom

    if (isVisible) {
      sawVisible = true
      candidates.push({ key, index: i, offset: rect.top - vpRect.top })
    } else if (sawVisible && trailingRemaining > 0) {
      trailingRemaining -= 1
      candidates.push({ key, index: i, offset: rect.top - vpRect.top })
    } else if (sawVisible) {
      break
    }

    if (candidates.length >= MAX_SCROLL_ANCHORS) break
  }

  return candidates
}

function blurFocusedElementInside(container: HTMLElement | null) {
  if (!container) return
  const active = document.activeElement
  if (active instanceof HTMLElement && container.contains(active)) {
    active.blur()
  }
}

export function useClipboardScrollAnchor(params: {
  itemKeys: string[]
  visibleKeys: string[]
  total: number
  maxHistory: number
  searchQuery: string
  bootStatus: 'booting' | 'ready' | 'error'
  setClipboardLimit(limit: number): void
}) {
  const { itemKeys, visibleKeys, total, maxHistory, searchQuery, bootStatus, setClipboardLimit } = params
  const listContainerRef = React.useRef<HTMLDivElement | null>(null)
  const anchorStateRef = React.useRef<ClipboardScrollAnchorState>({ mode: 'top', scrollTop: 0 })
  const programmaticScrollRef = React.useRef<{ target: number; until: number } | null>(null)
  const windowInactiveRef = React.useRef(false)
  const resumeTimerRef = React.useRef<number | null>(null)
  const prevSearchQueryRef = React.useRef(searchQuery)

  const latestRef = React.useRef({
    itemKeys,
    visibleCount: visibleKeys.length,
    total,
    maxHistory,
    setClipboardLimit,
  })
  latestRef.current = {
    itemKeys,
    visibleCount: visibleKeys.length,
    total,
    maxHistory,
    setClipboardLimit,
  }

  const visibleSignature = React.useMemo(() => visibleKeys.join('\n'), [visibleKeys])

  const applyScrollTop = React.useCallback((viewport: HTMLElement, nextScrollTop: number) => {
    const clamped = clampScrollTop(nextScrollTop, viewport.scrollHeight, viewport.clientHeight)
    if (Math.abs(viewport.scrollTop - clamped) <= 0.5) return
    programmaticScrollRef.current = {
      target: clamped,
      until: performance.now() + PROGRAMMATIC_SCROLL_GUARD_MS,
    }
    viewport.scrollTop = clamped
  }, [])

  const captureAnchor = React.useCallback(() => {
    if (document.visibilityState === 'hidden') return
    const viewport = getContentScrollViewport()
    const listElement = listContainerRef.current
    if (!viewport || !listElement || viewport.clientHeight <= 0) return

    const candidates = collectVisibleAnchorCandidates(viewport, listElement)
    anchorStateRef.current = captureScrollAnchorState(viewport.scrollTop, candidates)
  }, [])

  const restoreAnchor = React.useCallback((options?: { refreshAfterRestore?: boolean; enforceTop?: boolean }) => {
    if (document.visibilityState === 'hidden') return
    const viewport = getContentScrollViewport()
    if (!viewport || viewport.clientHeight <= 0) return

    const state = anchorStateRef.current
    if (state.mode === 'top') {
      if (options?.enforceTop && viewport.scrollTop > TOP_SCROLL_THRESHOLD) {
        applyScrollTop(viewport, 0)
      }
      return
    }

    const { itemKeys: currentKeys, visibleCount, total: currentTotal, maxHistory: currentMax, setClipboardLimit: updateLimit } = latestRef.current
    const match = pickSurvivingAnchor(state.anchors, currentKeys)

    if (!match) {
      applyScrollTop(viewport, state.scrollTop)
      if (options?.refreshAfterRestore) captureAnchor()
      return
    }

    if (match.nextIndex >= visibleCount && match.nextIndex < currentTotal) {
      const nextLimit = Math.min(currentMax, Math.max(match.nextIndex + 1, visibleCount + CLIPBOARD_PAGE_SIZE), currentTotal)
      if (nextLimit > visibleCount) {
        updateLimit(nextLimit)
        return
      }
    }

    const anchorElement = document.getElementById(clipboardItemDomId(match.anchor.key))
    if (!anchorElement) {
      applyScrollTop(viewport, state.scrollTop)
      return
    }

    const vpRect = viewport.getBoundingClientRect()
    const elRect = anchorElement.getBoundingClientRect()
    const delta = computeAnchorScrollDelta(elRect.top - vpRect.top, match.anchor.offset)
    if (delta !== 0) {
      applyScrollTop(viewport, viewport.scrollTop + delta)
    }

    if (options?.refreshAfterRestore) {
      captureAnchor()
    }
  }, [applyScrollTop, captureAnchor])

  const captureAnchorNow = React.useCallback(() => {
    windowInactiveRef.current = false
    programmaticScrollRef.current = null
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current)
      resumeTimerRef.current = null
    }
    captureAnchor()
  }, [captureAnchor])

  React.useLayoutEffect(() => {
    if (bootStatus !== 'ready') return
    const viewport = getContentScrollViewport()

    if (prevSearchQueryRef.current !== searchQuery) {
      prevSearchQueryRef.current = searchQuery
      anchorStateRef.current = { mode: 'top', scrollTop: 0 }
      if (viewport) applyScrollTop(viewport, 0)
      return
    }

    if (!visibleKeys.length) return
    if (anchorStateRef.current.mode === 'anchored') {
      restoreAnchor({ refreshAfterRestore: true })
    }
  }, [applyScrollTop, bootStatus, restoreAnchor, searchQuery, visibleKeys.length, visibleSignature])

  React.useEffect(() => {
    const viewport = getContentScrollViewport()
    if (!viewport) return

    const clearResumeTimer = () => {
      if (resumeTimerRef.current !== null) {
        window.clearTimeout(resumeTimerRef.current)
        resumeTimerRef.current = null
      }
    }

    const unlockUserScroll = () => {
      windowInactiveRef.current = false
      clearResumeTimer()
    }

    const onScroll = () => {
      if (document.visibilityState === 'hidden' || viewport.clientHeight <= 0) return

      const guard = programmaticScrollRef.current
      if (guard) {
        const withinGuard = performance.now() <= guard.until
        if (withinGuard && Math.abs(viewport.scrollTop - guard.target) <= 2) {
          programmaticScrollRef.current = null
          return
        }
        if (!withinGuard) {
          programmaticScrollRef.current = null
        }
      }

      if (windowInactiveRef.current) {
        restoreAnchor({ enforceTop: true })
        return
      }

      captureAnchor()
    }

    const onUserScrollIntent = () => {
      unlockUserScroll()
    }

    const onUserKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'PageUp'
        || event.key === 'PageDown'
        || event.key === 'Home'
        || event.key === 'End'
        || event.key === 'ArrowUp'
        || event.key === 'ArrowDown'
      ) {
        unlockUserScroll()
      }
    }

    const onWindowHideOrBlur = () => {
      if (!windowInactiveRef.current) captureAnchor()
      blurFocusedElementInside(listContainerRef.current)
      windowInactiveRef.current = true
      clearResumeTimer()
    }

    let raf1 = 0
    let raf2 = 0
    const onWindowShowOrFocus = () => {
      if (document.visibilityState === 'hidden') return
      blurFocusedElementInside(listContainerRef.current)
      windowInactiveRef.current = true
      clearResumeTimer()
      restoreAnchor({ enforceTop: true })
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
      raf1 = window.requestAnimationFrame(() => {
        restoreAnchor({ enforceTop: true })
        raf2 = window.requestAnimationFrame(() => {
          restoreAnchor({ enforceTop: true })
        })
      })
      resumeTimerRef.current = window.setTimeout(() => {
        resumeTimerRef.current = null
        windowInactiveRef.current = false
      }, WINDOW_RESUME_GUARD_MS)
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') onWindowHideOrBlur()
      else onWindowShowOrFocus()
    }

    viewport.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('wheel', onUserScrollIntent, { passive: true })
    window.addEventListener('pointerdown', onUserScrollIntent, { passive: true })
    window.addEventListener('touchstart', onUserScrollIntent, { passive: true })
    window.addEventListener('keydown', onUserKeyDown)
    window.addEventListener('blur', onWindowHideOrBlur)
    window.addEventListener('focus', onWindowShowOrFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      clearResumeTimer()
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
      viewport.removeEventListener('scroll', onScroll)
      window.removeEventListener('wheel', onUserScrollIntent)
      window.removeEventListener('pointerdown', onUserScrollIntent)
      window.removeEventListener('touchstart', onUserScrollIntent)
      window.removeEventListener('keydown', onUserKeyDown)
      window.removeEventListener('blur', onWindowHideOrBlur)
      window.removeEventListener('focus', onWindowShowOrFocus)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [captureAnchor, restoreAnchor])

  const hasRenderedList = bootStatus === 'ready' && visibleKeys.length > 0
  React.useEffect(() => {
    const listElement = listContainerRef.current
    if (!hasRenderedList || !listElement) return

    let loadRaf = 0
    const restoreOnLayoutChange = () => {
      if (anchorStateRef.current.mode === 'anchored') {
        restoreAnchor({ refreshAfterRestore: false })
      }
    }

    const onMediaLoad = (event: Event) => {
      if (!(event.target instanceof HTMLImageElement)) return
      restoreOnLayoutChange()
      window.cancelAnimationFrame(loadRaf)
      loadRaf = window.requestAnimationFrame(restoreOnLayoutChange)
    }

    listElement.addEventListener('load', onMediaLoad, true)

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(restoreOnLayoutChange)
      : null
    observer?.observe(listElement)

    return () => {
      window.cancelAnimationFrame(loadRaf)
      listElement.removeEventListener('load', onMediaLoad, true)
      observer?.disconnect()
    }
  }, [hasRenderedList, restoreAnchor])

  return {
    listContainerRef,
    captureAnchorNow,
  }
}
