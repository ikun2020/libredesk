import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import api from '@widget/api/index.js'
import { deepMerge } from '@shared-ui/utils/object.js'
import { compareMessageEditTimes } from '@shared-ui/utils/message-edits.js'
import { TYPING_RECEIVE_TIMEOUT } from '@shared-ui/composables/useTypingIndicator.js'
import MessageCache from '@main/utils/conversation-message-cache.js'
import { useUserStore } from './user.js'

export const useChatStore = defineStore('chat', () => {
  const userStore = useUserStore()
  const previewUnreadUUID = ref(null)
  const drafts = ref({})
  const preChatDraft = ref({})
  const handoffDraft = ref({})
  let typingTimeout = null
  const isTyping = ref(false)
  const currentConversation = ref({})
  const conversations = ref(null)
  const messageCache = ref(new MessageCache(50))
  const isLoadingConversations = ref(false)
  const isLoadingConversation = ref(false)
  const failedConversationUUID = ref(null)
  const history = ref({ beforeID: 0, pages: 1, loading: false })
  const hasOlderMessages = computed(() => history.value.beforeID > 0)
  const messageCacheVersion = ref(0)
  const conversationPreviewUpdates = new WeakMap()
  let messageUpdateVersion = 0
  let conversationLoadVersion = 0

  const getCurrentConversationMessages = computed(() => {
    messageCacheVersion.value // Force reactivity tracking
    const convId = currentConversation.value?.uuid
    if (!convId) return []
    return messageCache.value.getAllPagesMessages(convId)
  })
  const getCurrentConversationLastMessage = computed(
    () => getCurrentConversationMessages.value.at(-1) || null
  )
  const hasConversations = computed(() => conversations.value?.length > 0)
  const getConversations = computed(() => {
    if (conversations.value) {
      return conversations.value.sort(
        (a, b) => new Date(b.last_message.created_at) - new Date(a.last_message.created_at)
      )
    }
    return []
  })
  const supportSyncConversation = computed(() => userStore.isSupportSync
    ? getConversations.value.find(({ status_category }) => status_category && status_category !== 'resolved')
    : undefined
  )

  const updateConversationListLastMessage = (
    conversationUUID,
    message,
    incrementUnread = false
  ) => {
    if (!conversations.value || !Array.isArray(conversations.value)) return

    const conv = conversations.value.find((c) => c.uuid === conversationUUID)
    if (!conv) return

    conv.last_message = {
      uuid: message.uuid,
      attachments: message.attachments || [],
      content: message.text_content !== '' ? message.text_content : message.content,
      created_at: message.created_at,
      status: message.status,
      author: {
        id: message.author.id,
        first_name: message.author.first_name || '',
        last_name: message.author.last_name || '',
        avatar_url: message.author.avatar_url || '',
        availability_status: message.author.availability_status || '',
        type: message.author.type || '',
        active_at: message.author.active_at || null
      }
    }

    if (incrementUnread) {
      conv.unread_message_count = (conv.unread_message_count || 0) + 1
      conv.unread_messages = [...(conv.unread_messages || []), message]
        .sort((a, b) => compareMessageEditTimes(b.created_at, a.created_at) || (b.id || 0) - (a.id || 0))
        .slice(0, 3)
    }
  }

  const addMessageToConversation = (conversationUUID, message) => {
    messageCache.value.addMessage(conversationUUID, message)
    messageUpdateVersion++
    messageCacheVersion.value++ // Trigger reactivity
    const shouldIncrementUnread = ['agent', 'ai_assistant'].includes(message.author?.type)
    updateConversationListLastMessage(conversationUUID, message, shouldIncrementUnread)
  }

  const addPendingMessage = (conversationUUID, messageText, authorType, authorId, files = []) => {
    const pendingMessage = {
      content: messageText,
      content_type: 'text',
      author: {
        type: authorType,
        id: authorId,
        first_name: userStore.firstName || '',
        last_name: userStore.lastName || '',
        avatar_url: '',
        availability_status: '',
        active_at: null
      },
      attachments: [],
      uuid: `pending-${Date.now()}`,
      status: files.length > 0 ? 'uploading' : 'sending',
      created_at: new Date().toISOString()
    }
    messageCache.value.addMessage(conversationUUID, pendingMessage)
    messageCacheVersion.value++ // Trigger reactivity

    updateConversationListLastMessage(conversationUUID, pendingMessage)

    return pendingMessage.uuid
  }

  const replaceMessage = (conversationUUID, msgID, actualMessage) => {
    messageCache.value.updateMessage(conversationUUID, msgID, actualMessage)
    messageCacheVersion.value++ // Trigger reactivity
    updateConversationListLastMessage(conversationUUID, actualMessage)
  }

  const removeMessage = (conversationUUID, msgID) => {
    messageCache.value.removeMessage(conversationUUID, msgID)
    messageCacheVersion.value++ // Trigger reactivity
  }

  const applyMessageUpdate = (update) => {
    const {
      conversation_uuid: conversationUUID,
      uuid, content, text_content, content_type, updated_at, edited_at, recalled_at,
      conversation_last_message, unread_message_count
    } = update
    if (!conversationUUID || !uuid || !updated_at) return
    messageUpdateVersion++

    const patch = { content, text_content, content_type, updated_at, edited_at }
    const message = messageCache.value.getMessage(conversationUUID, uuid)
    const staleMessage = compareMessageEditTimes(message?.updated_at, updated_at) > 0
    if (recalled_at) {
      removeMessage(conversationUUID, uuid)
      if (previewUnreadUUID.value === uuid) previewUnreadUUID.value = null
    } else if (message && !staleMessage) {
      messageCache.value.updateMessage(conversationUUID, uuid, patch)
      messageCacheVersion.value++
    }

    const conversation = conversations.value?.find(({ uuid }) => uuid === conversationUUID)
    if (!conversation) return

    const previews = conversation.unread_messages || []
    const preview = previews.find((message) => message.uuid === uuid)
    const stalePreview = compareMessageEditTimes(preview?.updated_at, updated_at) > 0
    if (recalled_at && preview) {
      conversation.unread_messages = previews.filter((message) => message.uuid !== uuid)
    } else if (preview && !stalePreview) {
      Object.assign(preview, patch)
    }

    const lastPreviewUpdate = conversationPreviewUpdates.get(conversation)
    const currentSummary = !staleMessage && !stalePreview &&
      compareMessageEditTimes(updated_at, lastPreviewUpdate) >= 0 &&
      compareMessageEditTimes(updated_at, conversation.last_message?.created_at) >= 0
    if (currentSummary) {
      conversationPreviewUpdates.set(conversation, updated_at)
      if (conversation_last_message) conversation.last_message = conversation_last_message
      if (typeof unread_message_count === 'number') {
        conversation.unread_message_count = Math.min(conversation.unread_message_count, unread_message_count)
      }
    }

    if (recalled_at && (!currentSummary ||
      (preview && conversation.unread_message_count > conversation.unread_messages.length))) {
      void fetchConversations(true, true)
    }
  }

  const sessionGuard = () => {
    const cache = messageCache.value
    const token = userStore.userSessionToken
    const account = userStore.isSupportSync && userStore.userID
    return () => cache === messageCache.value && (account
      ? !!userStore.userSessionToken && userStore.isSupportSync && account === userStore.userID
      : token === userStore.userSessionToken)
  }

  // Retry a snapshot that raced a live message, edit, or recall.
  const fetchAfterMessageUpdates = async (request, isCurrent) => {
    let response, version
    do {
      version = messageUpdateVersion
      response = await request()
      if (!isCurrent()) return null
    } while (version !== messageUpdateVersion)
    return response
  }

  const loadConversation = async (conversationUUID, force = false, silent = false) => {
    if (!conversationUUID) return false
    if (silent && isLoadingConversation.value) return true

    if (currentConversation.value?.uuid === conversationUUID && !force) {
      return true
    }

    const version = ++conversationLoadVersion
    const sameSession = sessionGuard()
    const isCurrent = () => version === conversationLoadVersion && sameSession()
    try {
      if (!silent) {
        isLoadingConversation.value = true
        failedConversationUUID.value = null
      }
      const snapshot = await fetchAfterMessageUpdates(async () => {
        const { data: { data } } = await api.getChatConversation(conversationUUID)
        const messages = [...data.messages]
        let boundary = data
        let pages = 1
        // On reconnect, refresh the pages already loaded so missed edits and recalls are reflected.
        while (silent && isCurrent() && currentConversation.value?.uuid === conversationUUID &&
          pages < history.value.pages && boundary.has_more_messages && boundary.next_before_id) {
          const response = await api.getOlderChatMessages(conversationUUID, boundary.next_before_id)
          boundary = response.data.data
          messages.push(...boundary.messages)
          pages++
        }
        return { data, messages, boundary, pages }
      }, isCurrent)
      if (!snapshot || !isCurrent()) return false
      const { data, messages, boundary, pages } = snapshot
      const conversation = data.conversation
      conversation.business_hours_id = data.business_hours_id
      conversation.working_hours_utc_offset = data.working_hours_utc_offset
      setCurrentConversation(conversation)
      replaceMessages(messages, boundary, pages)
      const listItem = conversations.value?.find(({ uuid }) => uuid === conversationUUID)
      if (listItem && conversation.last_message) {
        listItem.last_message = conversation.last_message
      }
    } catch (error) {
      if (!isCurrent()) return false
      if (!silent) failedConversationUUID.value = conversationUUID
      console.error('Error fetching conversation:', error)
      return false
    } finally {
      if (version === conversationLoadVersion) isLoadingConversation.value = false
    }
    return true
  }

  const replaceMessages = (newMessages, boundary = {}, pages = 1) => {
    const convId = currentConversation.value?.uuid
    if (!convId) return
    if (Array.isArray(newMessages)) {
      messageCache.value.purgeConversation(convId)
      messageCache.value.addMessages(convId, newMessages, 1, 1)
      history.value = {
        beforeID: boundary.has_more_messages ? boundary.next_before_id : 0,
        pages,
        loading: false
      }
    }
    messageCacheVersion.value++ // Trigger reactivity
  }

  const clearMessages = () => {
    replaceMessages([])
  }

  const loadOlderMessages = async () => {
    const conversationUUID = currentConversation.value?.uuid
    const page = history.value
    if (!conversationUUID || !page.beforeID || page.loading || isLoadingConversation.value) return null

    const beforeID = page.beforeID
    page.loading = true
    const sameSession = sessionGuard()
    const isCurrent = () => history.value === page && sameSession()
    try {
      const response = await fetchAfterMessageUpdates(
        () => api.getOlderChatMessages(conversationUUID, beforeID),
        isCurrent
      )
      if (!response || !isCurrent()) return null
      const { messages, has_more_messages, next_before_id } = response.data.data
      page.pages++
      page.beforeID = has_more_messages ? next_before_id : 0
      messageCache.value.addMessages(conversationUUID, messages, page.pages, page.pages)
      messageCacheVersion.value++
      return true
    } catch (error) {
      console.error('Error fetching older messages:', error)
      return false
    } finally {
      page.loading = false
    }
  }

  const setTypingStatus = (conversationUUID, status) => {
    if (!conversationUUID) return
    if (currentConversation.value?.uuid !== conversationUUID) return

    if (typingTimeout) {
      clearTimeout(typingTimeout)
      typingTimeout = null
    }

    isTyping.value = status

    if (status) {
      typingTimeout = setTimeout(() => {
        isTyping.value = false
        typingTimeout = null
      }, TYPING_RECEIVE_TIMEOUT)
    }
  }

  const setCurrentConversation = (conversation) => {
    conversationLoadVersion++
    isLoadingConversation.value = false
    failedConversationUUID.value = null
    if (conversation?.uuid !== currentConversation.value?.uuid) {
      history.value = { beforeID: 0, pages: 1, loading: false }
    }
    isTyping.value = false
    if (typingTimeout) {
      clearTimeout(typingTimeout)
      typingTimeout = null
    }
    currentConversation.value = conversation || {}
  }

  const fetchConversations = async (force = false, silent = false) => {
    if (!userStore.userSessionToken) {
      return true
    }

    if (!force && Array.isArray(conversations.value)) {
      return true
    }

    const sameSession = sessionGuard()
    try {
      if (!silent) isLoadingConversations.value = true
      const response = await fetchAfterMessageUpdates(api.getChatConversations, sameSession)
      if (!response || !sameSession()) return false
      conversations.value = response.data.data || []
      return true
    } catch {
      return false
    } finally {
      if (!silent && sameSession()) isLoadingConversations.value = false
    }
  }

  const resetSession = () => {
    setCurrentConversation(null)
    messageCache.value = new MessageCache(50)
    conversations.value = null
    isLoadingConversations.value = false
    previewUnreadUUID.value = null
    drafts.value = {}
    preChatDraft.value = {}
    handoffDraft.value = {}
  }

  const updateCurrentConversationLastSeen = async () => {
    const conversationUUID = currentConversation.value?.uuid
    if (!conversationUUID) return
    const sameSession = sessionGuard()
    try {
      await api.updateConversationLastSeen(conversationUUID)
      if (sameSession() && Array.isArray(conversations.value)) {
        const conv = conversations.value.find((c) => c.uuid === conversationUUID)
        if (conv) {
          conv.unread_message_count = 0
          conv.unread_messages = []
        }
      }
    } catch (error) {
      console.error('Error updating last seen:', error)
    }
  }

  const updateCurrentConversation = (data) => {
    const conversation = conversations.value?.find(({ uuid }) => uuid === data.uuid)
    if (data.reply_preview_dismissed_through) {
      const order = compareMessageEditTimes(data.reply_preview_dismissed_through, conversation?.reply_preview_dismissed_through)
      if (order < 0 || (order === 0 && data.reply_preview_dismissed_message_id <= conversation.reply_preview_dismissed_message_id)) return
      messageUpdateVersion++
    }

    if (currentConversation.value?.uuid === data.uuid) {
      deepMerge(currentConversation.value, data)
    }
    if (conversation) deepMerge(conversation, data)
  }

  const addConversationToList = (conversation) => {
    conversation.unread_message_count = 0
    if (!conversations.value) {
      conversations.value = []
    }
    const existingIndex = conversations.value.findIndex((c) => c.uuid === conversation.uuid)
    if (existingIndex >= 0) {
      conversations.value[existingIndex] = conversation
      return
    }
    conversations.value.push(conversation)
  }

  return {
    drafts,
    preChatDraft,
    handoffDraft,
    previewUnreadUUID,
    messageCache,
    isTyping,
    conversations,
    currentConversation,
    isLoadingConversations,
    isLoadingConversation,
    failedConversationUUID,

    getCurrentConversationMessages,
    getCurrentConversationLastMessage,
    hasOlderMessages,
    hasConversations,
    getConversations,
    supportSyncConversation,

    addMessageToConversation,
    addPendingMessage,
    replaceMessage,
    removeMessage,
    applyMessageUpdate,
    replaceMessages,
    clearMessages,
    setTypingStatus,
    setCurrentConversation,
    resetSession,
    fetchConversations,
    loadConversation,
    loadOlderMessages,
    updateCurrentConversationLastSeen,
    updateConversationListLastMessage,
    updateCurrentConversation,
    addConversationToList
  }
})
