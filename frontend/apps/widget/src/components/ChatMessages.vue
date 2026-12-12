<template>
  <div class="flex flex-col relative flex-1 min-h-0">
    <div
      class="flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] scrollbar-thin scrollbar-track-transparent scrollbar-thumb-muted-foreground/30 hover:scrollbar-thumb-muted-foreground/50"
      ref="messagesContainer"
      @scroll="handleMessageScroll"
      @load.capture="restoreHistoryPosition"
    >
      <div ref="contentEl" class="p-4 flex flex-col gap-4">
        <!-- Chat Intro -->
        <ChatIntro v-if="!props.showPreChatForm" :introText="config.chat_introduction" />

        <!-- Notice -->
        <NoticeBanner
          v-if="config.notice_banner.enabled === true && !props.showPreChatForm"
          :noticeText="config.notice_banner.text"
        />

        <ProactiveMessage
          v-if="proactive.pending && !chatStore.currentConversation?.uuid"
          :pending="proactive.pending"
        />

        <button
          v-if="chatStore.hasOlderMessages"
          type="button"
          class="self-center rounded-md px-3 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-60"
          :disabled="loadingOlder"
          @click="loadOlder"
        >
          {{ t(olderMessagesLabel) }}
        </button>

        <!-- Messages -->
        <TransitionGroup
          :key="chatStore.currentConversation?.uuid"
          :css="!loadingOlder"
          tag="div"
          enter-active-class="animate-slide-in"
          class="flex flex-col"
        >
          <div
            v-for="{ message, groupWithPrev, groupWithNext, canCopy, sizeKey } in messageRows"
            :key="message.uuid"
            v-message-row-size="sizeKey"
            :data-message-uuid="message.uuid"
            :class="[
              'flex flex-col',
              groupWithPrev ? 'mt-1' : 'mt-4 first:mt-0',
              message.author.type === 'contact' || message.author.type === 'visitor'
                ? 'items-end'
                : 'items-start'
            ]"
          >
            <CSATMessageBubble
              v-if="message.meta?.is_csat"
              :message="message"
              @submitted="handleCSATSubmitted"
            />

            <div
              v-else
              :class="[
                'relative group/reply max-w-[85%] px-4 py-3 rounded-2xl text-sm leading-5 break-words transition-colors duration-200',
                message.author.type === 'contact' || message.author.type === 'visitor'
                  ? [
                      'text-primary-foreground',
                      message.status === 'sending' || message.status === 'uploading'
                        ? 'bg-primary/60'
                        : message.status === 'failed'
                          ? 'bg-destructive/60'
                          : 'bg-primary'
                    ]
                  : 'bg-muted text-foreground',
                {
                  'show-quoted-text': isQuotedTextVisible(message.uuid),
                  'hide-quoted-text': !isQuotedTextVisible(message.uuid)
                }
              ]"
            >
              <div :data-reply-text="canCopy ? '' : undefined">
                <span v-if="message.content_type === 'text'" class="whitespace-pre-wrap">{{
                  message.content
                }}</span>
                <CitedMessageContent
                  v-else-if="message.meta?.ai_article_ids?.length"
                  :html="message.content"
                />
                <WidgetMessageHtml
                  v-else
                  :key="message.edited_at || message.uuid"
                  :html="message.content"
                  :attachments="message.attachments"
                  :help-center="message.author.type === 'agent' ? helpStore.data : null"
                  @open-help-article="(article, button) => emit('open-help-article', article, button)"
                />
              </div>
              <button
                v-if="canCopy"
                type="button"
                :aria-label="$t('globals.terms.copy')"
                :title="$t('globals.terms.copy')"
                class="absolute start-full top-1 flex size-8 items-center justify-center rounded-lg text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover/reply:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:hidden"
                @mousedown.prevent
                @click="replyCopy?.copyMessage($event.currentTarget.previousElementSibling)"
              >
                <Copy class="size-4" aria-hidden="true" />
              </button>
              <div
                v-if="containsQuoteMarkers(message.content)"
                @click="toggleQuote(message.uuid)"
                @keydown.enter.prevent="toggleQuote(message.uuid)"
                @keydown.space.prevent="toggleQuote(message.uuid)"
                tabindex="0"
                role="button"
                :aria-expanded="isQuotedTextVisible(message.uuid)"
                :class="[
                  'text-xs cursor-pointer px-2 py-1 w-max rounded-md transition-colors mt-1',
                  message.author.type === 'contact' || message.author.type === 'visitor'
                    ? 'text-primary-foreground/70 hover:bg-primary-foreground/10 hover:text-primary-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-primary'
                ]"
              >
                {{
                  isQuotedTextVisible(message.uuid)
                    ? t('conversation.hideQuotedText')
                    : t('conversation.showQuotedText')
                }}
              </div>
              <MessageAttachment class="mt-1" :attachments="message.attachments" />
              <div v-if="message.edited_at" class="mt-1 text-[10px] text-muted-foreground">
                {{ t('conversation.messageEdited') }}
              </div>

              <PreChatForm
                v-if="message.uuid === pendingHandoffMessageUUID"
                handoff-mode
                :is-submitting="props.handoffFormSubmitting"
                class="mt-3 border-t border-border pt-3"
                @submit="emit('handoff-form-submit', { ...$event, message })"
              />
            </div>

            <ReplyButtons
              v-if="message.uuid === suggestedReplyMessageUUID"
              :replies="message.meta.suggested_replies"
              class="mt-2 max-w-[85%]"
              @pointerdown="keepComposerFocus"
              @select="emit('suggested-reply', $event)"
            />

            <div
              v-if="!groupWithNext"
              class="text-[10px] text-muted-foreground mt-1 flex items-center gap-2"
            >
              <span v-if="message.author.type === 'agent'">
                {{
                  isSystemAutomaticReply(message)
                    ? t('widget.automaticReply')
                    : [message.author.first_name, message.author.last_name].filter(Boolean).join(' ')
                }}
                •
                {{ getMessageTime(message.created_at) }}
              </span>

              <span
                v-else-if="message.author.type === 'contact' || message.author.type === 'visitor'"
                class="flex items-center gap-1"
              >
                <span
                  v-if="message.status === 'sending' || message.status === 'uploading'"
                  class="flex items-center gap-1"
                >
                  <div
                    class="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin"
                  ></div>
                  <span v-if="message.status === 'sending'">
                    {{ $t('globals.messages.sending') }}
                  </span>
                  <span v-if="message.status === 'uploading'">
                    {{ $t('globals.messages.uploading') }}
                  </span>
                </span>
                <span v-else>
                  {{ getMessageTime(message.created_at) }}
                </span>
              </span>
            </div>
          </div>
        </TransitionGroup>

        <!-- Typing Indicator -->
        <div v-if="isTyping" class="flex flex-col items-start">
          <TypingIndicator bubble />
        </div>
      </div>
    </div>

    <!-- Sticky scroll to bottom button -->
    <ScrollToBottomButton
      :is-at-bottom="!hasUserScrolled"
      :unread-count="unreadMessages"
      @scroll-to-bottom="handleScrollToBottom"
    />
    <ReplyCopy
      v-if="widgetStore.isOpen"
      :key="chatStore.currentConversation?.uuid"
      ref="replyCopy"
      :container="messagesContainer"
    />
  </div>
</template>

<script setup>
import { ref, computed, nextTick, watch, defineAsyncComponent, onBeforeUnmount, provide } from 'vue'
import { useDocumentVisibility, useDebounceFn, useIntervalFn } from '@vueuse/core'
import { useWidgetStore } from '@widget/store/widget.js'
import { useChatStore } from '@widget/store/chat.js'
import { useHelpStore } from '@widget/store/help.js'
import { useUserStore } from '@widget/store/user.js'
import { getRelativeTime } from '@shared-ui/utils/datetime.js'
import { messageRowSizeKey, useMessageRowSize } from '@shared-ui/composables/useMessageRowSize.js'
import { useI18n } from 'vue-i18n'
import { Copy } from 'lucide-vue-next'
import ReplyCopy from './ReplyCopy.vue'
import WidgetMessageHtml from './WidgetMessageHtml.vue'
import ScrollToBottomButton from '@shared-ui/components/ScrollToBottomButton'
import ChatIntro from './ChatIntro.vue'
import ProactiveMessage from './ProactiveMessage.vue'
import { useProactiveStore } from '@widget/store/proactive.js'
import NoticeBanner from './NoticeBanner.vue'
import MessageAttachment from './MessageAttachment.vue'
import CSATMessageBubble from './CSATMessageBubble.vue'
import ConversationLoading from './ConversationLoading.vue'
import ReplyButtons from './ReplyButtons.vue'
import CitedMessageContent from './CitedMessageContent.vue'
import { TypingIndicator } from '@shared-ui/components/TypingIndicator'
import { containsQuoteMarkers } from '@shared-ui/utils/quotedContent.js'
import { useStickyScroll } from '@shared-ui/composables'
import { postToParent } from '@widget/api/index.js'
import { createImagePreviewCache, imagePreviewCacheKey } from '@widget/utils/imagePreviewCache.js'

const PreChatForm = defineAsyncComponent({
  loader: () => import('./PreChatForm.vue'),
  loadingComponent: ConversationLoading
})

const props = defineProps({
  showPreChatForm: {
    type: Boolean,
    default: false
  },
  handoffFormSubmitting: {
    type: Boolean,
    default: false
  }
})
const emit = defineEmits(['suggested-reply', 'handoff-form-submit', 'open-help-article'])

const keepComposerFocus = (event) => {
  if (
    event.button === 0 &&
    event.target.closest('button') &&
    event.target.ownerDocument.activeElement?.tagName === 'TEXTAREA'
  ) {
    event.preventDefault()
  }
}

const widgetStore = useWidgetStore()
const chatStore = useChatStore()
const helpStore = useHelpStore()
const userStore = useUserStore()

const imagePreviewCache = createImagePreviewCache()
provide(imagePreviewCacheKey, imagePreviewCache)
watch([() => chatStore.currentConversation?.uuid, () => userStore.userSessionToken, () => userStore.userID], imagePreviewCache.clear, { flush: 'sync' })
onBeforeUnmount(imagePreviewCache.clear)
const proactive = useProactiveStore()
const messagesContainer = ref(null)
const replyCopy = ref(null)
const contentEl = ref(null)
const vMessageRowSize = useMessageRowSize(contentEl)
const unreadMessageUUIDs = ref(new Set())
const unreadMessages = computed(() =>
  chatStore.getCurrentConversationMessages.filter((message) => unreadMessageUUIDs.value.has(message.uuid)).length
)
const currentConversationUUID = ref('')
let historyAnchor = null
const olderRequest = ref(null)
const loadingOlder = computed(() => olderRequest.value?.uuid === currentConversationUUID.value)
const olderLoadFailed = ref(false)
const olderMessagesLabel = computed(() => {
  if (loadingOlder.value) return 'globals.terms.loading'
  return olderLoadFailed.value ? 'globals.terms.tryAgain' : 'globals.terms.loadMore'
})
const quotedTextState = ref({})
const { t } = useI18n()

const { hasUserScrolled, scrollToBottom, scrollToOffset, handleScroll } = useStickyScroll(
  messagesContainer,
  contentEl,
  {
    observeContainer: true,
    tolerance: 1, // Allow fractional scroll positions without following a reader back to the bottom.
    skipAutoScroll: () => loadingOlder.value,
    onArriveBottom: () => {
      unreadMessageUUIDs.value.clear()
    }
  }
)

const config = computed(() => widgetStore.config)
const isTyping = computed(() => chatStore.isTyping)
const isLoadingConversation = computed(() => chatStore.isLoadingConversation)
const isSystemAutomaticReply = (message) =>
  message.meta?.is_automated === true &&
  !message.meta?.is_csat &&
  message.author.type === 'agent' &&
  message.author.first_name === 'System' &&
  !message.author.last_name

const GROUP_WINDOW_MS = 60_000
const canGroup = (a, b) => {
  if (!a || !b) return false
  if (a.meta?.is_csat || b.meta?.is_csat) return false
  if (a.status === 'failed' || b.status === 'failed') return false
  if (!a.author?.id || a.author.id !== b.author?.id) return false
  if (isSystemAutomaticReply(a) !== isSystemAutomaticReply(b)) return false
  const aBucket = Math.floor(new Date(a.created_at).getTime() / GROUP_WINDOW_MS)
  const bBucket = Math.floor(new Date(b.created_at).getTime() / GROUP_WINDOW_MS)
  return aBucket === bBucket
}
function canCopyReply(message) {
  if (message.author.type !== 'agent' && message.author.type !== 'ai_assistant') return false
  const text = message.content_type === 'text'
    ? message.content
    : message.text_content || message.content?.replace(/<[^>]+>/g, '')
  return !!text?.trim()
}

const messageRows = computed(() => {
  const messages = chatStore.getCurrentConversationMessages
  let groupWithNext = false
  return messages.map((message, index) => {
    const groupWithPrev = groupWithNext
    groupWithNext = canGroup(message, messages[index + 1])
    return {
      message, groupWithPrev, groupWithNext,
      canCopy: canCopyReply(message),
      sizeKey: messageRowSizeKey(message, index, messages.length)
    }
  })
})
const suggestedReplyMessageUUID = computed(() => {
  const lastMessage = chatStore.getCurrentConversationLastMessage
  if (
    lastMessage?.author?.type === 'ai_assistant' &&
    Array.isArray(lastMessage.meta?.suggested_replies) &&
    lastMessage.meta.suggested_replies.length > 0
  ) {
    return lastMessage.uuid
  }
  return ''
})
const pendingHandoffMessageUUID = computed(() => {
  const lastMessage = chatStore.getCurrentConversationLastMessage
  return lastMessage?.meta?.handoff_form_pending ? lastMessage.uuid : ''
})

// One clock per list. Appending a message reuses the existing time labels.
const now = ref(new Date())
useIntervalFn(() => { now.value = new Date() }, 60000)
const getMessageTime = computed(() => {
  const at = now.value
  const times = new Map()
  return (timestamp) => {
    if (!times.has(timestamp)) times.set(timestamp, getRelativeTime(new Date(timestamp), at))
    const relativeTime = times.get(timestamp)
    return relativeTime === 'now' ? t('widget.justNow') : relativeTime
  }
})

const isQuotedTextVisible = (messageUuid) => {
  return quotedTextState.value[messageUuid] || false
}

const toggleQuote = (messageUuid) => {
  quotedTextState.value[messageUuid] = !quotedTextState.value[messageUuid]
}

// handleCSATSubmitted updates the local message state when CSAT feedback is submitted.
const handleCSATSubmitted = ({ message_uuid, rating, feedback }) => {
  const currentMessage = chatStore.getCurrentConversationMessages.find(
    (m) => m.uuid === message_uuid
  )
  const updatedMeta = {
    ...currentMessage.meta,
    csat_submitted: true,
    is_csat: true
  }

  // Add submitted rating and feedback to meta if provided
  if (rating > 0) {
    updatedMeta.submitted_rating = rating
  }
  if (feedback && feedback.trim()) {
    updatedMeta.submitted_feedback = feedback.trim()
  }

  chatStore.replaceMessage(chatStore.currentConversation.uuid, message_uuid, {
    ...currentMessage,
    meta: updatedMeta
  })
}

const handleScrollToBottom = () => {
  historyAnchor = null
  unreadMessageUUIDs.value.clear()
  hasUserScrolled.value = false
  scrollToBottom()
}

const loadOlder = async () => {
  if (loadingOlder.value || isLoadingConversation.value || !chatStore.hasOlderMessages) return
  olderRequest.value = { uuid: currentConversationUUID.value }
  const request = olderRequest.value
  hasUserScrolled.value = true
  try {
    const loaded = await chatStore.loadOlderMessages()
    if (olderRequest.value === request) olderLoadFailed.value = loaded === false
    await nextTick()
  } finally {
    if (olderRequest.value === request) olderRequest.value = null
  }
}

const handleMessageScroll = () => {
  handleScroll()
  const container = messagesContainer.value
  if (historyAnchor && container?.scrollTop !== historyAnchor.scrollTop) historyAnchor = null
  if (widgetStore.isOpen && hasUserScrolled.value && container?.scrollTop <= 48 && !olderLoadFailed.value) {
    void loadOlder()
  }
}

// Older image previews can gain height after their rows have been inserted.
const restoreHistoryPosition = () => {
  if (!historyAnchor) return
  const { row, offset, scrollTop } = historyAnchor
  const container = messagesContainer.value
  if (!hasUserScrolled.value || container?.scrollTop !== scrollTop || !container.contains(row)) {
    historyAnchor = null
    return
  }
  const delta = row.getBoundingClientRect().top - container.getBoundingClientRect().top - offset
  if (Math.abs(delta) >= 0.5) {
    scrollToOffset(scrollTop + delta)
    historyAnchor.scrollTop = container.scrollTop
  }
}

// Measure the visible row immediately before Vue inserts the older messages.
watch(
  [() => chatStore.getCurrentConversationMessages[0]?.uuid, () => chatStore.hasOlderMessages],
  async ([newFirst], [previousFirst]) => {
    const container = messagesContainer.value
    const uuid = chatStore.currentConversation?.uuid
    if (!loadingOlder.value || !container?.clientHeight || !newFirst || !previousFirst ||
      uuid !== currentConversationUUID.value) return

    const top = container.getBoundingClientRect().top
    const anchor = [...container.querySelectorAll('[data-message-uuid]')].find(
      (row) => row.getBoundingClientRect().bottom > top
    )
    if (!anchor) return
    const offset = anchor.getBoundingClientRect().top - top
    await nextTick()
    if (container !== messagesContainer.value || uuid !== chatStore.currentConversation?.uuid) return
    if (!hasUserScrolled.value) {
      scrollToBottom()
    } else if (container.contains(anchor)) {
      historyAnchor = { row: anchor, offset, scrollTop: container.scrollTop }
      restoreHistoryPosition()
    }
  }
)

// Debounced version for tab-switch and widget-open triggers only.
// New message and conversation switch call the store function directly.
const debouncedUpdateLastSeen = useDebounceFn(() => {
  // Make sure widget is open and there's a convo loaded.
  if (widgetStore.isOpen && !document.hidden && chatStore.currentConversation?.uuid) {
    chatStore.updateCurrentConversationLastSeen()
  }
}, 2000)

const visibility = useDocumentVisibility()
if (new URLSearchParams(window.location.search).get('image_viewer_warmup') === '1') {
  watch(
    () => widgetStore.isOpen && visibility.value === 'visible' && !isLoadingConversation.value &&
      chatStore.getCurrentConversationMessages.some(message => message.attachments?.some(attachment =>
        attachment.url && attachment.content_type?.startsWith('image/')
      )),
    (hasImages) => {
      if (hasImages) postToParent({ type: 'PREPARE_WIDGET_IMAGE_VIEWER' })
    },
    { immediate: true, flush: 'post' }
  )
}
watch(visibility, (state) => {
  if (state === 'visible' && widgetStore.isOpen && chatStore.currentConversation?.uuid) {
    debouncedUpdateLastSeen()
  }
})

// Conversation switch - reset scroll state and update last seen.
watch(
  () => chatStore.currentConversation?.uuid,
  (newUUID) => {
    if (currentConversationUUID.value === newUUID) return
    currentConversationUUID.value = newUUID || ''
    historyAnchor = null
    olderRequest.value = null
    olderLoadFailed.value = false
    unreadMessageUUIDs.value.clear()
    hasUserScrolled.value = false
    if (!newUUID) return
    nextTick(() => {
      const container = messagesContainer.value
      if (!container || newUUID !== chatStore.currentConversation?.uuid) return
      const id = chatStore.previewUnreadUUID
      chatStore.previewUnreadUUID = null
      const target = id && contentEl.value?.querySelector(`[data-message-uuid="${id}"]`)
      const offset = target
        ? target.getBoundingClientRect().top -
          container.getBoundingClientRect().top +
          container.scrollTop
        : 0
      if (target && offset >= 0 && container.scrollHeight - container.clientHeight - offset > 1) {
        hasUserScrolled.value = true
        scrollToOffset(offset)
      } else scrollToBottom()
    })
    if (widgetStore.isOpen && !chatStore.isLoadingConversation) {
      chatStore.updateCurrentConversationLastSeen()
    }
  },
  { immediate: true }
)

// New message arrival - update last seen for agent messages, increment unread if user scrolled up, force-stick for own messages.
watch(
  [() => chatStore.currentConversation?.uuid, () => chatStore.getCurrentConversationMessages],
  ([uuid, messages], [previousUUID, previousMessages]) => {
    if (uuid !== previousUUID) return
    const newMessage = messages.at(-1)
    if (!newMessage) return
    if (!previousMessages.length) {
      hasUserScrolled.value = false
      nextTick(scrollToBottom)
      return
    }
    if (!widgetStore.isOpen || previousMessages.some((message) => message.uuid === newMessage.uuid)) return
    const isOwnMessage =
      newMessage.author?.type === 'contact' || newMessage.author?.type === 'visitor'

    // A sent message replacing its optimistic bubble doesn't change the reader's position.
    if (isOwnMessage && messages.length <= previousMessages.length) return
    if (!isOwnMessage && !document.hidden) {
      chatStore.updateCurrentConversationLastSeen()
    }

    if (isOwnMessage) {
      unreadMessageUUIDs.value.clear()
      hasUserScrolled.value = false
    } else if (hasUserScrolled.value) {
      unreadMessageUUIDs.value.add(newMessage.uuid)
    }
  }
)

// Widget opening - direct_to_conversation case where messages load while widget is hidden.
watch(
  () => widgetStore.isOpen,
  (isOpen) => {
    if (isOpen && chatStore.currentConversation?.uuid) {
      chatStore.updateCurrentConversationLastSeen()
      if (!hasUserScrolled.value) scrollToBottom()
    }
  }
)
</script>
