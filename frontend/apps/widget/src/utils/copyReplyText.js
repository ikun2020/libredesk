// Embedded WebViews may block the Clipboard API. Supply plain text directly to
// the copy event so the composer and the reader's selection stay untouched.
function copyDuringGesture(text) {
  if (!document.execCommand) return false
  let supplied = false
  const onCopy = event => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.clipboardData) return
    try {
      event.clipboardData.setData('text/plain', text)
      supplied = true
    } catch {
      // Some WebViews expose a read-only clipboard.
    }
  }
  document.addEventListener('copy', onCopy, true)
  try {
    return document.execCommand('copy') === true && supplied
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', onCopy, true)
  }
}

export async function copyReplyText(text) {
  if (typeof text !== 'string' || !text.trim()) return false
  const embedded = window.parent !== window
  if (embedded && copyDuringGesture(text)) return true
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return !embedded && copyDuringGesture(text)
  }
}
