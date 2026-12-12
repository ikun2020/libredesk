import { onMounted, onUnmounted } from 'vue'

// Leave the live end of the thread and rows with asynchronous media or forms
// in normal layout. Edits invalidate the initial measurement for an older row.
export function messageRowSizeKey (message, index, count) {
  if (count <= 50 || index >= count - 12 || message.attachments?.length ||
    message.meta?.is_csat || message.meta?.handoff_form_pending ||
    (message.content_type !== 'text' && /<(?:img|video|audio|iframe)\b/i.test(message.content))) return null
  return message.updated_at || message.edited_at || message.uuid
}

// Keep the real DOM for search, focus and scroll anchors. Allow the browser to
// skip offscreen layout only after the row has a nonzero, measured fallback.
export function useMessageRowSize (container) {
  if (typeof ResizeObserver === 'undefined' || !window.CSS?.supports?.('content-visibility', 'auto') ||
    !CSS.supports('contain-intrinsic-block-size', 'auto 1px')) return {}

  const rows = new Set()
  const pending = new Map()
  let frame = null
  let width = 0
  let widthChanged = false
  const measure = (el) => {
    pending.delete(el)
    el.style.removeProperty('content-visibility')
    el.style.removeProperty('contain-intrinsic-block-size')
    if (rows.has(el)) observer.observe(el)
    else observer.unobserve(el)
  }
  // Changing containment during ResizeObserver delivery can trigger another
  // layout in the same cycle. Batch both enabling and resetting it next frame.
  const applySizes = () => {
    frame = null
    if (widthChanged) {
      widthChanged = false
      rows.forEach(measure)
      return
    }
    for (const [target, height] of pending) {
      target.style.setProperty('contain-intrinsic-block-size', `auto ${height}px`)
      target.style.setProperty('content-visibility', 'auto')
    }
    pending.clear()
  }
  const observer = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      if (target === container.value) {
        if (contentRect.width > 0) {
          if (width && width !== contentRect.width) widthChanged = true
          width = contentRect.width
        }
        continue
      }
      if (!rows.has(target) || !contentRect.height || !contentRect.width) continue
      // The browser remembers later visible sizes. Only watch the container
      // for changes such as rotation that can rewrap every offscreen message.
      observer.unobserve(target)
      pending.set(target, contentRect.height)
    }
    if (frame === null && (widthChanged || pending.size)) frame = requestAnimationFrame(applySizes)
  })
  onMounted(() => observer.observe(container.value))
  onUnmounted(() => {
    observer.disconnect()
    if (frame !== null) cancelAnimationFrame(frame)
  })

  const update = (el, { value, oldValue }) => {
    if (value === oldValue || (!value && !oldValue)) return
    if (value) rows.add(el)
    else rows.delete(el)
    measure(el)
  }
  return {
    mounted: update,
    updated: update,
    beforeUnmount (el) {
      pending.delete(el)
      if (rows.delete(el)) observer.unobserve(el)
    }
  }
}
