// innerText includes rendered line breaks that a DOM Range can omit. Count
// non-whitespace characters to match the pressed word across inline markup.
function offsetAt(body, text, x, y) {
  const doc = body.ownerDocument
  const caret = doc.caretPositionFromPoint?.(x, y)
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y)
  const node = caret?.offsetNode ?? range?.startContainer
  if (!node || !body.contains(node)) return -1

  const prefix = doc.createRange()
  prefix.selectNodeContents(body)
  prefix.setEnd(node, caret?.offset ?? range.startOffset)
  let remaining = prefix.toString().replace(/\s/g, '').length
  let index = 0
  while (remaining && index < text.length) {
    if (!/\s/.test(text[index])) remaining--
    index++
  }
  return index
}

const codeLabel = /(?:邀请码|邀請碼|验证码|驗證碼|兑换码|激活码|invite code|verification code)\s*(?:是|为|is)?[\s:：*]*$/i

export function replySelection(body, x, y) {
  const text = (body.innerText ?? body.textContent).trim()
  const codes = []
  for (const match of text.matchAll(/[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g)) {
    const value = match[0]
    const start = match.index
    const end = start + value.length
    const labeled = codeLabel.test(text.slice(Math.max(0, start - 40), start))
    if (value.length < 4 || (!labeled && (!/[a-z]/i.test(value) || !/\d/.test(value)))) continue
    // Don't extract a fragment of a URL or email address.
    if (/[./@=?#&]/.test(text[start - 1]) || /^(?:[/@=?#&]|\.\w)/.test(text.slice(end, end + 2))) continue
    codes.push({ start, end, labeled })
  }

  // Prefer the code under the finger. A press on the explanation can still
  // select a unique labeled code, even when the message includes an order ID.
  if (codes.length > 1) {
    const offset = offsetAt(body, text, x, y)
    const hit = codes.find(code => offset >= code.start && offset <= code.end)
    if (hit) return { text, start: hit.start, end: hit.end }
  }
  const candidates = codes.length > 1 ? codes.filter(code => code.labeled) : codes
  if (candidates.length === 1) return { text, start: candidates[0].start, end: candidates[0].end }
  return { text, start: 0, end: text.length }
}
