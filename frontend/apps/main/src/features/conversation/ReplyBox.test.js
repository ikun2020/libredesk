// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref } from 'vue'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents'

const focus = vi.fn()
const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn().mockResolvedValue({}) }))
const draftHtml = ref('')
const draftText = ref('')
const finishDraftSend = vi.fn()
const beginDraftSend = vi.fn(() => finishDraftSend)
const listeners = new Map()
const route = reactive({ params: { uuid: 'conversation-1' } })
const conversationStore = reactive({
  current: { uuid: 'conversation-1', inbox_channel: 'livechat' },
  messages: { loading: true, fetching: true },
  conversationMessages: [],
  draftsReady: Promise.resolve(),
  resolveDraftType: () => 'reply',
  setSelectedDraftType: vi.fn(),
  getMacro: () => ({}),
  addPendingMessage: vi.fn(),
  removePendingMessage: vi.fn(),
  resetMacro: vi.fn()
})

vi.mock('@main/api', () => ({ default: { sendMessage } }))
vi.mock('vue-router', () => ({ useRoute: () => route }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock('@main/stores/conversation', () => ({ useConversationStore: () => conversationStore }))
vi.mock('@main/stores/user', () => ({ useUserStore: () => ({ can: () => true }) }))
vi.mock('@main/stores/inbox', () => ({ useInboxStore: () => ({ inboxes: [] }) }))
vi.mock('@main/stores/notification', () => ({
  useNotificationStore: () => ({ markAssignmentAsReadForConversation: vi.fn() })
}))
vi.mock('@main/composables/useEmitter', () => ({
  useEmitter: () => ({
    on: (event, handler) => listeners.set(event, handler),
    off: (event) => listeners.delete(event),
    emit: vi.fn()
  })
}))
vi.mock('@main/composables/useDraftManager', () => ({
  useDraftManager: () => ({
    htmlContent: draftHtml, textContent: draftText, isLoading: ref(false), beginDraftSend,
    loadedAttachments: ref([]), loadedMacroActions: ref([]), loadedMacroID: ref(0)
  })
}))
vi.mock('@main/composables/useFileUpload', () => ({
  useFileUpload: () => ({ mediaFiles: ref([]), uploadingFiles: ref([]), clearMediaFiles: vi.fn() })
}))
vi.mock('./ReplyBoxContent.vue', async () => ({
  linkifyAgentReply: (await import('./linkifyAgentReply')).linkifyAgentReply,
  default: {
    emits: ['send'],
    props: ['isSending'],
    setup(props, { expose, emit }) {
      const input = ref(null)
      expose({ focus, hasEditorFocus: () => input.value === document.activeElement })
      return () => h('button', {
        ref: input, 'data-testid': 'reply-content', 'data-sending': props.isSending, onClick: () => emit('send')
      })
    }
  }
}))

import ReplyBox from './ReplyBox.vue'

let app
let host
let frameID
const frames = new Map()
const paint = async () => {
  const callbacks = [...frames.values()]
  frames.clear()
  for (const callback of callbacks) callback()
  await nextTick()
  await vi.dynamicImportSettled()
}
const composer = () => host.querySelector('[data-testid="reply-content"]')

beforeEach(async () => {
  focus.mockClear()
  sendMessage.mockClear()
  beginDraftSend.mockClear()
  finishDraftSend.mockReset()
  conversationStore.current.uuid = 'conversation-1'
  route.params.uuid = 'conversation-1'
  draftHtml.value = ''
  draftText.value = ''
  localStorage.removeItem('replyBoxMinimized')
  conversationStore.messages.loading = true
  conversationStore.messages.fetching = true
  frames.clear()
  frameID = 0
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('requestAnimationFrame', (callback) => {
    const id = ++frameID
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id) => frames.delete(id))
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(ReplyBox)
  app.config.globalProperties.$t = (key) => key
  app.mount(host)
  await nextTick()
})

it.each(['reply', 'private_note'])('only turns URLs into links when sending a public reply (%s)', async type => {
  await listeners.get(EMITTER_EVENTS.REPLY_BOX_FOCUS)()
  listeners.get(EMITTER_EVENTS.REPLY_BOX_SET_TYPE)(type)
  draftHtml.value = '<p>example.is</p>'
  draftText.value = 'example.is'
  await nextTick()
  composer().click()

  const isPrivate = type === 'private_note'
  expect(sendMessage).toHaveBeenCalledOnce()
  const [, body] = sendMessage.mock.calls[0]
  expect(body.private).toBe(isPrivate)
  if (isPrivate) expect(body.message).toBe('<p>example.is</p>')
  else expect(body.message).toContain('href="https://example.is/"')
  await nextTick()
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.unstubAllGlobals()
})

describe('pending replies', () => {
  const sendSlowReply = async (fromEditor = true) => {
    let succeed, fail
    sendMessage.mockImplementationOnce(() => new Promise((resolve, reject) => {
      succeed = resolve
      fail = reject
    }))
    await listeners.get(EMITTER_EVENTS.REPLY_BOX_FOCUS)()
    draftHtml.value = '<p>Sending</p>'
    draftText.value = 'Sending'
    await nextTick()
    focus.mockClear()
    if (fromEditor) composer().focus()
    composer().click()
    await nextTick()
    expect(composer().dataset.sending).toBe('true')
    // jsdom does not move focus to the body when inert is applied.
    composer().blur()
    expect(beginDraftSend).toHaveBeenCalledExactlyOnceWith('conversation-1', 'reply')
    return { succeed, fail }
  }

  it('restores keyboard focus once the reply editor is unlocked', async () => {
    const { succeed } = await sendSlowReply()
    expect(focus).not.toHaveBeenCalled()
    succeed({})
    await vi.waitFor(() => expect(focus).toHaveBeenCalledOnce())
    expect(composer().dataset.sending).toBe('false')
  })

  it.each(['another input', 'click elsewhere', 'button send', 'route change'])(
    'does not take focus after a slow send and %s', async action => {
      const { succeed } = await sendSlowReply(action !== 'button send')
      const outside = document.createElement('input')
      host.append(outside)
      if (action === 'another input') outside.focus()
      if (action === 'click elsewhere') host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      if (action === 'route change') route.params.uuid = 'conversation-2'
      succeed({})
      await vi.waitFor(() => expect(composer().dataset.sending).toBe('false'))
      expect(focus).not.toHaveBeenCalled()
      if (action === 'another input') expect(document.activeElement).toBe(outside)
    }
  )

  it('preserves the draft and unlocks the editor if delivery fails', async () => {
    const { fail } = await sendSlowReply()
    expect(draftHtml.value).toBe('<p>Sending</p>')
    composer().click()
    expect(sendMessage).toHaveBeenCalledOnce()
    fail(new Error('offline'))
    await vi.waitFor(() => expect(composer().dataset.sending).toBe('false'))
    expect(finishDraftSend).not.toHaveBeenCalled()
    expect(draftHtml.value).toBe('<p>Sending</p>')
    expect(focus).toHaveBeenCalledOnce()
  })

  it.each(['private note', 'other conversation'])('leaves the %s editable during a slow reply', async other => {
    const { succeed } = await sendSlowReply()
    if (other === 'private note') listeners.get(EMITTER_EVENTS.REPLY_BOX_SET_TYPE)('private_note')
    else conversationStore.current.uuid = route.params.uuid = 'conversation-2'
    await nextTick()
    expect(composer().dataset.sending).toBe('false')
    draftHtml.value = '<p>Next draft</p>'
    conversationStore.resetMacro.mockClear()
    succeed({})
    await vi.waitFor(() => expect(finishDraftSend).toHaveBeenCalledOnce())
    expect(conversationStore.resetMacro).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
    expect(draftHtml.value).toBe('<p>Next draft</p>')
  })
})

describe('deferred reply composer', () => {
  it('waits for the thread to finish loading and paint before mounting the reply editor', async () => {
    await paint()
    expect(composer()).toBeNull()
    expect(frames.size).toBe(0)

    conversationStore.messages.loading = false
    conversationStore.messages.fetching = false
    await nextTick()
    await paint()
    expect(composer()).toBeNull()
    await paint()
    expect(composer()).not.toBeNull()
  })

  it('starts loading and preserves explicit focus when using the reply shortcut early', async () => {
    await listeners.get(EMITTER_EVENTS.REPLY_BOX_FOCUS)()
    expect(composer()).not.toBeNull()
    expect(focus).toHaveBeenCalledOnce()
  })
})
