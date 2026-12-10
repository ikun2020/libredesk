import { useConversationStore } from './stores/conversation'
import { useNotificationStore } from './stores/notification'
import { useUsersStore } from './stores/users'
import { useUserStore } from './stores/user'
import { useConnectionStore } from './stores/connection'
import { WS_EVENT, WS_EPHEMERAL_TYPES } from './constants/websocket'
import { playNotificationSound } from '@shared-ui/composables/useNotificationSound'

const RESUME_PONG_TIMEOUT_MS = 3000
const HANDSHAKE_TIMEOUT_MS = 10000

export class WebSocketClient {
  constructor() {
    this.socket = null
    this.reconnectInterval = 1000
    this.maxReconnectInterval = 30000
    this.reconnectAttempts = 0
    this.maxReconnectAttempts = 50
    this.isReconnecting = false
    this.reconnectTimer = null
    this.handshakeTimer = null
    this.manualClose = false
    this.pingInterval = null
    this.resumeProbeTimer = null
    this.lastResumeProbeAt = null
    this.lastPong = Date.now()
    this.convStore = useConversationStore()
    this.notificationStore = useNotificationStore()
    this.usersStore = useUsersStore()
    this.userStore = useUserStore()
    this.connectionStore = useConnectionStore()
    this.messageQueue = []
    this.maxQueueSize = 50
    this.queueTimeoutMs = 30000
  }

  init () {
    this.connect()
    this.setupNetworkListeners()
  }

  connect () {
    if (this.isReconnecting || this.manualClose) return

    const previous = this.socket
    this.socket = null
    this.clearHandshake()
    if (previous?.readyState === WebSocket.CONNECTING || previous?.readyState === WebSocket.OPEN) previous.close()

    try {
      this.socket = new WebSocket('/ws')
      this.socket.addEventListener('open', this.handleOpen.bind(this))
      this.socket.addEventListener('message', this.handleMessage.bind(this))
      this.socket.addEventListener('error', this.handleError.bind(this))
      this.socket.addEventListener('close', this.handleClose.bind(this))
      const socket = this.socket
      // Retry a silent cold connection promptly, but allow slow handshakes on subsequent attempts.
      const timeout = HANDSHAKE_TIMEOUT_MS * Math.min(1 + this.reconnectAttempts, 3)
      this.handshakeTimer = setTimeout(() => {
        if (this.socket !== socket || socket.readyState !== WebSocket.CONNECTING) return
        socket.close()
        this.reconnect()
      }, timeout)
    } catch (error) {
      console.error('WebSocket connection error:', error)
      this.reconnect()
    }
  }

  handleOpen (event) {
    if (event.target !== this.socket) return
    this.clearHandshake()
    console.log('WebSocket connected')
    const wasReconnect = this.reconnectAttempts > 0
    this.clearReconnect()
    this.reconnectInterval = 1000
    this.reconnectAttempts = 0
    this.connectionStore.setConnecting(false)
    this.connectionStore.setConnectionFailed(false)
    this.lastPong = Date.now()
    this.lastResumeProbeAt = this.lastPong
    this.setupPing()
    this.flushMessageQueue()
    if (wasReconnect) {
      // RESUB!
      const uuids = this.convStore.conversations.data?.map(c => c.uuid) || []
      this.subscribeListReplace(uuids)
      const openUUID = this.convStore.conversation.data?.uuid
      if (openUUID) this.subscribeToConversation(openUUID)
      this.convStore.refreshInboxAfterResume()
      if (!document.hidden) this.notificationStore.refreshAfterResume()
    }
  }

  handleMessage (event) {
    if (event.target !== this.socket) return
    try {
      if (!event.data) return

      if (event.data === 'pong') {
        this.lastPong = Date.now()
        this.clearResumeProbe()
        return
      }

      const data = JSON.parse(event.data)
      const handlers = {
        [WS_EVENT.NEW_MESSAGE]: () => {
          const uuid = data.data.conversation_uuid
          const isOpen = this.convStore.conversation.data?.uuid === uuid
          const isFromContact = data.data.sender_type === 'contact'
          const isOwnMessage = data.data.sender_type === 'agent' &&
            Number(data.data.sender_id) > 0 &&
            Number(data.data.sender_id) === Number(this.userStore.userID)
          const convPayload = data.data.conversation

          if (convPayload) {
            this.convStore.handleConvPush(convPayload)
          } else {
            this.convStore.mergeConversationUpdate({
              uuid,
              last_message: data.data.preview,
              last_message_at: data.data.created_at,
              last_message_sender: data.data.sender_type,
            })
          }

          if (isFromContact && document.hidden) {
            if (isOpen || this.convStore.isConversationInList(uuid)) {
              playNotificationSound()
            } else {
              this.convStore.addPendingNotification(uuid)
            }
          }

          if (!isOwnMessage && this.convStore.isConversationInList(uuid)) {
            this.convStore.incrementUnread(uuid, data.data.created_at)
          }

          this.convStore.updateConversationMessage(data.data)
        },
        [WS_EVENT.NEW_CONVERSATION]: () => {
          if (data.data && data.data.uuid) {
            this.convStore.handleConvPush(data.data)
          } else {
            this.convStore.refreshConversationList()
          }
          this.convStore.refreshSidebarCounts()
        },
        // Property updates for conversation and message.
        [WS_EVENT.MESSAGE_UPDATE]: () => this.convStore.mergeMessageUpdate(data.data),
        [WS_EVENT.CONVERSATION_UPDATE]: () => {
          this.convStore.mergeConversationUpdate(data.data)
          if (data.data?.status) {
            this.convStore.refreshSidebarCounts()
          }
        },
        [WS_EVENT.CONVERSATION_READ]: () => this.convStore.applyConversationRead(data.data),
        [WS_EVENT.CONTACT_UPDATE]: () => this.convStore.mergeContactUpdate(data.data),
        [WS_EVENT.TYPING]: () => {
          this.convStore.updateTypingStatus(data.data)
        },
        // New notification.
        [WS_EVENT.NEW_NOTIFICATION]: () => {
          this.notificationStore.refreshNewNotification()
          // Mentions and assignments arrive as notifications without a conversation_update.
          this.convStore.refreshSidebarCounts()
        },
        [WS_EVENT.AGENT_AVAILABILITY_UPDATE]: () =>
          this.usersStore.setAvailability(data.data.agent_id, data.data.availability_status),
      }

      const handler = handlers[data.type]
      if (handler) {
        handler()
      } else {
        console.warn(`Unknown websocket event: ${data.type}`)
      }
    } catch (error) {
      console.error('Message handling error:', error)
    }
  }

  handleError (event) {
    if (event.target !== this.socket) return
    this.clearHandshake()
    console.error('WebSocket error:', event)
    this.reconnect()
  }

  handleClose (event) {
    if (event.target !== this.socket) return
    this.clearHandshake()
    this.clearPing()
    if (!this.manualClose) {
      this.reconnect()
    }
  }

  reconnect () {
    if (this.manualClose || this.isReconnecting) return
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.connectionStore.setConnecting(false)
      this.connectionStore.setConnectionFailed(true)
      return
    }

    this.isReconnecting = true
    this.reconnectAttempts++

    this.connectionStore.setConnecting(true)
    // The online listener resets the attempt counter, so a retry can follow a give up.
    this.connectionStore.setConnectionFailed(false)

    this.reconnectTimer = setTimeout(() => {
      this.isReconnecting = false
      this.reconnectTimer = null
      this.connect()
      this.reconnectInterval = Math.min(this.reconnectInterval * 1.5, this.maxReconnectInterval)
    }, this.reconnectInterval)
  }

  clearReconnect () {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    this.isReconnecting = false
  }

  clearHandshake () {
    clearTimeout(this.handshakeTimer)
    this.handshakeTimer = null
  }

  setupNetworkListeners () {
    window.addEventListener('online', () => {
      if (this.manualClose) return
      this.clearReconnect()
      this.reconnectAttempts = 0
      this.reconnectInterval = 1000
      if (this.socket) {
        this.socket.close()
      }
      this.reconnect()
    })

    window.addEventListener('focus', () => this.probeOnResume())
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.clearResumeProbe()
        this.lastResumeProbeAt = null
      } else {
        this.probeOnResume()
      }
    })
  }

  probeOnResume () {
    if (this.manualClose || this.isReconnecting || document.hidden || navigator.onLine === false) return
    const socket = this.socket
    const isOpen = socket?.readyState === WebSocket.OPEN
    if (!isOpen && socket?.readyState !== WebSocket.CONNECTING) {
      this.reconnectAttempts = 0
      this.reconnectInterval = 1000
      this.reconnect()
      return
    }

    // A suspended connection can still report OPEN. Let an in-progress handshake
    // finish within the same timeout, and coalesce paired foreground events.
    const now = Date.now()
    if (this.resumeProbeTimer !== null ||
      (this.lastResumeProbeAt !== null && now - this.lastResumeProbeAt < RESUME_PONG_TIMEOUT_MS)) return
    this.lastResumeProbeAt = now

    this.resumeProbeTimer = setTimeout(() => {
      this.resumeProbeTimer = null
      if (this.socket !== socket || document.hidden) return
      socket.close()
      this.reconnect()
    }, RESUME_PONG_TIMEOUT_MS)

    if (!isOpen) return
    try {
      socket.send('ping')
    } catch {
      this.clearResumeProbe()
      socket.close()
      this.reconnect()
    }
  }

  clearResumeProbe () {
    if (this.resumeProbeTimer !== null) clearTimeout(this.resumeProbeTimer)
    this.resumeProbeTimer = null
  }

  setupPing () {
    this.clearPing()
    this.pingInterval = setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        try {
          this.socket.send('ping')
          if (Date.now() - this.lastPong > 90000) {
            console.warn('No pong received in 90 seconds, closing connection')
            this.socket.close()
          }
        } catch (e) {
          console.error('Ping error:', e)
          this.reconnect()
        }
      }
    }, 30000)
  }

  clearPing () {
    this.clearResumeProbe()
    if (this.pingInterval) {
      clearInterval(this.pingInterval)
      this.pingInterval = null
    }
  }

  send (message) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message))
    } else {
      console.warn('WebSocket is not open. Queueing message:', message)
      this.queueMessage(message)
    }
  }

  queueMessage (message) {
    // Don't queue ephemeral message types.
    if (WS_EPHEMERAL_TYPES.includes(message.type)) {
      console.log('Skipping queue for ephemeral message type:', message.type)
      return
    }

    // Remove expired messages from queue.
    const now = Date.now()
    this.messageQueue = this.messageQueue.filter(item =>
      now - item.timestamp < this.queueTimeoutMs
    )

    // Remove all existing conversation subscriptions since only one is allowed.
    if (message.type === WS_EVENT.CONVERSATION_SUBSCRIBE) {
      this.messageQueue = this.messageQueue.filter(item =>
        item.type !== WS_EVENT.CONVERSATION_SUBSCRIBE
      )
    }

    // Evict oldest message if queue is full.
    if (this.messageQueue.length >= this.maxQueueSize) {
      console.warn('Message queue is full, removing oldest message')
      this.messageQueue.shift()
    }

    // Push.
    this.messageQueue.push({
      ...message,
      timestamp: now
    })
  }

  flushMessageQueue () {
    if (this.messageQueue.length === 0) return

    // Remove expired messages before sending
    const now = Date.now()
    this.messageQueue = this.messageQueue.filter(item =>
      now - item.timestamp < this.queueTimeoutMs
    )

    if (this.messageQueue.length === 0) return

    console.log(`Sending ${this.messageQueue.length} queued messages`)
    while (this.messageQueue.length > 0 && this.socket?.readyState === WebSocket.OPEN) {
      const queuedItem = this.messageQueue.shift()
      // Remove timestamp before sending
      delete queuedItem.timestamp
      this.socket.send(JSON.stringify(queuedItem))
    }
  }

  subscribeToConversation (conversationUUID) {
    if (!conversationUUID) return

    const subscribeMessage = {
      type: WS_EVENT.CONVERSATION_SUBSCRIBE,
      data: {
        conversation_uuid: conversationUUID
      }
    }

    this.send(subscribeMessage)
  }

  subscribeListReplace (uuids) {
    this.send({ type: WS_EVENT.LIST_SUBSCRIBE_REPLACE, data: { uuids: uuids || [] } })
  }

  sendTypingIndicator (conversationUUID, isTyping, isPrivateMessage) {
    if (!conversationUUID) return

    const typingMessage = {
      type: WS_EVENT.TYPING,
      data: {
        conversation_uuid: conversationUUID,
        is_typing: isTyping,
        is_private_message: isPrivateMessage,
      }
    }

    this.send(typingMessage)
  }

  close () {
    this.manualClose = true
    this.clearHandshake()
    this.clearReconnect()
    this.clearPing()
    this.connectionStore.setConnecting(false)
    this.connectionStore.setConnectionFailed(false)
    if (this.socket) {
      this.socket.close()
    }
  }
}

let wsClient

export function initWS () {
  if (!wsClient) {
    wsClient = new WebSocketClient()
    wsClient.init()
  }
  return wsClient
}

export const sendMessage = message => wsClient?.send(message)
export const subscribeToConversation = conversationUUID => wsClient?.subscribeToConversation(conversationUUID)
export const subscribeListReplace = uuids => wsClient?.subscribeListReplace(uuids)
export const sendTypingIndicator = (conversationUUID, isTyping, isPrivateMessage) => wsClient?.sendTypingIndicator(conversationUUID, isTyping, isPrivateMessage)
export const closeWebSocket = () => wsClient?.close()
