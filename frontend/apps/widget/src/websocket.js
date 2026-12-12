// Widget WebSocket message types (matching backend constants)
import { useChatStore } from './store/chat.js'
import { useWidgetStore } from './store/widget.js'
import { playNotificationSound } from '@shared-ui/composables/useNotificationSound.js'

export const WS_EVENT = {
  JOIN: 'join',
  MESSAGE: 'message',
  TYPING: 'typing',
  ERROR: 'error',
  NEW_MESSAGE: 'new_message',
  MESSAGE_UPDATE: 'message_update',
  STATUS: 'status',
  JOINED: 'joined',
  PONG: 'pong',
  CONVERSATION_UPDATE: 'conversation_update',
}

// Sync retries for ~5 min. A failed connection gets up to 150 retries.
const SYNC_MAX_RETRIES = 100
const SYNC_RETRY_DELAY_MS = 3000
const RECONNECT_INTERVAL_MS = 2000
const HANDSHAKE_TIMEOUT_MS = 10000
const RESUME_PONG_TIMEOUT_MS = 3000
const MIN_PING_INTERVAL_MS = 1000 // cmd/widget_ws.go ignores more frequent pings.

let widgetWSClient
let _syncOnFirstConnect = true

export class WidgetWebSocketClient {
  constructor() {
    this.socket = null
    this.reconnectAttempts = 0
    this.maxReconnectAttempts = 150
    this.isReconnecting = false
    this.reconnectTimer = null
    this.handshakeTimer = null
    this.manualClose = false
    this.pingInterval = null
    this.resumeProbeTimer = null
    this.lastResumeProbeAt = null
    this.lastPingAt = null
    this.lastPong = Date.now()
    this.wsInitiated = false
    this.token = null
    this.inboxId = null
    this.syncRetryTimer = null
    this.currentSync = null
    this.removeNetworkListeners = null
    this.recovering = false
    this.connectedBannerTimer = null
  }

  init (token, inboxId) {
    this.manualClose = false
    this.token = token
    this.inboxId = inboxId
    this.connect()
    this.setupNetworkListeners()
  }

  connect () {
    if (this.isReconnecting || this.manualClose) return

    this.releaseSocket()

    try {
      const socket = new WebSocket('/widget/ws')
      this.socket = socket
      socket.addEventListener('open', this.handleOpen.bind(this))
      socket.addEventListener('message', this.handleMessage.bind(this))
      socket.addEventListener('error', this.handleError.bind(this))
      socket.addEventListener('close', this.handleClose.bind(this))
      // Include the inbox join in the deadline. A transport can open without ever subscribing.
      const timeout = HANDSHAKE_TIMEOUT_MS * Math.min(1 + this.reconnectAttempts, 3)
      this.handshakeTimer = setTimeout(() => {
        if (this.socket === socket) this.reconnect()
      }, timeout)
    } catch (error) {
      console.error('Widget WebSocket connection error:', error)
      this.reconnect()
    }
  }

  handleOpen (event) {
    if (event.target !== this.socket) return
    this.lastPong = Date.now()
    this.setupPing()

    if (this.inboxId && this.token) {
      this.joinInbox()
    } else {
      this.finishHandshake()
    }
  }

  finishHandshake () {
    if (this.handshakeTimer === null) return
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
    // A returning visitor already fetched initial history. Any retry can leave a gap.
    const shouldSync = this.wsInitiated || this.reconnectAttempts > 0 || _syncOnFirstConnect
    this.reconnectAttempts = 0
    useWidgetStore().setConnectionFailed(false)
    if (shouldSync) this.syncMissedMessages()

    this.finishRecovery()
    this.wsInitiated = true
  }

  handleMessage (event) {
    if (event.target !== this.socket) return
    const chatStore = useChatStore()
    try {
      if (!event.data) return
      const data = JSON.parse(event.data)
      const handlers = {
        [WS_EVENT.JOINED]: () => {
          this.finishHandshake()
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'REQUEST_PAGE_INFO' }, '*')
          }
        },
        [WS_EVENT.PONG]: () => {
          this.lastPong = Date.now()
          this.clearResumeProbe()
        },
        [WS_EVENT.NEW_MESSAGE]: () => {
          if (!data.data) return

          const message = data.data
          chatStore.addMessageToConversation(message.conversation_uuid, message)

          // Play notification sound if message is from agent and widget is not focused on this conversation.
          const widgetStore = useWidgetStore()
          const isFromAgent = message.author?.type === 'agent'
          const isViewingConversation = widgetStore.isOpen &&
            widgetStore.isInChatView &&
            chatStore.currentConversation?.uuid === message.conversation_uuid

          if (isFromAgent && (!isViewingConversation || document.hidden)) {
            playNotificationSound()
          }
        },
        [WS_EVENT.MESSAGE_UPDATE]: () => {
          if (data.data) chatStore.applyMessageUpdate(data.data)
        },
        [WS_EVENT.ERROR]: () => {
          console.error('Widget WebSocket error:', data.data)
        },
        [WS_EVENT.TYPING]: () => {
          if (data.data && data.data.is_typing !== undefined) {
            chatStore.setTypingStatus(data.data.conversation_uuid, data.data.is_typing)
          }
        },
        [WS_EVENT.CONVERSATION_UPDATE]: () => {
          if (data.data) {
            chatStore.updateCurrentConversation(data.data)
          }
        }
      }
      const handler = handlers[data.type]
      if (handler) {
        handler()
      } else {
        console.warn(`Unknown widget websocket event: ${data.type}`)
      }
    } catch (error) {
      console.error('Widget message handling error:', error)
    }
  }

  handleError (event) {
    if (event.target !== this.socket) return
    console.error('Widget WebSocket error:', event)
    this.reconnect()
  }

  handleClose (event) {
    if (event.target !== this.socket) return
    this.reconnect()
  }

  releaseSocket () {
    // Invalidate first. close() can dispatch synchronously or never finish on a dead link.
    const socket = this.socket
    this.socket = null
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
    clearTimeout(this.syncRetryTimer)
    this.syncRetryTimer = null
    this.clearPing()
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) socket.close()
  }

  reconnect () {
    if (this.manualClose || this.isReconnecting) return
    this.releaseSocket()
    this.beginRecovery()
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      const widgetStore = useWidgetStore()
      widgetStore.setConnectionFailed(true)
      widgetStore.setConnecting(false)
      widgetStore.setConnected(false)
      this.recovering = false
      return
    }

    this.isReconnecting = true
    this.reconnectAttempts++

    this.reconnectTimer = setTimeout(() => {
      this.isReconnecting = false
      this.reconnectTimer = null
      this.connect()
    }, RECONNECT_INTERVAL_MS)
  }

  beginRecovery () {
    if (!this.wsInitiated || this.recovering) return
    this.recovering = true
    clearTimeout(this.connectedBannerTimer)
    const widgetStore = useWidgetStore()
    widgetStore.setConnected(false)
    widgetStore.setConnecting(true)
  }

  finishRecovery () {
    if (!this.recovering) return
    this.recovering = false
    const widgetStore = useWidgetStore()
    widgetStore.setConnecting(false)
    widgetStore.setConnected(true)
    clearTimeout(this.connectedBannerTimer)
    this.connectedBannerTimer = setTimeout(() => widgetStore.setConnected(false), 2000)
  }

  setupNetworkListeners () {
    if (this.removeNetworkListeners) return

    const online = () => {
      if (this.manualClose) return
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
      this.reconnectAttempts = 0
      this.isReconnecting = false
      useWidgetStore().setConnectionFailed(false)
      this.reconnect()
    }

    const resume = () => this.probeOnResume()
    const visibility = () => {
      if (document.hidden) {
        this.clearResumeProbe()
        this.lastResumeProbeAt = null
      } else {
        resume()
      }
    }
    window.addEventListener('online', online)
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', visibility)
    this.removeNetworkListeners = () => {
      window.removeEventListener('online', online)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', visibility)
    }
  }

  probeOnResume () {
    if (this.manualClose || this.isReconnecting || document.hidden || navigator.onLine === false) return
    const socket = this.socket
    if (socket?.readyState === WebSocket.CONNECTING) return
    if (socket?.readyState !== WebSocket.OPEN) {
      this.reconnectAttempts = 0
      this.reconnect()
      return
    }

    const now = Date.now()
    if (this.resumeProbeTimer !== null ||
      (this.lastResumeProbeAt !== null && now - this.lastResumeProbeAt < RESUME_PONG_TIMEOUT_MS)) return
    this.lastResumeProbeAt = now
    // A heartbeat can coincide with focus/visibilitychange. Reuse it within the server's rate limit.
    const recentPing = this.lastPingAt !== null && now - this.lastPingAt < MIN_PING_INTERVAL_MS
    if (recentPing && this.lastPong >= this.lastPingAt) return
    this.resumeProbeTimer = setTimeout(() => {
      this.resumeProbeTimer = null
      if (this.socket === socket && !document.hidden) this.reconnect()
    }, RESUME_PONG_TIMEOUT_MS)
    if (!recentPing) this.sendPing()
  }

  clearResumeProbe () {
    clearTimeout(this.resumeProbeTimer)
    this.resumeProbeTimer = null
  }

  sendPing () {
    this.lastPingAt = Date.now()
    this.send({ type: 'ping' })
  }

  setupPing () {
    this.clearPing()
    const socket = this.socket
    // A suspended tab can wake with an overdue interval and a healthy socket.
    // Give a fresh ping time to return before acting on the old timestamp.
    this.pingInterval = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN || this.resumeProbeTimer !== null) return
      const now = Date.now()
      if (this.lastPingAt !== null && now - this.lastPingAt < MIN_PING_INTERVAL_MS) return
      if (!document.hidden && now - this.lastPong > 30000) this.probeOnResume()
      else this.sendPing()
    }, 10000)
  }

  clearPing () {
    this.clearResumeProbe()
    clearInterval(this.pingInterval)
    this.pingInterval = null
    this.lastPingAt = null
    this.lastResumeProbeAt = null
  }

  joinInbox () {
    if (!this.inboxId || !this.token) {
      console.error('Cannot join inbox: missing inbox_id or token')
      return
    }

    const joinMessage = {
      type: WS_EVENT.JOIN,
      token: this.token,
      data: {
        inbox_id: this.inboxId
      }
    }

    this.send(joinMessage)
  }

  async syncMissedMessages (attempt = 0) {
    if (this.manualClose) return
    if (this.currentSync?.token === this.token) return
    const sync = { token: this.token, socket: this.socket }
    this.currentSync = sync
    clearTimeout(this.syncRetryTimer)
    this.syncRetryTimer = null

    const chatStore = useChatStore()
    const conversationsOk = await chatStore.fetchConversations(true, true)
    if (this.currentSync !== sync || this.token !== sync.token) return
    const currentConversationUUID = chatStore.currentConversation?.uuid
    let conversationOk = true
    if (currentConversationUUID && this.socket === sync.socket) {
      conversationOk = await chatStore.loadConversation(currentConversationUUID, true, true)
    }

    if (this.currentSync !== sync || this.token !== sync.token) return
    this.currentSync = null
    // If we rejoined during this request, take one new snapshot after the subscription.
    if (this.socket !== sync.socket) {
      if (this.socket && this.handshakeTimer === null) return this.syncMissedMessages()
      return
    }
    if ((!conversationsOk || !conversationOk) && attempt < SYNC_MAX_RETRIES) {
      this.syncRetryTimer = setTimeout(() => this.syncMissedMessages(attempt + 1), SYNC_RETRY_DELAY_MS)
    }
  }

  sendTyping (isTyping = true, conversationUUID = null) {
    const typingMessage = {
      type: WS_EVENT.TYPING,
      data: {
        conversation_uuid: conversationUUID,
        is_typing: isTyping
      }
    }
    this.send(typingMessage)
  }

  sendPageVisit (url, title) {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    this.send({
      type: 'page_visit',
      data: { url, title }
    })
  }

  send (message) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(JSON.stringify(message))
      } catch (error) {
        console.error('Widget WebSocket send error:', error)
        this.reconnect()
      }
    } else {
      console.warn('Widget WebSocket is not open. Message not sent:', message.type)
    }
  }

  close () {
    this.manualClose = true
    this.token = null
    this.wsInitiated = false
    this.currentSync = null
    this.releaseSocket()
    this.removeNetworkListeners?.()
    this.removeNetworkListeners = null
    clearTimeout(this.connectedBannerTimer)
    this.connectedBannerTimer = null
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.isReconnecting = false
    this.reconnectAttempts = 0
    this.recovering = false
    const widgetStore = useWidgetStore()
    widgetStore.setConnectionFailed(false)
    widgetStore.setConnecting(false)
    widgetStore.setConnected(false)
  }
}

export function initWidgetWS (token, inboxId) {
  if (!widgetWSClient) {
    widgetWSClient = new WidgetWebSocketClient()
    widgetWSClient.init(token, inboxId)
  } else {
    widgetWSClient.token = token
    widgetWSClient.inboxId = inboxId
    if (widgetWSClient.socket?.readyState === WebSocket.OPEN) {
      widgetWSClient.joinInbox()
    } else {
      // If connection is not open, reconnect
      widgetWSClient.init(token, inboxId)
    }
  }
  return widgetWSClient
}

export const sendWidgetTyping = (isTyping = true, conversationUUID = null) => widgetWSClient?.sendTyping(isTyping, conversationUUID)
export const closeWidgetWebSocket = () => widgetWSClient?.close()
export const skipInitialWsSync = () => { _syncOnFirstConnect = false }

export function sendPageVisit (url, title) {
  widgetWSClient?.sendPageVisit(url, title)
}
