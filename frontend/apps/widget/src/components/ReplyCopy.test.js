// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { useChatStore } from '@widget/store/chat.js'
import { useWidgetStore } from '@widget/store/widget.js'
import { copyReplyText } from '@widget/utils/copyReplyText.js'
import ChatMessages from './ChatMessages.vue'

vi.mock('@widget/utils/copyReplyText.js', () => ({ copyReplyText: vi.fn() }))

let app, host, dialog, agent, ai, widget

beforeEach(async () => {
  vi.useFakeTimers()
  copyReplyText.mockReset().mockResolvedValue(true)
  const pinia = createPinia()
  widget = useWidgetStore(pinia)
  widget.updateConfig({ notice_banner: { enabled: false } })
  widget.setOpen(true)
  const chat = useChatStore(pinia)
  vi.spyOn(chat, 'updateCurrentConversationLastSeen').mockResolvedValue()
  chat.setCurrentConversation({ uuid: 'conversation' })
  function message(id, type, content, content_type = 'text') {
    return { uuid: String(id), id, author: { id, type }, content_type, content, created_at: '2026-11-17T10:00:00Z' }
  }
  chat.replaceMessages([
    message(1, 'visitor', 'question'),
    message(2, 'contact', 'follow-up'),
    message(3, 'agent', '<p><br></p>', 'html'),
    { ...message(4, 'agent', '<p>邀请码是：<strong>LN7JvPGE</strong>。</p>', 'html'), edited_at: '2026-11-17T10:01:00Z' },
    message(5, 'ai_assistant', '请复制激活码：XY8QQ567。')
  ])
  app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  host = document.body.appendChild(document.createElement('div'))
  app.mount(host)
  await nextTick()
  agent = host.querySelector('[data-message-uuid="4"] [data-reply-text]')
  ai = host.querySelector('[data-message-uuid="5"] [data-reply-text]')
  dialog = host.querySelector('dialog')
  dialog.showModal = vi.fn(() => { dialog.open = true })
  dialog.close = vi.fn(() => { dialog.open = false })
})

afterEach(() => {
  app.unmount()
  host.remove()
  window.getSelection().removeAllRanges()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function pointer(target, type, clientX = 5, pointerType = 'touch', button = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 6, button })
  Object.assign(event, { pointerType, isPrimary: true })
  target.dispatchEvent(event)
  return event
}

async function hold(target) {
  pointer(target, 'pointerdown')
  await vi.advanceTimersByTimeAsync(450)
  pointer(target, 'pointerup')
}

it('selects the invitation code alone, supports re-selection, and copies the whole AI reply', async () => {
  expect(host.querySelectorAll('[data-reply-text]')).toHaveLength(2)
  expect(dialog.querySelector('textarea')).toBeNull()
  await hold(agent.querySelector('strong'))
  expect(dialog.open).toBe(true)
  const field = dialog.querySelector('textarea')
  expect(field.value).toBe('邀请码是：LN7JvPGE。')
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('LN7JvPGE')
  const release = new Event('touchend', { bubbles: true, cancelable: true })
  agent.dispatchEvent(release)
  expect(release.defaultPrevented).toBe(true)
  const [, whole, selected] = dialog.querySelectorAll('button')
  selected.click()
  await nextTick()
  expect(copyReplyText).toHaveBeenCalledWith('LN7JvPGE')
  expect(dialog.open).toBe(false)

  await hold(agent)
  field.setSelectionRange(0, 3)
  field.dispatchEvent(new Event('select'))
  selected.click()
  await nextTick()
  expect(copyReplyText).toHaveBeenLastCalledWith('邀请码')

  await hold(ai)
  whole.click()
  expect(copyReplyText).toHaveBeenLastCalledWith('请复制激活码：XY8QQ567。')
})

it('preserves ordinary taps, scrolling and links, and cancels pending gestures when closed', async () => {
  pointer(agent, 'pointerdown')
  pointer(agent, 'pointerup')
  await vi.advanceTimersByTimeAsync(500)
  pointer(ai, 'pointerdown')
  pointer(ai, 'pointermove', 40)
  await vi.advanceTimersByTimeAsync(500)
  const link = agent.appendChild(document.createElement('a'))
  await hold(link)
  pointer(agent, 'pointerdown')
  widget.setOpen(false)
  await vi.advanceTimersByTimeAsync(500)
  expect(dialog.showModal).not.toHaveBeenCalled()
  expect(copyReplyText).not.toHaveBeenCalled()
})

it('leaves desktop hover, drag selection and right-click native without copy buttons', async () => {
  const code = agent.querySelector('strong')
  pointer(code, 'pointerover', 5, 'mouse')
  await nextTick()
  expect(host.querySelectorAll('[data-message-uuid] button')).toHaveLength(0)
  expect(pointer(code, 'pointerdown', 5, 'mouse').defaultPrevented).toBe(false)
  await vi.advanceTimersByTimeAsync(500)
  expect(pointer(code, 'pointermove', 40, 'mouse').defaultPrevented).toBe(false)
  const range = document.createRange()
  range.selectNodeContents(code)
  window.getSelection().addRange(range)
  expect(pointer(code, 'pointerup', 40, 'mouse').defaultPrevented).toBe(false)
  pointer(code, 'pointerdown', 40, 'mouse', 2)
  expect(pointer(code, 'contextmenu', 40, 'mouse', 2).defaultPrevented).toBe(false)
  pointer(code, 'pointerup', 40, 'mouse', 2)
  expect(window.getSelection().toString()).toBe('LN7JvPGE')
  expect(dialog.showModal).not.toHaveBeenCalled()
  expect(copyReplyText).not.toHaveBeenCalled()
})

it('does not treat a pen as a touch long press', async () => {
  pointer(ai, 'pointerdown', 5, 'pen')
  await vi.advanceTimersByTimeAsync(500)
  pointer(ai, 'pointerup', 5, 'pen')
  expect(dialog.showModal).not.toHaveBeenCalled()
})

it('keeps the touch selection and shows an error when the clipboard is unavailable', async () => {
  copyReplyText.mockResolvedValueOnce(false)
  await hold(agent.querySelector('strong'))
  const field = dialog.querySelector('textarea')
  const selected = dialog.querySelectorAll('button')[2]
  selected.click()
  await vi.advanceTimersByTimeAsync(0)
  expect(copyReplyText).toHaveBeenCalledExactlyOnceWith('LN7JvPGE')
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('[role="alert"]')).toBeTruthy()
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('LN7JvPGE')
  expect(selected.disabled).toBe(false)
})
