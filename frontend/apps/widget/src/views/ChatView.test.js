// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useChatStore } from '@widget/store/chat.js'
import { useUserStore } from '@widget/store/user.js'
import { useWidgetStore } from '@widget/store/widget.js'
import api from '@widget/api/index.js'
import ConversationsList from '@widget/components/ConversationsList.vue'
import RecentConversationCard from '@widget/components/RecentConversationCard.vue'
import ChatView from './ChatView.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock('@widget/components/MessageInput.vue', () => ({ default: { render: () => h('textarea') } }))
vi.mock('@widget/components/ChatMessages.vue', () => ({
  default: {
    emits: ['open-help-article'],
    render() {
      return h('section', [
        h('a', {
          href: 'https://help.example/zh-CN/articles/download',
          onClick: (event) => {
            event.preventDefault()
            this.$emit('open-help-article', {
              slug: 'download', locale: 'zh-CN', title: 'Download', baseUrl: 'https://help.example'
            }, event.currentTarget)
          }
        }, 'Download')
      ])
    }
  }
}))
vi.mock('@widget/components/ChatHeader.vue', () => ({ default: {
  emits: ['goBack', 'error'],
  render() { return h('button', { 'aria-label': 'Back', onClick: () => this.$emit('goBack') }) }
} }))

const conversations = ['first', 'second'].map(uuid => ({
  uuid, last_message: { content: uuid, created_at: '2026-11-16T10:00:00Z', author: { type: 'agent' } }
}))
const response = uuid => ({ data: { data: { conversation: { uuid }, messages: [] } } })
let chat, widget, app, host, getDetail

beforeEach(() => {
  const pinia = createPinia()
  setActivePinia(pinia)
  chat = useChatStore()
  widget = useWidgetStore()
  useUserStore().setSessionToken('session')
  chat.conversations = conversations
  app = createApp({
    render() {
      if (widget.isChatView) return h(ChatView)
      if (widget.currentView === 'home') return h(RecentConversationCard, { conversation: conversations[0] })
      return h(ConversationsList)
    }
  })
  app.use(pinia)
  app.config.globalProperties.$t = key => key
  host = document.createElement('div')
  app.mount(host)
  getDetail = vi.spyOn(api, 'getChatConversation')
})

afterEach(() => {
  app.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('reads the shared article in the conversation and returns to the same composer', async () => {
  const getArticle = vi.spyOn(api, 'getHelpArticle').mockResolvedValue({
    data: { data: { slug: 'download', locale: 'zh-CN', title: '下载客户端' } }
  })
  chat.setCurrentConversation({ uuid: 'first' })
  widget.navigateToChat()
  await nextTick()
  const composer = host.querySelector('textarea')
  composer.value = 'Unsent reply'
  host.querySelector('section a').click()
  await vi.waitFor(() => {
    expect(host.querySelector('iframe')?.getAttribute('src')).toBe(
      'https://help.example/zh-CN/articles/download?embed=1'
    )
  })
  expect(getArticle).toHaveBeenCalledExactlyOnceWith('download', 'zh-CN')
  expect(composer.closest('.invisible')).toBeTruthy()
  host.querySelector('[aria-label="globals.messages.goBack"]').click()
  await nextTick()
  expect(host.querySelector('iframe')).toBeNull()
  expect(host.querySelector('textarea')).toBe(composer)
  expect(composer.closest('.invisible')).toBeNull()
  expect(composer.value).toBe('Unsent reply')
  expect(chat.currentConversation.uuid).toBe('first')
})

test.each([false, true])('opening history only allows typing after its retry succeeds (pre-chat form %s)', async enabled => {
  widget.config = { prechat_form: { enabled, fields: [{ enabled: true }] } }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let fail
  getDetail.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    .mockResolvedValueOnce(response('first'))
  host.querySelector('button').click()
  await nextTick()
  expect(host.textContent).toContain('globals.terms.loading')
  expect(host.querySelector('textarea, form')).toBeNull()
  fail(new Error('offline'))
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).toBeTruthy())
  expect(host.querySelector('textarea, form')).toBeNull()
  Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('globals.terms.tryAgain')).click()
  await vi.waitFor(() => expect(host.querySelector('textarea')).toBeTruthy())
  expect(getDetail.mock.calls).toEqual([['first'], ['first']])
  expect(chat.currentConversation.uuid).toBe('first')
  expect(host.querySelector('form')).toBeNull()
})

test('returning to the list and opening another conversation ignores an older failed request', async () => {
  const load = vi.spyOn(chat, 'loadConversation')
  let failFirst
  getDetail.mockImplementationOnce(() => new Promise((_, reject) => { failFirst = reject }))
    .mockResolvedValueOnce(response('second'))
  widget.navigateToMessages()
  await nextTick()
  host.querySelectorAll('button')[0].click()
  await nextTick()
  host.querySelector('[aria-label="Back"]').click()
  await nextTick()
  host.querySelectorAll('button')[1].click()
  await vi.waitFor(() => expect(chat.currentConversation.uuid).toBe('second'))
  failFirst(new Error('offline'))
  expect(await load.mock.results[0].value).toBe(false)
  await nextTick()
  expect(widget.isChatView).toBe(true)
  expect(chat.currentConversation.uuid).toBe('second')
  expect(host.querySelector('textarea')).toBeTruthy()
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

test('pastes an image into the first message form and sends it only after valid contact details and confirmation', async () => {
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:pre-chat-image')
    static revokeObjectURL = vi.fn()
  })
  const init = vi.spyOn(api, 'initChatConversation')
    .mockRejectedValueOnce(new Error('Upload failed'))
    .mockResolvedValueOnce(response('new-thread'))
  const image = new File(['screenshot'], 'screenshot.png', { type: 'image/png' })
  const pasteImage = () => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { files: [image] } })
    host.querySelector('textarea').dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }

  useUserStore().clearSessionToken()
  widget.config = {
    features: { file_upload: true },
    prechat_form: {
      enabled: true,
      fields: [{ key: 'name', type: 'text', label: 'Name', enabled: true, required: true }]
    }
  }
  widget.navigateToChat()
  const start = await vi.waitFor(() => {
    const button = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent.includes('widget.prechatForm.startChat')
    )
    expect(button).toBeTruthy()
    return button
  })
  expect(start.disabled).toBe(true)
  pasteImage()
  await nextTick()
  expect(host.querySelector('img[src="blob:pre-chat-image"]')).toBeTruthy()
  expect(start.disabled).toBe(true)
  expect(init).not.toHaveBeenCalled()

  const name = host.querySelector('input[name="name"]')
  name.value = 'Visitor'
  name.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(start.disabled).toBe(false)
  start.click()
  await vi.waitFor(() => expect(init).toHaveBeenCalledExactlyOnceWith(
    { message: '', form_data: { name: 'Visitor' } }, [image]
  ))
  await vi.waitFor(() => expect(start.disabled).toBe(false))
  expect(host.querySelector('img[src="blob:pre-chat-image"]')).toBeTruthy()
  expect(name.value).toBe('Visitor')
  start.click()
  await vi.waitFor(() => expect(chat.currentConversation.uuid).toBe('new-thread'))
  expect(init).toHaveBeenCalledTimes(2)
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pre-chat-image')
})
