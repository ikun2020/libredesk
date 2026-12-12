// @vitest-environment jsdom
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import { playNotificationSound } from '@shared-ui/composables/useNotificationSound.js'

const chatStore = { addMessageToConversation: vi.fn(), applyMessageUpdate: vi.fn(), currentConversation: null,
  fetchConversations: vi.fn(), loadConversation: vi.fn() }
const widgetStore = {
  setConnectionFailed: vi.fn(),
  setConnecting: vi.fn(),
  setConnected: vi.fn(),
  isOpen: false,
  isInChatView: false
}

vi.mock('./store/chat.js', () => ({ useChatStore: () => chatStore }))
vi.mock('./store/widget.js', () => ({ useWidgetStore: () => widgetStore }))
vi.mock('@shared-ui/composables/useNotificationSound.js', () => ({ playNotificationSound: vi.fn() }))

const sockets = []

class FakeSocket {
  constructor() {
    this.readyState = FakeSocket.CONNECTING
    this.listeners = {}
    this.closed = false
    this.sent = []
    sockets.push(this)
  }

  addEventListener(type, handler) {
    this.listeners[type] = handler
  }

  send(payload) {
    this.sent.push(payload)
  }

  close() {
    this.closed = true
    this.readyState = FakeSocket.CLOSED
  }

  open() {
    this.readyState = FakeSocket.OPEN
    this.emit('open')
  }

  joined() {
    this.open()
    this.emit('message', JSON.stringify({ type: 'joined' }))
  }

  emit(type, data) {
    this.listeners[type]({ target: this, data })
  }
}
FakeSocket.CONNECTING = 0
FakeSocket.OPEN = 1
FakeSocket.CLOSED = 3

const newMessageFrame = (body) =>
  JSON.stringify({
    type: 'new_message',
    data: { conversation_uuid: 'convo-1', content: body, author: { type: 'agent' } }
  })

let WidgetWebSocketClient

describe('Widget websocket client', () => {
  let activeClient, hidden

  beforeEach(async () => {
    sockets.length = 0
    vi.clearAllMocks()
    chatStore.fetchConversations.mockResolvedValue(true)
    chatStore.loadConversation.mockResolvedValue(true)
    hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.useFakeTimers()
    WidgetWebSocketClient = (await import('./websocket.js')).WidgetWebSocketClient
  })

  afterEach(() => {
    activeClient?.close()
    activeClient = null
    chatStore.currentConversation = null
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const connected = () => {
    const client = new WidgetWebSocketClient()
    client.init('token', 'inbox-uuid')
    activeClient = client
    return client
  }

  test('allows slow handshakes, retries a silent socket and ignores late success or close', async () => {
    const client = connected()
    const cold = sockets[0]
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(9999)
    expect(cold.closed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(cold.closed).toBe(true)
    cold.joined()
    cold.emit('close')
    expect(chatStore.fetchConversations).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2000)
    const retry = sockets[1]
    vi.advanceTimersByTime(11000)
    expect(retry.closed).toBe(false)
    retry.joined()
    await vi.advanceTimersByTimeAsync(10000)
    expect(client.socket).toBe(retry)
    expect(retry.closed).toBe(false)
    expect(chatStore.fetchConversations).toHaveBeenCalledOnce()
  })

  test('a socket that opens but never joins cannot get stuck or report a successful recovery', () => {
    connected()
    sockets[0].open()
    sockets[0].emit('message', JSON.stringify({ type: 'pong' }))
    vi.advanceTimersByTime(12000)
    expect(sockets[0].closed).toBe(true)
    expect(sockets).toHaveLength(2)
    expect(widgetStore.setConnected).not.toHaveBeenCalledWith(true)
    expect(chatStore.fetchConversations).not.toHaveBeenCalled()
  })

  test('a failed ping, error and close from the same socket schedule one recovery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    connected()
    const first = sockets[0]
    first.joined()
    await vi.advanceTimersByTimeAsync(4000)
    first.send = () => { throw new Error('offline') }
    window.dispatchEvent(new Event('focus'))
    first.emit('error')
    first.emit('close')
    expect(first.closed).toBe(true)
    vi.advanceTimersByTime(2000)
    sockets[1].joined()
    vi.advanceTimersByTime(4000)
    expect(sockets).toHaveLength(2)
    expect(sockets[1].closed).toBe(false)
    expect(widgetStore.setConnecting).toHaveBeenCalledTimes(2)
  })

  test('coalesces foreground events and a nearby heartbeat, then keeps a responsive socket', async () => {
    connected()
    const socket = sockets[0]
    socket.joined()
    await vi.advanceTimersByTimeAsync(9900)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    socket.emit('message', JSON.stringify({ type: 'pong' }))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(3500)
    expect(socket.sent.slice(1)).toEqual([JSON.stringify({ type: 'ping' })])
    expect(socket.closed).toBe(false)
    expect(chatStore.fetchConversations).toHaveBeenCalledOnce()
    expect(widgetStore.setConnecting).not.toHaveBeenCalled()
  })

  test('a delayed heartbeat gives the connection time to respond after a long suspension', () => {
    const client = connected()
    const socket = sockets[0]
    socket.joined()
    client.lastPong = Date.now() - 60000
    vi.advanceTimersByTime(10000)
    window.dispatchEvent(new Event('focus'))
    expect(socket.closed).toBe(false)
    expect(socket.sent.slice(1)).toEqual([JSON.stringify({ type: 'ping' })])
    vi.advanceTimersByTime(2500)
    socket.emit('message', JSON.stringify({ type: 'pong' }))
    vi.advanceTimersByTime(1000)
    expect(client.socket).toBe(socket)
    expect(socket.closed).toBe(false)
  })

  test('rejoins an unresponsive OPEN socket and reconciles once after subscription', async () => {
    connected()
    const first = sockets[0]
    first.joined()
    await vi.advanceTimersByTimeAsync(4000)
    vi.clearAllMocks()
    chatStore.currentConversation = { uuid: 'current' }
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(3000)
    expect(first.closed).toBe(true)
    expect(widgetStore.setConnecting).toHaveBeenCalledExactlyOnceWith(true)
    first.emit('message', newMessageFrame('stale'))
    first.emit('close')
    vi.advanceTimersByTime(2000)
    const next = sockets[1]
    next.open()
    expect(JSON.parse(next.sent[0])).toEqual({ type: 'join', token: 'token', data: { inbox_id: 'inbox-uuid' } })
    expect(chatStore.fetchConversations).not.toHaveBeenCalled()
    next.emit('message', JSON.stringify({ type: 'joined' }))
    next.emit('message', JSON.stringify({ type: 'joined' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(chatStore.fetchConversations).toHaveBeenCalledExactlyOnceWith(true, true)
    expect(chatStore.loadConversation).toHaveBeenCalledExactlyOnceWith('current', true, true)
    expect(chatStore.addMessageToConversation).not.toHaveBeenCalled()
    expect(widgetStore.setConnected).toHaveBeenLastCalledWith(true)
    vi.advanceTimersByTime(2000)
    expect(widgetStore.setConnected).toHaveBeenLastCalledWith(false)
  })

  test('coalesces online and foreground recovery while an earlier sync is outstanding', async () => {
    const client = connected()
    let finishList
    chatStore.fetchConversations.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve }))
    chatStore.currentConversation = { uuid: 'current' }
    sockets[0].joined()
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(2000)
    sockets[1].joined()
    expect(chatStore.fetchConversations).toHaveBeenCalledOnce()
    finishList(false)
    await vi.advanceTimersByTimeAsync(4000)
    expect(chatStore.fetchConversations).toHaveBeenCalledTimes(2)
    expect(chatStore.loadConversation).toHaveBeenCalledOnce()
    expect(client.socket).toBe(sockets[1])
  })

  test('hiding cancels a probe, and manual close cancels probes, failed sync retries and network events', async () => {
    const client = connected()
    chatStore.fetchConversations.mockResolvedValue(false)
    sockets[0].joined()
    window.dispatchEvent(new Event('focus'))
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(4000)
    expect(sockets[0].closed).toBe(false)
    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sockets[0].sent).toHaveLength(3)
    client.close()
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(40000)
    expect(sockets).toHaveLength(1)
    expect(chatStore.fetchConversations).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  test('closes the previous socket before opening a new one', () => {
    const client = connected()
    const first = sockets[0]

    client.reconnect()
    vi.advanceTimersByTime(2000)

    expect(sockets).toHaveLength(2)
    expect(first.closed).toBe(true)
  })

  test('a superseded socket cannot trigger another reconnect', () => {
    const client = connected()
    const first = sockets[0]

    client.reconnect()
    vi.advanceTimersByTime(2000)
    expect(sockets).toHaveLength(2)

    first.emit('close')
    vi.advanceTimersByTime(10000)

    expect(sockets).toHaveLength(2)
  })

  test('a superseded socket cannot deliver messages into the store', () => {
    const client = connected()
    const first = sockets[0]

    client.reconnect()
    vi.advanceTimersByTime(2000)

    first.emit('message', newMessageFrame('from the dead socket'))

    expect(chatStore.addMessageToConversation).not.toHaveBeenCalled()
  })

  test('the current socket still delivers messages', () => {
    connected()

    sockets[0].emit('message', newMessageFrame('hello'))

    expect(chatStore.addMessageToConversation).toHaveBeenCalledWith(
      'convo-1',
      expect.objectContaining({ content: 'hello' })
    )
  })

  test('closing an identity discards late frames and its outstanding reconnect sync', async () => {
    const client = connected()
    const old = sockets[0]
    let finishList
    chatStore.fetchConversations.mockImplementationOnce(() => new Promise(resolve => { finishList = resolve }))
    const syncing = client.syncMissedMessages()
    client.close()
    old.emit('message', newMessageFrame('private reply'))
    client.init('next-account', 'inbox-uuid')
    chatStore.currentConversation = { uuid: 'new-conversation' }
    try {
      finishList(false)
      await syncing
      vi.advanceTimersByTime(3000)
      expect(chatStore.addMessageToConversation).not.toHaveBeenCalled()
      expect(chatStore.loadConversation).not.toHaveBeenCalled()
      expect(chatStore.fetchConversations).toHaveBeenCalledTimes(1)
    } finally {
      chatStore.currentConversation = null
      client.close()
    }
  })

  test('edits and recalls do not go through new-message notifications', () => {
    connected()
    const update = { conversation_uuid: 'convo-1', uuid: 'message-1', recalled_at: '2026-11-17T10:02:00Z' }
    sockets[0].emit('message', JSON.stringify({ type: 'message_update', data: update }))

    expect(chatStore.applyMessageUpdate).toHaveBeenCalledExactlyOnceWith(update)
    expect(chatStore.addMessageToConversation).not.toHaveBeenCalled()
    expect(playNotificationSound).not.toHaveBeenCalled()
  })

  test('a superseded socket cannot mark the connection healthy', () => {
    const client = connected()
    const first = sockets[0]

    client.reconnect()
    vi.advanceTimersByTime(2000)
    vi.clearAllMocks()

    first.emit('open')

    expect(widgetStore.setConnectionFailed).not.toHaveBeenCalled()
  })

  test('page visits wait for an open socket', () => {
    const client = connected()

    client.sendPageVisit('https://example.com/docs', 'Docs')
    expect(sockets[0].sent).toHaveLength(0)

    sockets[0].readyState = FakeSocket.OPEN
    client.sendPageVisit('https://example.com/docs', 'Docs')

    expect(sockets[0].sent).toEqual([
      JSON.stringify({
        type: 'page_visit',
        data: { url: 'https://example.com/docs', title: 'Docs' }
      })
    ])
  })
})
