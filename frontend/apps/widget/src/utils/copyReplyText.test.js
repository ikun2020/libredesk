// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyReplyText } from './copyReplyText.js'

const code = 'LN7JvPGE'
let writeText, setData

function dispatchCopy() {
  const event = new Event('copy', { cancelable: true, bubbles: true })
  Object.defineProperty(event, 'clipboardData', { value: { setData } })
  document.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined)
  setData = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  document.execCommand = vi.fn(dispatchCopy)
})

afterEach(() => {
  delete document.execCommand
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('copies only the requested text synchronously inside an iframe and leaves the draft alone', async () => {
  vi.stubGlobal('parent', {})
  const draft = document.body.appendChild(document.createElement('textarea'))
  draft.value = 'unfinished draft'
  draft.focus()
  draft.setSelectionRange(2, 6)
  const copied = copyReplyText(code)
  expect(document.execCommand).toHaveBeenCalledExactlyOnceWith('copy')
  expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', code)
  expect(await copied).toBe(true)
  expect(writeText).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(draft)
  expect([draft.selectionStart, draft.selectionEnd]).toEqual([2, 6])
  expect(dispatchCopy()).toBe(false)
})

it('uses the Clipboard API outside an iframe and falls back on rejection', async () => {
  const text = 'first\n  second'
  expect(await copyReplyText(text)).toBe(true)
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text)
  expect(document.execCommand).not.toHaveBeenCalled()
  writeText.mockRejectedValue(new Error('denied'))
  expect(await copyReplyText(text)).toBe(true)
  expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', text)
})

it('tries the Clipboard API if the WebView throws and removes the temporary listener', async () => {
  vi.stubGlobal('parent', {})
  document.execCommand.mockImplementation(() => { throw new Error('unsupported') })
  expect(await copyReplyText(code)).toBe(true)
  expect(writeText).toHaveBeenCalledExactlyOnceWith(code)
  expect(dispatchCopy()).toBe(false)
})

it('never reports success when neither path wrote the reply', async () => {
  vi.stubGlobal('parent', {})
  writeText.mockRejectedValue(new Error('denied'))
  document.execCommand.mockReturnValueOnce(true)
  expect(await copyReplyText(code)).toBe(false)
  setData.mockImplementation(() => { throw new Error('blocked') })
  expect(await copyReplyText(code)).toBe(false)
  expect(dispatchCopy()).toBe(false)
})
