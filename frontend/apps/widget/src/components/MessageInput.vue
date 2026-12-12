<template>
  <div class="focus:ring-0 focus:outline-none">
    <ReplyButtons
      v-if="quickReplies.length"
      :replies="quickReplies"
      :disabled="isSending || isUploading || !!attachment"
      align="end"
      class="px-2 pb-2"
      @select="sendQuickReply"
    />
    <!-- Message Input -->
    <div class="p-2 border-t" @mousedown.self="keepTextareaFocused" @click.self="focusTextarea">
      <!-- Unified Input Container -->
      <div
        class="border border-input rounded-lg bg-background transition-colors duration-150 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring"
        @mousedown.self="keepTextareaFocused"
        @click.self="focusTextarea"
        @dragover="handleDragOver"
        @drop="handleDrop"
      >
        <!-- Textarea Container -->
        <div class="relative p-2" @mousedown.self="keepTextareaFocused" @click.self="focusTextarea">
          <!-- A zero-width placeholder tracks the native value, including IME composition. -->
          <Textarea
            v-model="newMessage"
            @keydown="handleKeydown"
            @input="handleTyping"
            @paste="handlePaste"
            :data-clipboard-image-preview="fileUploadEnabled ? '' : undefined"
            :aria-label="$t('globals.terms.typeMessage')"
            placeholder="&#8203;"
            :disabled="sendMode === 'composer' || isUploading"
            maxlength="10000"
            class="peer w-full max-h-32 resize-none border-0 bg-transparent focus:ring-0 focus:outline-none focus-visible:ring-0 p-0 shadow-none"
            style="min-height: 20px; height: 20px"
            ref="messageInput"
          ></Textarea>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute inset-x-2 top-2 hidden select-none truncate text-base text-muted-foreground peer-placeholder-shown:block peer-disabled:opacity-50 sm:text-sm [.mobile_&]:text-[16px]"
          >
            {{ $t('globals.terms.typeMessage') }}
          </span>
        </div>

        <AttachmentDraftPreview
          v-if="attachment"
          :attachment="attachment"
          :disabled="isUploading"
          class="mx-2 mb-2"
          @remove="clearAttachment"
        />

        <!-- Actions and Send Button -->
        <div
          class="flex justify-between items-center px-2 pb-2"
          @mousedown.self="keepTextareaFocused"
          @click.self="focusTextarea"
        >
          <!-- Message Input Actions (file upload + emoji) -->
          <MessageInputActions
            :fileUploadEnabled="fileUploadEnabled"
            :canUploadFiles="!attachment"
            :emojiEnabled="config.features?.emoji || false"
            :uploading="isUploading"
            :disabled="isSending || isUploading"
            @fileUpload="handleFileUpload"
            @emojiSelect="handleEmojiSelect"
          />

          <!-- Send Button -->
          <Button
            type="button"
            @click="sendMessage()"
            :aria-label="$t('globals.messages.send')"
            :aria-busy="isSending || isUploading || undefined"
            size="sm"
            class="h-9 w-9 p-0 rounded-full disabled:opacity-50 disabled:cursor-not-allowed border-0"
            :disabled="(!newMessage.trim() && !attachment) || isUploading || isSending"
          >
            <LoaderCircle v-if="attachment && isUploading" class="w-4 h-4 animate-spin" aria-hidden="true" />
            <ArrowUp v-else class="w-4 h-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, nextTick, watch, onMounted } from 'vue'
import { ArrowUp, LoaderCircle } from 'lucide-vue-next'
import { Button } from '@shared-ui/components/ui/button'
import ReplyButtons from './ReplyButtons.vue'
import { Textarea } from '@shared-ui/components/ui/textarea'
import { useWidgetStore } from '@widget/store/widget.js'
import { useChatStore } from '@widget/store/chat.js'
import { useUserStore } from '@widget/store/user.js'
import { handleHTTPError } from '@shared-ui/utils/http.js'
import { sendWidgetTyping } from '@widget/websocket.js'
import { useTypingIndicator } from '@shared-ui/composables/useTypingIndicator.js'
import { useAttachmentDraft } from '@widget/composables/useAttachmentDraft.js'
import MessageInputActions from './MessageInputActions.vue'
import AttachmentDraftPreview from './AttachmentDraftPreview.vue'
import api, { matchesChatInitSession, saveSession, saveSupportSyncSession } from '@widget/api/index.js'

import { useProactiveStore } from '@widget/store/proactive.js'
const proactive = useProactiveStore()
const emit = defineEmits(['error'])
const widgetStore = useWidgetStore()
const chatStore = useChatStore()
const userStore = useUserStore()
const messageInput = ref(null)
const draftKey = computed(
  () => chatStore.currentConversation?.uuid || proactive.pending?.id || 'new'
)
const newMessage = computed({
  get: () => chatStore.drafts[draftKey.value] || '',
  set: (value) => {
    chatStore.drafts[draftKey.value] = value
  }
})
const isUploading = ref(false)
const sendMode = ref(null)
const isSending = computed(() => sendMode.value !== null)
const config = computed(() => widgetStore.config)
const fileUploadEnabled = computed(() => config.value.features?.file_upload ?? false)
const { attachment, handlePaste, handleDragOver, handleDrop, clearAttachment } =
  useAttachmentDraft(() => fileUploadEnabled.value && !isSending.value && !isUploading.value)
watch([draftKey, () => chatStore.drafts, fileUploadEnabled], clearAttachment, { flush: 'sync' })

const quickReplies = computed(() => {
  if (chatStore.currentConversation?.uuid) return []
  const audience = userStore.isVisitor ? config.value.visitors : config.value.users
  return audience?.quick_replies ?? []
})

const getTextareaEl = () => messageInput.value?.$el

const hasTextareaFocus = (textarea) =>
  textarea.ownerDocument.activeElement === textarea && textarea.ownerDocument.hasFocus()

const keepTextareaFocused = (event) => {
  const textarea = getTextareaEl()
  // Pressing the surrounding padding would otherwise blur the textarea before click.
  if (event.button === 0 && textarea && hasTextareaFocus(textarea)) event.preventDefault()
}

const focusTextarea = () => {
  const textarea = getTextareaEl()
  if (textarea && !textarea.disabled && !hasTextareaFocus(textarea)) {
    textarea.focus({ preventScroll: true })
  }
}

const focusTextareaAfterRender = () => {
  nextTick(() => {
    if (widgetStore.isOpen) focusTextarea()
  })
}

onMounted(focusTextareaAfterRender)
watch(
  () => widgetStore.isOpen,
  (open) => {
    if (open) focusTextareaAfterRender()
  }
)

// Setup typing indicator
const { startTyping, stopTyping } = useTypingIndicator((isTyping) => {
  if (chatStore.currentConversation?.uuid) {
    sendWidgetTyping(isTyping, chatStore.currentConversation.uuid)
  }
})

const initChatConversation = async (messageText, files = [], preserveDraft = false) => {
  const sourceDraftKey = draftKey.value
  const unsentDraft = preserveDraft ? newMessage.value : ''
  const sourceDrafts = chatStore.drafts
  const sourceSessionToken = userStore.userSessionToken
  const sourceConversation = chatStore.currentConversation
  const sourceDelivery = proactive.pending
  const resp = await api.initChatConversation(
    { message: messageText, ...proactive.replyPayload() },
    files
  )
  // Identity resets replace drafts even when an anonymous session has no token.
  // A completed upload must not restore the previous identity after a reset.
  const data = resp.data.data
  if (chatStore.drafts !== sourceDrafts || !matchesChatInitSession(userStore, sourceSessionToken, data)) return false
  const {
    conversation,
    identity_provider,
    session_token,
    user,
    messages,
    business_hours_id,
    working_hours_utc_offset
  } = data
  conversation.business_hours_id = business_hours_id
  conversation.working_hours_utc_offset = working_hours_utc_offset

  if (!userStore.userSessionToken && session_token) {
    if (identity_provider === 'support-sync') saveSupportSyncSession(session_token, user, userStore)
    else saveSession(session_token, user, userStore, true)
  }

  // Add the new conversation to the list
  chatStore.addConversationToList(conversation)

  // Picking a file sends it immediately, but must not discard a typed text draft
  // when its key changes from "new" (or a campaign ID) to the conversation UUID.
  if (unsentDraft) {
    chatStore.drafts[conversation.uuid] = unsentDraft
    if (chatStore.drafts[sourceDraftKey] === unsentDraft) delete chatStore.drafts[sourceDraftKey]
  }

  // An upload may finish after the visitor has opened another conversation.
  if (
    chatStore.currentConversation === sourceConversation &&
    proactive.pending === sourceDelivery
  ) {
    chatStore.setCurrentConversation(conversation)
    chatStore.replaceMessages(messages, data)
  }
  if (proactive.pending === sourceDelivery) proactive.replied()
  return true
}

const sendMessageToConversation = async (conversationUUID, messageText, tempMessageID) => {
  const sourceDrafts = chatStore.drafts
  const messageResp = await api.sendChatMessage(conversationUUID, {
    message: messageText
  })

  if (chatStore.drafts !== sourceDrafts) return
  if (tempMessageID && messageResp.data.data) {
    chatStore.replaceMessage(
      conversationUUID,
      tempMessageID,
      messageResp.data.data
    )
  }
  if (messageResp.data.data) {
    chatStore.updateConversationListLastMessage(
      conversationUUID,
      messageResp.data.data
    )
  }
}

const sendMessage = async (suggestedReply) => {
  if (isSending.value || isUploading.value) return

  const isSuggestedReply = suggestedReply !== undefined
  if (attachment.value) {
    if (!isSuggestedReply) await sendAttachmentDraft()
    return
  }

  const messageText = (suggestedReply ?? newMessage.value).trim()
  if (!messageText) return
  const sourceDrafts = chatStore.drafts
  const sourceDraftKey = draftKey.value
  const conversationUUID = chatStore.currentConversation?.uuid

  if (!isSuggestedReply) {
    stopTyping()
    newMessage.value = ''
  }

  // Add pending message before API call so we can remove it on failure.
  let tempMessageID = null
  if (conversationUUID) {
    tempMessageID = chatStore.addPendingMessage(
      conversationUUID,
      messageText,
      userStore.isVisitor ? 'visitor' : 'contact',
      userStore.userID
    )
  }
  try {
    sendMode.value = isSuggestedReply ? 'suggested' : 'composer'
    if (!conversationUUID) {
      await initChatConversation(messageText)
    } else {
      await sendMessageToConversation(conversationUUID, messageText, tempMessageID)
    }
    emit('error', '')
  } catch (error) {
    if (chatStore.drafts !== sourceDrafts) return
    // Remove failed message if we have a temp ID.
    if (tempMessageID) {
      chatStore.removeMessage(conversationUUID, tempMessageID)
    }

    if (!isSuggestedReply) sourceDrafts[sourceDraftKey] = messageText
    if (draftKey.value === sourceDraftKey) emit('error', handleHTTPError(error).message)
  } finally {
    sendMode.value = null
    if (!isSuggestedReply) focusTextareaAfterRender()
  }
}

const sendQuickReply = (reply) => {
  if (isSending.value || isUploading.value || attachment.value) return
  newMessage.value = reply
  sendMessage()
}

const sendSuggestedReply = (reply) => sendMessage(reply)

defineExpose({ sendQuickReply, sendSuggestedReply, handleDragOver, handleDrop })

// Handle typing events
const handleTyping = () => {
  startTyping()
}

// Handle Enter vs Shift+Enter for new lines
const handleKeydown = (event) => {
  // Enter confirms an IME candidate. Safari can clear isComposing before keydown.
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey && !attachment.value) {
    event.preventDefault()
    sendMessage()
  }
}

// File upload handler
const handleFileUpload = async (files, messageText = '', preserveDraft = true) => {
  if (!fileUploadEnabled.value || !files?.length || isUploading.value || isSending.value)
    return false

  const selectedFiles = Array.from(files)
  const conversationUUID = chatStore.currentConversation?.uuid
  const sourceDrafts = chatStore.drafts
  isUploading.value = true
  stopTyping()
  emit('error', '')

  const fileNames = selectedFiles.map((f) => f.name).join(', ')

  const trimmedFileNames =
    fileNames.length > 40 ? fileNames.slice(0, 40).trimEnd() + '...' : fileNames
  const pendingMessage = messageText || trimmedFileNames
  const tempMessageID = conversationUUID
    ? chatStore.addPendingMessage(
        conversationUUID,
        pendingMessage,
        userStore.isVisitor ? 'visitor' : 'contact',
        userStore.userID,
        selectedFiles
      )
    : null

  try {
    if (!conversationUUID) {
      return await initChatConversation(messageText, selectedFiles, preserveDraft)
    }

    const resp = messageText
      ? await api.uploadMedia(conversationUUID, selectedFiles, messageText)
      : await api.uploadMedia(conversationUUID, selectedFiles)
    if (sourceDrafts !== chatStore.drafts) return false
    if (tempMessageID && resp.data.data) {
      chatStore.replaceMessage(conversationUUID, tempMessageID, resp.data.data)
    }
    if (resp.data.data) {
      chatStore.updateConversationListLastMessage(conversationUUID, resp.data.data)
    }
    return true
  } catch (error) {
    if (sourceDrafts !== chatStore.drafts) return false
    // Remove failed upload message
    if (tempMessageID) {
      chatStore.removeMessage(conversationUUID, tempMessageID)
    }
    emit('error', handleHTTPError(error).message)
    return false
  } finally {
    isUploading.value = false
  }
}

const sendAttachmentDraft = async () => {
  const draft = attachment.value
  const drafts = chatStore.drafts
  const key = draftKey.value
  const text = newMessage.value
  const sent = await handleFileUpload([draft.file], text.trim(), false)
  if (drafts !== chatStore.drafts) return
  if (sent) {
    if (drafts[key] === text) delete drafts[key]
    if (attachment.value === draft) clearAttachment()
  }
  if (draftKey.value === key) focusTextareaAfterRender()
}

// Handle emoji selection.
const handleEmojiSelect = (emoji) => {
  const textarea = getTextareaEl()
  if (textarea && textarea.selectionStart !== undefined) {
    // Insert emoji at cursor position
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const before = newMessage.value.substring(0, start)
    const after = newMessage.value.substring(end)

    newMessage.value = before + emoji + after

    // Restore cursor position after emoji
    nextTick(() => {
      const newPos = start + emoji.length
      textarea.setSelectionRange(newPos, newPos)
      textarea.focus()
    })
  } else {
    // Fallback: append emoji
    newMessage.value += emoji
  }
}

// Auto-resize textarea on input.
watch(newMessage, () => {
  nextTick(() => {
    const textarea = getTextareaEl()
    if (!textarea) return
    textarea.style.height = '20px'
    textarea.style.height = Math.min(textarea.scrollHeight, 128) + 'px'
  })
})
</script>
