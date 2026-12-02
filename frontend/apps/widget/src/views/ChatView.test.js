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
vi.mock('@widget/components/PreChatForm.vue', () => ({ default: { render: () => h('form') } }))
vi.mock('@widget/components/ChatMessages.vue', () => ({ default: { render: () => h('section') } }))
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
  vi.restoreAllMocks()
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
