<template>
  <div class="relative flex h-full flex-col">
    <div
      class="flex min-h-0 flex-1 flex-col"
      :class="{ invisible: openArticle }"
      @dragover="handleDragOver"
      @drop="handleDrop"
    >
      <!-- Chat header -->
      <ChatHeader @goBack="goBack" @error="handleError" />

      <ConversationLoading
        v-if="chatStore.isLoadingConversation || chatStore.failedConversationUUID"
        :failed="!!chatStore.failedConversationUUID"
        @retry="chatStore.loadConversation(chatStore.failedConversationUUID, true)"
      />
      <template v-else>
        <ProactiveMessage
          v-if="showPreChatForm && proactive.pending"
          :pending="proactive.pending"
          class="px-4 pt-4"
        />

        <PreChatForm
          v-if="showPreChatForm"
          ref="preChatForm"
          @submit="handlePreChatFormSubmit"
          :exclude-default-fields="!!userStore.userSessionToken"
          :is-submitting="isInitializing"
          class="flex-1 min-h-0"
        />

        <ChatMessages
          v-else
          ref="chatMessages"
          :showPreChatForm="showPreChatForm"
          :handoff-form-submitting="isSubmittingHandoffForm"
          @suggested-reply="sendSuggestedReply"
          @handoff-form-submit="submitHandoffForm"
          @open-help-article="showHelpArticle"
        />

        <WidgetError :errorMessage="errorMessage" />

        <MessageInput
          v-if="!showPreChatForm && !isConversationClosed && !hasPendingHandoffForm"
          ref="messageInput"
          @error="handleError"
        />

        <div v-if="isConversationClosed" class="border-t p-4 text-center text-sm text-muted-foreground">
          {{ $t('widget.conversationClosed') }}
        </div>
      </template>
    </div>
    <div v-if="openArticle" class="absolute inset-0 z-10 flex flex-col bg-background">
      <ChatHelpArticle :link="openArticle" @back="returnToChat" />
    </div>
  </div>
</template>

<script setup>
import { ref, computed, defineAsyncComponent, nextTick, watch } from 'vue'
import ConversationLoading from '@widget/components/ConversationLoading.vue'
import { useWidgetStore } from '@widget/store/widget.js'
import { useUserStore } from '@widget/store/user.js'
import { useChatStore } from '@widget/store/chat.js'
import { useHelpStore } from '@widget/store/help.js'
import { handleHTTPError } from '@shared-ui/utils/http.js'
import api, { matchesChatInitSession, saveSession, saveSupportSyncSession } from '@widget/api/index.js'
import WidgetError from '@widget/components/WidgetError.vue'
import ChatHeader from '@widget/components/ChatHeader.vue'
import ChatMessages from '@widget/components/ChatMessages.vue'
import MessageInput from '@widget/components/MessageInput.vue'
import ProactiveMessage from '@widget/components/ProactiveMessage.vue'
import { resolvePreChatForm } from '@widget/utils/preChatForm.js'

import { useProactiveStore } from '@widget/store/proactive.js'

const PreChatForm = defineAsyncComponent({
  loader: () => import('@widget/components/PreChatForm.vue'),
  loadingComponent: ConversationLoading
})
const ChatHelpArticle = defineAsyncComponent({
  loader: () => import('@widget/components/ChatHelpArticle.vue'),
  loadingComponent: ConversationLoading
})

const proactive = useProactiveStore()
const widgetStore = useWidgetStore()
const userStore = useUserStore()
const chatStore = useChatStore()
const helpStore = useHelpStore()
const errorMessage = ref('')
const messageInput = ref(null)
const preChatForm = ref(null)
const preChatFormSubmitted = ref(false)
const isInitializing = ref(false)
const isSubmittingHandoffForm = ref(false)
const config = computed(() => widgetStore.config)
const openArticle = ref(null)
let articleLink

const showHelpArticle = (article, link) => {
  openArticle.value = article
  articleLink = link
}

const returnToChat = async () => {
  openArticle.value = null
  const link = articleLink
  articleLink = null
  await nextTick()
  link?.focus({ preventScroll: true })
}

watch([() => chatStore.currentConversation?.uuid, () => helpStore.identity], () => {
  openArticle.value = null
  articleLink = null
})

const handleDragOver = (event) => (messageInput.value || preChatForm.value)?.handleDragOver?.(event)
const handleDrop = (event) => (messageInput.value || preChatForm.value)?.handleDrop?.(event)

// Determine if pre-chat form should be shown
const showPreChatForm = computed(() => {
  const preChatForm = resolvePreChatForm(
    config.value?.prechat_form,
    userStore.isVisitor
  )

  // Must be enabled and not submitted
  if (!preChatForm.enabled || preChatFormSubmitted.value) {
    return false
  }

  if (preChatForm.handoff_only) {
    return false
  }

  // Atleast one field must be enabled
  const hasEnabledFields = preChatForm.fields?.some((field) => field.enabled)
  if (!hasEnabledFields) {
    return false
  }

  const isAnonymous = !userStore.userSessionToken
  const isNewConversation = !!userStore.userSessionToken && !chatStore.currentConversation?.uuid
  return isAnonymous || isNewConversation
})

// Check if conversation is closed and replies are not allowed
const isConversationClosed = computed(() => {
  const status = chatStore.currentConversation?.status
  if (status !== 'Closed') return false

  const settingsKey = userStore.isVisitor ? 'visitors' : 'users'
  return config.value?.[settingsKey]?.prevent_reply_to_closed_conversation ?? false
})
const hasPendingHandoffForm = computed(() => {
  return !!chatStore.getCurrentConversationLastMessage?.meta?.handoff_form_pending
})

const goBack = () => {
  if (!chatStore.currentConversation?.uuid) proactive.abandon()
  widgetStore.navigateToMessages()
}

const handleError = (message) => {
  errorMessage.value = message
  if (message) {
    setTimeout(() => {
      errorMessage.value = ''
    }, 5000)
  }
}

const sendSuggestedReply = (reply) => {
  messageInput.value?.sendSuggestedReply(reply)
}

const submitHandoffForm = async ({ formData, message }) => {
  if (isSubmittingHandoffForm.value) return
  isSubmittingHandoffForm.value = true
  errorMessage.value = ''
  const uuid = chatStore.currentConversation.uuid
  try {
    await api.submitHandoffForm(uuid, formData)
    chatStore.replaceMessage(uuid, message.uuid, {
      ...message,
      meta: { ...message.meta, handoff_form_pending: false }
    })
    chatStore.handoffDraft = {}
  } catch (error) {
    errorMessage.value = handleHTTPError(error).message
  } finally {
    isSubmittingHandoffForm.value = false
  }
}

// Handle pre-chat form submission - init chat with form data and message
const handlePreChatFormSubmit = async ({ formData, message, files = [] }) => {
  if (isInitializing.value) return
  // With all form fields excluded, the form skips directly to the composer.
  if (!message && !files.length) {
    preChatFormSubmitted.value = true
    return
  }

  isInitializing.value = true
  errorMessage.value = ''
  const sourceDrafts = chatStore.drafts
  const sourceSessionToken = userStore.userSessionToken
  const sourceConversation = chatStore.currentConversation
  const sourceDelivery = proactive.pending

  try {
    const payload = {
      message: message,
      ...proactive.replyPayload()
    }

    if (Object.keys(formData).length > 0) {
      payload.form_data = formData
    }

    const resp = await api.initChatConversation(payload, files)
    const data = resp.data.data
    if (chatStore.drafts !== sourceDrafts || !matchesChatInitSession(userStore, sourceSessionToken, data)) return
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

    chatStore.addConversationToList(conversation)
    if (chatStore.currentConversation === sourceConversation && proactive.pending === sourceDelivery) {
      chatStore.setCurrentConversation(conversation)
      chatStore.replaceMessages(messages, data)
      preChatFormSubmitted.value = true
      chatStore.preChatDraft = {}
    }
    if (proactive.pending === sourceDelivery) proactive.replied()
  } catch (error) {
    if (chatStore.drafts === sourceDrafts) errorMessage.value = handleHTTPError(error).message
  } finally {
    isInitializing.value = false
  }
}
</script>
