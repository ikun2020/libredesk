import { onMounted, onUnmounted } from 'vue'
import { DUO_INNER_MIN_WIDTH, DUO_INNER_MAX_WIDTH, hasIPhoneDuoScreen } from './useIPhoneDuoInbox'

const MIN_DUO_WINDOW_HEIGHT = 320
const isDuoInnerWidth = width => width >= DUO_INNER_MIN_WIDTH && width <= DUO_INNER_MAX_WIDTH

// The visual viewport tracks the space left above an overlay keyboard on iOS.
export function useVisualViewportHeight () {
  const viewport = window.visualViewport
  const property = '--visual-viewport-height'
  const topProperty = '--visual-viewport-page-top'
  const rootStyle = document.documentElement.style
  const previousHeight = rootStyle.getPropertyValue(property)
  const previousTop = rootStyle.getPropertyValue(topProperty)
  let keyboardTop = 0
  let lastDuoLayoutHeight = 0
  let frame = null
  let timers = []
  let fitTimer = null
  let fitAttempted = false
  let restoreFit = null

  const isStandaloneTouch = () =>
    (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) &&
    window.matchMedia('(pointer: coarse)').matches

  const isStandaloneDuo = () => window.devicePixelRatio === 3 &&
    hasIPhoneDuoScreen() && isStandaloneTouch()

  const matchesLayoutWidth = () => viewport &&
    Number.isFinite(viewport.width) && viewport.width > 0 &&
    Math.abs(viewport.width - window.innerWidth) < 1 &&
    Math.abs(viewport.width - document.documentElement.clientWidth) < 1

  const canUpdateAtSubUnitScale = () => {
    // Some standalone resumes leave WebKit reporting a sub-unit scale even
    // though the visual and layout widths still match. Do not freeze the shell
    // at its pre-suspension height in that case. A real pinch/pan changes the
    // visible width or offsets; keep its layout unchanged.
    if (!(viewport?.scale > 0 && viewport.scale < 1 && isStandaloneTouch()) ||
      viewport.offsetTop !== 0 || viewport.offsetLeft !== 0) return false
    if (matchesLayoutWidth()) return true

    // During a Duo transition, layout can return to the inner display while
    // the visual viewport still reports the outer width. Zooming out would
    // widen the visual viewport, so the wide layout height is usable here.
    return isStandaloneDuo() && isDuoInnerWidth(document.documentElement.clientWidth) &&
      viewport.width > 0 && viewport.width < DUO_INNER_MIN_WIDTH
  }

  const isEditable = element => Boolean(
    element?.matches('input, textarea, select, [role="textbox"]') ||
    element?.isContentEditable || element?.closest('[contenteditable="true"], [contenteditable=""]')
  )

  // On the unfolded Duo, a field report measured 867×669 in landscape.
  // After rotation/resume WebKit sometimes reserves the side bar AND the old
  // portrait bar, giving the document itself 867×587 with a zero origin.
  // These measurements identify the defect; they are never applied as CSS sizes.
  const hasDuoStatusBarGap = () => {
    if (Math.abs(window.innerWidth - 867) > 2 || document.hidden || !isStandaloneDuo()) return false
    const { clientHeight } = document.documentElement
    return Math.abs(clientHeight - 587) <= 2 && !isEditable(document.activeElement) &&
      matchesLayoutWidth() && (viewport.scale === 1 || canUpdateAtSubUnitScale()) &&
      Math.abs(window.innerHeight - clientHeight) < 1 && Math.abs(viewport.height - clientHeight) < 1 &&
      !viewport.offsetTop && !viewport.offsetLeft && !viewport.pageTop && !viewport.pageLeft &&
      !window.scrollY && !window.scrollX
  }

  const checkDuoFit = () => {
    // A subsequent visit to landscape can encounter a new native inset.
    if (window.innerWidth < DUO_INNER_MIN_WIDTH) fitAttempted = false
    if (fitAttempted || !hasDuoStatusBarGap()) {
      if (fitTimer !== null) window.clearTimeout(fitTimer)
      fitTimer = null
      return
    }
    if (fitTimer !== null) return
    fitTimer = window.setTimeout(() => {
      fitTimer = null
      if (!hasDuoStatusBarGap()) return
      const meta = document.querySelector('meta[name="viewport"]')
      const original = meta?.content
      if (!original || /(?:^|[,;\s])(?:height|viewport-fit)\s*=/i.test(original)) return
      fitAttempted = true
      // Ask WebKit to reconsider the native fit once, then restore the normal
      // inset policy. Only the dimensions it actually returns size the app.
      const temporary = original + ', viewport-fit=cover'
      const undoTimer = window.setTimeout(() => {
        restoreFit()
        update()
      }, 100)
      restoreFit = () => {
        window.clearTimeout(undoTimer)
        if (meta.content === temporary) meta.content = original
        delete meta.dataset.duoFitPending
        restoreFit = null
      }
      meta.dataset.duoFitPending = ''
      meta.content = temporary
    }, 250)
  }

  const updateKeyboardTop = height => {
    const active = document.activeElement
    const editing = isEditable(active)
    const editingShell = editing && document.querySelector('.app-shell')?.contains(active)
    // Keep the current origin during keyboard dismissal, when focus can leave
    // the editor before the viewport expands. A body-portal editor must not
    // reposition the background shell.
    const followsKeyboard = editingShell || (keyboardTop > 0 && !editing)
    keyboardTop = viewport?.scale === 1 && window.matchMedia('(pointer: coarse)').matches &&
      height < document.documentElement.clientHeight && followsKeyboard &&
      Number.isFinite(viewport.pageTop) ? Math.max(0, viewport.pageTop) : 0
    // The wrapper reserves this space in normal flow, including in its parent's
    // height. pageTop is already a document coordinate; do not add scrollY or
    // offsetTop and count WebKit's keyboard pan twice.
    rootStyle.setProperty(topProperty, `${keyboardTop}px`)
  }

  const getDuoHeight = visualHeight => {
    if (!isStandaloneDuo()) return visualHeight
    const { clientWidth, clientHeight } = document.documentElement
    if (isDuoInnerWidth(clientWidth)) {
      // The app switcher can briefly collapse the landscape layout. Never
      // carry its saved height over to the folded or portrait display.
      if (!Number.isFinite(clientHeight) || clientHeight < MIN_DUO_WINDOW_HEIGHT) {
        // A tall keyboard can also resize the layout itself. Honor that size
        // only when both viewports agree, without replacing the full-size baseline.
        const keyboardLayout = isEditable(document.activeElement) && viewport?.scale === 1 &&
          matchesLayoutWidth() && clientHeight >= MIN_DUO_WINDOW_HEIGHT / 2 &&
          Math.abs(visualHeight - clientHeight) < 1 && Math.abs(window.innerHeight - clientHeight) < 1
        return keyboardLayout ? clientHeight : lastDuoLayoutHeight
      }
      lastDuoLayoutHeight = clientHeight
    } else if (!clientWidth || !clientHeight) {
      return visualHeight
    }

    // Either display can retain the other one's visual height after folding.
    // Only follow a shorter viewport while editing or during real keyboard pan.
    const followsKeyboard = viewport?.scale === 1 && matchesLayoutWidth() &&
      visualHeight >= clientHeight / 4 && visualHeight < clientHeight &&
      (isEditable(document.activeElement) || (keyboardTop > 0 && viewport.pageTop > 0))
    return followsKeyboard ? visualHeight : clientHeight
  }

  const update = () => {
    checkDuoFit()
    // Suspended documents can report zero or stale viewport dimensions.
    if (document.hidden) return false
    // Pinch zoom also shrinks visualViewport; keep the existing layout while zoomed.
    if (viewport && viewport.scale !== 1 && !canUpdateAtSubUnitScale()) return false
    const height = getDuoHeight(viewport ? viewport.height : window.innerHeight)
    if (!Number.isFinite(height) || height <= 0) return false
    rootStyle.setProperty(property, `${height}px`)
    updateKeyboardTop(height)
    return true
  }

  const restore = () => {
    if (!update()) return

    // Updating a matching shell height does not authorize resetting zoom/pan.
    if ((viewport && viewport.scale !== 1) || !isStandaloneTouch()) return

    // The app scrolls its inner panes, not the document. iOS can restore a
    // displaced root scroll position after resuming a standalone window. Do not
    // fight keyboard panning or touch any pane's scroll, focus, or draft.
    if (isEditable(document.activeElement) || keyboardTop > 0) return
    if (window.scrollX !== 0 || window.scrollY !== 0) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    }
  }

  const cancelRestore = () => {
    if (frame !== null) window.cancelAnimationFrame(frame)
    frame = null
    timers.forEach(timer => window.clearTimeout(timer))
    timers = []
  }

  const resume = () => {
    cancelRestore()
    if (document.hidden) return
    restore()
    // WebKit may settle its viewport after the lifecycle event without firing
    // resize. Re-read for a bounded period, cancelling when hidden/unmounted.
    frame = window.requestAnimationFrame(() => {
      frame = null
      restore()
    })
    timers = [250, 750].map(delay => window.setTimeout(restore, delay))
  }

  const onVisibilityChange = () => {
    // Focus and keyboard geometry can settle separately across suspension.
    // Recompute panning from current focus on return instead of carrying it over.
    if (document.hidden) {
      cancelDuoFit()
      if (isStandaloneDuo()) keyboardTop = 0
    }
    resume()
  }

  // On Duo the last keyboard animation frame can change the viewport silently.
  // Reuse the bounded, cancellable measurements used for orientation changes.
  const onKeyboardChange = () => {
    if (isStandaloneDuo()) resume()
    else update()
  }

  const cancelDuoFit = () => {
    window.clearTimeout(fitTimer)
    fitTimer = null
    restoreFit?.()
    fitAttempted = false
  }

  onMounted(() => {
    resume()
    viewport?.addEventListener('resize', onKeyboardChange)
    viewport?.addEventListener('scroll', update)
    window.addEventListener('resize', resume)
    window.addEventListener('pageshow', resume)
    window.addEventListener('pagehide', cancelDuoFit)
    window.addEventListener('focus', resume)
    window.addEventListener('orientationchange', resume)
    document.addEventListener('visibilitychange', onVisibilityChange)
    document.addEventListener('focusin', onKeyboardChange)
    document.addEventListener('focusout', onKeyboardChange)
  })

  onUnmounted(() => {
    cancelRestore()
    cancelDuoFit()
    viewport?.removeEventListener('resize', onKeyboardChange)
    viewport?.removeEventListener('scroll', update)
    window.removeEventListener('resize', resume)
    window.removeEventListener('pageshow', resume)
    window.removeEventListener('pagehide', cancelDuoFit)
    window.removeEventListener('focus', resume)
    window.removeEventListener('orientationchange', resume)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    document.removeEventListener('focusin', onKeyboardChange)
    document.removeEventListener('focusout', onKeyboardChange)
    if (previousHeight) rootStyle.setProperty(property, previousHeight)
    else rootStyle.removeProperty(property)
    if (previousTop) rootStyle.setProperty(topProperty, previousTop)
    else rootStyle.removeProperty(topProperty)
  })
}
