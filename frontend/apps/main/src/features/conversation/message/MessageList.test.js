// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref } from 'vue'
import mitt from 'mitt'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents'
import MessageList from './MessageList.vue'

let store, route, app, host, observers
const zone = ref('UTC')
const formatDate = vi.fn(value => zone.value + value.slice(0, 10))
vi.mock('vue-router', () => ({ useRoute: () => route }))
vi.mock('@main/stores/conversation', () => ({ useConversationStore: () => store }))
vi.mock('@main/stores/user', () => ({ useUserStore: () => ({ userID: 7 }) }))
vi.mock('@main/composables/useBulkActionPermissions', () => ({ useBulkActionPermissions: () => ({}) }))
vi.mock('@main/composables/useWorkspaceDateTime', () => ({ useWorkspaceDateTime: () => ({ formatDate }) }))
vi.mock('@shared-ui/components/DaySeparator', () => ({
  default: { props: ['label'], setup: props => () => h('time', props.label) }
}))
vi.mock('./MessageBubble.vue', () => ({
  default: { props: ['message'], setup: props => () => h('span', props.message.content) }
}))
vi.mock('./ActivityMessageBubble.vue', () => ({ default: { render: () => null } }))
vi.mock('./AssignSelfNudge.vue', () => ({ default: { render: () => null } }))
vi.mock('@shared-ui/components/ScrollToBottomButton', () => ({ default: { render: () => null } }))

const makeMessage = id => ({
  uuid: 'msg-' + id, id, type: 'incoming', author: { id: 5 }, content_type: 'text',
  created_at: '2026-11-17T10:00:00Z', content: 'Message ' + id
})
const rows = () => [...host.querySelectorAll('[data-message-uuid]')]
const mount = async () => {
  app = createApp(MessageList)
  app.config.globalProperties.emitter = mitt()
  app.mount(host)
  await nextTick()
  await vi.advanceTimersByTimeAsync(50)
}

beforeEach(() => {
  vi.useFakeTimers()
  zone.value = 'UTC'
  formatDate.mockClear()
  route = reactive({ params: { uuid: 'conversation' }, query: {} })
  store = reactive({
    current: { uuid: 'conversation' }, messages: {}, conversation: {},
    conversationMessages: Array.from({ length: 80 }, (_, index) => makeMessage(index + 1)),
    updateAssigneeLastSeen: vi.fn()
  })
  observers = []
  vi.stubGlobal('CSS', { supports: () => true, escape: value => value })
  vi.stubGlobal('ResizeObserver', class {
    constructor (callback) {
      this.callback = callback
      this.targets = new Set()
      observers.push(this)
    }
    observe (el) { this.targets.add(el) }
    unobserve (el) { this.targets.delete(el) }
    disconnect () { this.targets.clear() }
    measure (target, width, height) {
      this.callback([{ target, contentRect: { width, height } }])
    }
  })
  host = document.body.appendChild(document.createElement('div'))
})

afterEach(() => {
  app?.unmount()
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const mountScrollableThread = async () => {
  await mount()
  const content = host.querySelector('.history-content')
  const thread = content.parentElement
  let top = 1000
  Object.defineProperties(thread, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1400 },
    scrollTop: { get: () => top, set: value => { top = Math.min(value, 1000) } }
  })
  const scroll = value => {
    thread.scrollTop = value
    thread.dispatchEvent(new Event('scroll'))
  }
  scroll(1000)
  return { thread, scroll, resize: () => {
    for (const observer of observers) {
      if (observer.targets.has(content)) observer.measure(content, 500, 1400)
    }
  } }
}

it('respects a small scroll while typing, messages and media change, then follows the bottom again', async () => {
  const { thread, scroll, resize } = await mountScrollableThread()
  scroll(936)
  store.conversation.isTyping = true
  await nextTick()
  await nextTick()
  expect(thread.scrollTop).toBe(936)

  // Contacts and agents have separate ID spaces.
  app.config.globalProperties.emitter.emit(EMITTER_EVENTS.NEW_MESSAGE, {
    conversation_uuid: 'conversation', message: { ...makeMessage(81), sender_id: 7 }
  })
  resize()
  expect(thread.scrollTop).toBe(936)

  scroll(999.5)
  resize()
  expect(thread.scrollTop).toBe(1000)
})

it('loads history after a refresh ends at the top, and allows another wheel attempt after a failure', async () => {
  const { thread, scroll } = await mountScrollableThread()
  store.currentConversationHasMoreMessages = true
  store.messages.data = { getLastFetchedPage: () => 1 }
  store.fetchNextMessages = vi.fn().mockResolvedValue(undefined)
  store.messages.fetchingLatest = true
  await nextTick()
  scroll(0)
  expect(store.fetchNextMessages).not.toHaveBeenCalled()
  store.messages.fetchingLatest = false
  await vi.advanceTimersByTimeAsync(100)
  expect(store.fetchNextMessages).toHaveBeenCalledTimes(1)
  thread.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, ctrlKey: true }))
  expect(store.fetchNextMessages).toHaveBeenCalledTimes(1)
  thread.dispatchEvent(new WheelEvent('wheel', { deltaY: -60 }))
  thread.dispatchEvent(new WheelEvent('wheel', { deltaY: -60 }))
  expect(store.fetchNextMessages).toHaveBeenCalledTimes(2)
  await nextTick()
})

it('preserves movement made while the older page is in flight', async () => {
  const { thread, scroll } = await mountScrollableThread()
  store.currentConversationHasMoreMessages = true
  store.messages.data = { getLastFetchedPage: () => 1 }
  let finish
  store.fetchNextMessages = vi.fn(() => new Promise(resolve => { finish = resolve }))
  const anchor = rows()[0]
  let offset = 50
  Object.defineProperty(anchor, 'offsetTop', { get: () => offset })
  anchor.getBoundingClientRect = () => ({ top: offset - thread.scrollTop, bottom: offset + 50 - thread.scrollTop })
  scroll(36)
  scroll(0)
  offset += 500
  finish()
  await vi.advanceTimersByTimeAsync(50)
  expect(thread.scrollTop).toBe(500)
  expect(store.fetchNextMessages).toHaveBeenCalledOnce()
})

it('uses actual offscreen heights, remeasures after rotation or edits, and excludes media and recent rows', async () => {
  store.conversationMessages[2].attachments = [{ uuid: 'image' }]
  await mount()
  const content = host.querySelector('.history-content')
  const [first, second, image] = rows()
  const observer = observers.find(o => o.targets.has(first))
  expect(observer.targets.has(second)).toBe(true)
  expect(observer.targets.has(image)).toBe(false)
  expect(observer.targets.has(rows().at(-1))).toBe(false)
  observer.measure(content, 400, 4000)
  observer.measure(first, 0, 0)
  expect(first.style.contentVisibility).not.toBe('auto')
  observer.measure(first, 400, 82.5)
  expect(first.style.contentVisibility).not.toBe('auto')
  await vi.advanceTimersByTimeAsync(16)
  expect(first.style.contentVisibility).toBe('auto')
  expect(first.style.containIntrinsicBlockSize).toBe('auto 82.5px')
  expect(observer.targets.has(first)).toBe(false)
  observer.measure(second, 400, 60)
  observer.measure(content, 300, 4000)
  expect(first.style.contentVisibility).toBe('auto')
  await vi.advanceTimersByTimeAsync(16)
  expect(first.style.contentVisibility).not.toBe('auto')
  expect(observer.targets.has(first)).toBe(true)
  expect(second.style.contentVisibility).not.toBe('auto')
  expect(observer.targets.has(second)).toBe(true)
  observer.measure(first, 300, 120)
  await vi.advanceTimersByTimeAsync(16)
  expect(first.style.containIntrinsicBlockSize).toBe('auto 120px')
  Object.assign(store.conversationMessages[0], { updated_at: 'edited', content: 'Updated' })
  await nextTick()
  expect(rows()[0]).toBe(first)
  expect(first.textContent).toContain('Updated')
  expect(observer.targets.has(first)).toBe(true)
  app.unmount()
  app = null
  expect(observer.targets.size).toBe(0)
})

it('batches row styles after the second history page and drops stale measurements', async () => {
  const older = store.conversationMessages.splice(0, 30)
  store.conversationMessages.length = 30
  await mount()
  expect(rows()).toHaveLength(30)
  store.conversationMessages.unshift(...older)
  await nextTick()
  expect(rows()).toHaveLength(60)
  const [first, edited, removed] = rows()
  const observer = observers.find(o => o.targets.has(first))
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  observer.measure(first, 400, 82)
  observer.measure(edited, 400, 56)
  observer.measure(removed, 400, 72)
  expect(frame).toHaveBeenCalledTimes(1)
  expect(first.style.contentVisibility).not.toBe('auto')

  store.conversationMessages[1].updated_at = 'edited'
  store.conversationMessages.splice(2, 1)
  await nextTick()
  await vi.advanceTimersByTimeAsync(16)
  expect(first.style.containIntrinsicBlockSize).toBe('auto 82px')
  expect(edited.style.contentVisibility).not.toBe('auto')
  expect(observer.targets.has(edited)).toBe(true)
  expect(removed.style.contentVisibility).not.toBe('auto')
  expect(observer.targets.has(removed)).toBe(false)

  observer.measure(edited, 400, 94)
  app.unmount()
  app = null
  await vi.advanceTimersByTimeAsync(16)
  expect(edited.style.contentVisibility).not.toBe('auto')
  expect(observer.targets.size).toBe(0)
})

it('appends without reformatting old days and still updates the labels when the workspace zone changes', async () => {
  await mount()
  const first = rows()[0]
  expect(formatDate).toHaveBeenCalledTimes(80)
  store.conversationMessages.push({ ...makeMessage(81), created_at: '2026-11-18T11:00:00Z' })
  await nextTick()
  expect(rows()).toHaveLength(81)
  expect(rows()[0]).toBe(first)
  expect(rows()[1].classList.contains('mt-1')).toBe(true)
  expect(rows().at(-1).classList.contains('mt-4')).toBe(true)
  expect(formatDate).toHaveBeenCalledTimes(81)
  expect(host.querySelectorAll('time')).toHaveLength(2)
  zone.value = 'updated'
  await nextTick()
  expect(first.querySelector('time').textContent).toBe('updated2026-11-17')
})

it('keeps a linked row addressable and only acknowledges the latest message at the visible marker', async () => {
  await mount()
  const content = host.querySelector('.history-content')
  const thread = content.parentElement
  const marker = content.lastElementChild
  const linked = rows()[8]
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  Object.defineProperty(thread, 'clientHeight', { value: 400 })
  Object.defineProperty(linked, 'offsetTop', { value: 1300 })
  thread.getBoundingClientRect = () => ({ height: 400, top: 0, bottom: 400 })
  marker.getBoundingClientRect = () => ({ height: 1, top: 600, bottom: 601 })
  route.query.scrollTo = linked.dataset.messageUuid
  await nextTick()
  await vi.advanceTimersByTimeAsync(120)
  expect(thread.scrollTop).toBe(1200)
  expect(linked.classList.contains('highlight-mention')).toBe(true)
  expect(store.updateAssigneeLastSeen).not.toHaveBeenCalled()
  store.hasPendingMessages = true
  marker.getBoundingClientRect = () => ({ height: 1, top: 398, bottom: 399 })
  thread.dispatchEvent(new Event('scroll'))
  await nextTick()
  expect(store.updateAssigneeLastSeen).not.toHaveBeenCalled()
  store.hasPendingMessages = false
  await nextTick()
  expect(store.updateAssigneeLastSeen).toHaveBeenCalledExactlyOnceWith('conversation', 'msg-80')
})
