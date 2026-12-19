<template>
  <div
    class="reply-box-content flex min-h-0 flex-col h-full"
    :class="{ 'reply-box-content-inline max-h-[600px]': !isFullscreen, 'duo-pwa-reply-box': isDuoPwa }"
  >
    <!-- Message type and composer controls -->
    <div
      class="reply-box-header flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5"
      :class="{ 'mb-4': !isFullscreen, 'border-b border-border pb-4': isFullscreen }"
    >
      <Tabs v-model="messageType" class="reply-box-modes rounded-lg">
        <TabsList class="reply-box-mode-list">
          <TabsTrigger
            v-if="canSendReply"
            value="reply"
            class="reply-box-mode-tab max-md:py-2.5"
          >
            <span class="truncate">{{ $t('globals.terms.reply') }}</span>
          </TabsTrigger>
          <TabsTrigger
            v-if="canSendPrivateNote"
            value="private_note"
            class="reply-box-mode-tab max-md:py-2.5"
          >
            <span class="truncate">{{ $t('globals.terms.privateNote') }}</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div class="ml-auto flex shrink-0 items-center gap-1">
        <QuickReplyMenu
          v-if="canSendReply && messageType === 'reply'"
          :key="conversationStore.current?.uuid"
          :live-chat-uuid="liveChatUuid"
          :disabled="isDraftLoading || isSending || isGenerating"
          :fit-viewport="isDuoPwa && !isFullscreen"
          @insert="insertEditorContent"
        />
        <Button
          v-if="!isFullscreen"
          type="button"
          class="reply-box-size-button text-muted-foreground"
          variant="ghost"
          :aria-label="t('globals.terms.collapse')"
          @click="emit('minimize')"
        >
          <Minus class="translate-y-1" />
        </Button>
        <Button
          type="button"
          data-testid="reply-fullscreen-toggle"
          :aria-label="t(isFullscreen ? 'globals.terms.collapse' : 'globals.terms.expand')"
          class="reply-box-size-button text-muted-foreground max-md:h-11 max-md:w-11 max-md:p-0"
          variant="ghost"
          @click="toggleFullscreen"
        >
          <component :is="isFullscreen ? Minimize2 : Maximize2" />
        </Button>
      </div>
    </div>

    <div class="reply-box-body flex min-h-0 flex-1 flex-col overflow-y-auto" :inert="isSending || undefined">
    <!-- To, CC, and BCC fields -->
    <div v-if="conversationStore.current.inbox_channel === 'email'">
      <div
        :class="['grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-3', isFullscreen ? 'border-b border-border p-4' : 'mb-3']"
        v-if="messageType === 'reply'"
      >
        <div v-if="conversationStore.currentFromOptions.length > 1" :class="RECIPIENT_ROW_CLASS">
          <label :for="`${recipientId}-from`" :class="RECIPIENT_LABEL_CLASS">{{ $t('globals.terms.from') }}</label>
          <div class="flex min-w-0 items-center gap-2">
            <Select v-model="sendFrom">
              <SelectTrigger :id="`${recipientId}-from`" :class="RECIPIENT_INPUT_CLASS"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="address in conversationStore.currentFromOptions" :key="address" :value="address">
                  {{ address }}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div :class="RECIPIENT_ROW_CLASS">
          <label :for="`${recipientId}-to`" :class="RECIPIENT_LABEL_CLASS">{{ $t('globals.terms.to') }}</label>
          <div class="flex min-w-0 items-center gap-2">
            <Input
              :id="`${recipientId}-to`"
              type="text"
              :placeholder="t('replyBox.emailAddresess')"
              v-model="to"
              :class="RECIPIENT_INPUT_CLASS"
              @blur="validateEmails"
            />
            <Button
              v-if="!showCc"
              type="button"
              size="sm"
              variant="ghost"
              :class="RECIPIENT_TOGGLE_CLASS"
              @click="showRecipientField('cc')"
            >
              {{ $t('replyBox.cc') }}
            </Button>
            <Button
              v-if="!showBcc"
              type="button"
              size="sm"
              variant="ghost"
              :class="RECIPIENT_TOGGLE_CLASS"
              @click="showRecipientField('bcc')"
            >
              {{ $t('replyBox.bcc') }}
            </Button>
          </div>
        </div>
        <div v-if="showCc" :class="RECIPIENT_ROW_CLASS">
          <label :for="`${recipientId}-cc`" :class="RECIPIENT_LABEL_CLASS">{{ $t('replyBox.cc') }}</label>
          <div class="flex min-w-0 items-center gap-2">
            <Input
              ref="ccInputRef"
              :id="`${recipientId}-cc`"
              type="text"
              :placeholder="t('replyBox.emailAddresess')"
              v-model="cc"
              :class="RECIPIENT_INPUT_CLASS"
              @blur="validateEmails"
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              :class="RECIPIENT_TOGGLE_CLASS"
              :aria-label="t('replyBox.removeCC')"
              @click="hideRecipientField('cc')"
            >
              <X class="w-4 h-4" />
            </Button>
          </div>
        </div>
        <div v-if="showBcc" :class="RECIPIENT_ROW_CLASS">
          <label :for="`${recipientId}-bcc`" :class="RECIPIENT_LABEL_CLASS">{{ $t('replyBox.bcc') }}</label>
          <div class="flex min-w-0 items-center gap-2">
            <Input
              ref="bccInputRef"
              :id="`${recipientId}-bcc`"
              type="text"
              :placeholder="t('replyBox.emailAddresess')"
              v-model="bcc"
              :class="RECIPIENT_INPUT_CLASS"
              @blur="validateEmails"
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              :class="RECIPIENT_TOGGLE_CLASS"
              :aria-label="t('replyBox.removeBCC')"
              @click="hideRecipientField('bcc')"
            >
              <X class="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>

      <!-- email errors -->
      <div
        v-if="emailErrors.length > 0"
        class="mb-3 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-destructive"
      >
        <p v-for="error in emailErrors" :key="error" class="text-sm">{{ error }}</p>
      </div>
    </div>

    <!-- Main tiptap editor -->
    <div class="reply-box-editor min-h-[70px] flex-grow flex flex-col overflow-hidden">
      <Editor
        ref="editorRef"
        v-model:htmlContent="htmlContent"
        v-model:textContent="textContent"
        :message-type="messageType"
        :placeholder="
          isCramped
            ? t('globals.terms.typeMessage')
            : t(isTouchPrimary ? 'editor.hint.full' : 'editor.hint.enterToSend')
        "
        :insertContent="insertContent"
        :autoFocus="false"
        :disabled="isDraftLoading || isSending"
        :sendOnEnter="!isTouchPrimary"
        :keepCaretVisibleOnResize="isTouchPrimary && !isFullscreen"
        :enableMentions="messageType === 'private_note'"
        :enableConversationReferences="messageType === 'private_note'"
        :enableInlineImages="conversationStore.current.inbox_channel === 'email'"
        :getSuggestions="getSuggestions"
        :getConversationSuggestions="getConversationSuggestions"
        @aiGenerationChange="emit('aiGenerationChange', $event)"
        @send="handleSend"
        @mentionsChanged="handleMentionsChanged"
        @filesDropped="handleFilesDropped"
        @toggleMessageType="toggleMessageType"
      />
    </div>

    <!-- Macro preview -->
    <MacroActionsPreview
      v-if="conversationStore.getMacro(MACRO_CONTEXT.REPLY)?.actions?.length > 0"
      :actions="conversationStore.getMacro(MACRO_CONTEXT.REPLY).actions"
      :onRemove="(action) => conversationStore.removeMacroAction(action, MACRO_CONTEXT.REPLY)"
      class="mt-2"
    />

    <!-- Attachments preview -->
    <ReplyBoxAttachmentPreview
      :attachments="uploadedFiles"
      :uploadingFiles="uploadingFiles"
      :onDelete="handleOnFileDelete"
      v-if="uploadedFiles.length > 0 || uploadingFiles.length > 0"
      class="mt-2"
    />
    </div>

    <!-- Editor menu bar with send button -->
    <ReplyBoxMenuBar
      class="reply-box-footer mt-2 shrink-0"
      :inert="isSending || undefined"
      :isFullscreen="isFullscreen"
      :isWhatsApp="isWhatsAppReply"
      :showWhatsAppTemplate="isWhatsAppReply"
      :handleFileUpload="handleFileUpload"
      :isSending="isSending"
      :enableSend="enableSend"
      :handleSend="handleSend"
      :handleSendAndSetStatus="handleSendAndSetStatus"
      :isGenerating="isGenerating"
      :show-macro-picker="!isDuoPwa"
      :showGenerateReply="messageType !== 'private_note'"
      @emojiSelect="insertEditorContent"
      @generateReply="$emit('generateReply')"
    >
      <template #before-send>
        <Button
          type="button"
          variant="outline"
          class="reply-box-clear h-8 px-3 max-md:h-11"
          :aria-label="t('replyBox.clearMessage')"
          :disabled="!canClearMessage"
          @click="clearMessage"
        >
          <Eraser class="reply-box-clear-icon hidden size-4" aria-hidden="true" />
          <span class="reply-box-clear-label">{{ t('replyBox.clearMessage') }}</span>
        </Button>
      </template>
    </ReplyBoxMenuBar>
  </div>
</template>

<script>
export { linkifyAgentReply } from './linkifyAgentReply'
</script>

<script setup>
const RECIPIENT_ROW_CLASS = 'col-span-2 grid grid-cols-subgrid items-center gap-x-2'
const RECIPIENT_LABEL_CLASS = 'whitespace-nowrap text-right text-sm text-muted-foreground'
const RECIPIENT_INPUT_CLASS =
  'min-w-0 flex-1 border-input bg-card px-2 py-2 text-sm shadow-none focus-visible:ring-1 focus-visible:ring-ring'
const RECIPIENT_TOGGLE_CLASS = 'shrink-0 px-2 text-muted-foreground'

import { ref, computed, nextTick, onMounted, watch, useId } from 'vue'
import { useDebounceFn, useMediaQuery } from '@vueuse/core'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents.js'
import { MACRO_CONTEXT } from '@main/constants/conversation'
import { Eraser, Maximize2, Minimize2, Minus, X } from 'lucide-vue-next'
import Editor from '@main/components/editor/ConversationEditor.vue'
import { hasInlineImage, hasPendingInlineUpload } from '@main/composables/useInlineImageUpload'
import { useConversationStore } from '@main/stores/conversation'
import { WHATSAPP_CHANNEL } from '@main/features/conversation/whatsappTemplate'
import { useIsComposerCramped } from '@main/composables/useIsComposerCramped'
import { hasIPhoneDuoScreen } from '@main/composables/useIPhoneDuoInbox'
import { Input } from '@shared-ui/components/ui/input'
import { Button } from '@shared-ui/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@shared-ui/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@shared-ui/components/ui/select'
import { useEmitter } from '@main/composables/useEmitter'
import ReplyBoxAttachmentPreview from '@/features/conversation/message/attachment/ReplyBoxAttachmentPreview.vue'
import MacroActionsPreview from '@/features/conversation/MacroActionsPreview.vue'
import QuickReplyMenu from '@/features/conversation/QuickReplyMenu.vue'
import ReplyBoxMenuBar from '@/features/conversation/ReplyBoxMenuBar.vue'
import { useI18n } from 'vue-i18n'
import { validateEmail } from '@shared-ui/utils/string'
import { useMacroStore } from '@main/stores/macro'
import api from '@main/api'
import {
  createLatestConversationSuggestionFetcher,
  getConversationSuggestions as fetchConversationSuggestions
} from '@main/components/editor/conversationReference'

const MENTION_LIMIT = 10
const MENTION_DEBOUNCE_MS = 250

const messageType = defineModel('messageType', { default: 'reply' })
const to = defineModel('to', { default: '' })
const cc = defineModel('cc', { default: '' })
const bcc = defineModel('bcc', { default: '' })
const sendFrom = defineModel('sendFrom', { default: '' })
const showCc = defineModel('showCc', { default: false })
const showBcc = defineModel('showBcc', { default: false })
const emailErrors = defineModel('emailErrors', { default: () => [] })
const htmlContent = defineModel('htmlContent', { default: '' })
const textContent = defineModel('textContent', { default: '' })
const mentions = defineModel('mentions', { default: () => [] })
const macroStore = useMacroStore()

// Get suggestions for the mention dropdown
const fetchSuggestions = async (query) => {
  // Mentions run their own query so typing here never disturbs the shared agent and team pickers.
  const [agentsResponse, teamsResponse] = await Promise.all([
    api.getUsersCompact({ q: query, page_size: MENTION_LIMIT, type: 'agent', enabled: true }),
    api.getTeamsCompact({ q: query, page_size: MENTION_LIMIT })
  ])

  const users = (agentsResponse?.data?.data || [])
    .map((u) => ({
      id: u.id,
      type: 'agent',
      label: `${u.first_name} ${u.last_name}`.trim(),
      avatar_url: u.avatar_url
    }))

  const teams = (teamsResponse?.data?.data || []).map((t) => ({
    id: t.id,
    type: 'team',
    label: t.name,
    emoji: t.emoji
  }))

  return [...users, ...teams].slice(0, MENTION_LIMIT)
}

const debouncedFetchSuggestions = useDebounceFn(fetchSuggestions, MENTION_DEBOUNCE_MS)

const getSuggestions = async (query) => {
  if (messageType.value !== 'private_note') return []
  return (await debouncedFetchSuggestions(query)) || []
}

const debouncedFetchConversationSuggestions = useDebounceFn(fetchConversationSuggestions, MENTION_DEBOUNCE_MS)
const fetchLatestConversationSuggestions = createLatestConversationSuggestionFetcher(
  debouncedFetchConversationSuggestions
)

const getConversationSuggestions = async (query) => {
  if (messageType.value !== 'private_note') return []
  const messageTypeAtRequest = messageType.value
  const suggestions = (await fetchLatestConversationSuggestions(query)) || []
  return messageType.value === messageTypeAtRequest ? suggestions : []
}

// Handle mentions changed from editor
const handleMentionsChanged = (newMentions) => {
  mentions.value = newMentions
}

const toggleMessageType = () => {
  if (props.isGenerating || !props.canSendReply || !props.canSendPrivateNote) return
  messageType.value = messageType.value === 'private_note' ? 'reply' : 'private_note'
}

const props = defineProps({
  isFullscreen: {
    type: Boolean,
    default: false
  },
  isSending: {
    type: Boolean,
    required: true
  },
  uploadingFiles: {
    type: Array,
    required: true
  },
  uploadedFiles: {
    type: Array,
    required: false,
    default: () => []
  },
  isDraftLoading: {
    type: Boolean,
    required: false,
    default: false
  },
  isGenerating: {
    type: Boolean,
    default: false
  },
  canSendReply: {
    type: Boolean,
    required: true
  },
  canSendPrivateNote: {
    type: Boolean,
    required: true
  }
})

const emit = defineEmits([
  'toggleFullscreen',
  'minimize',
  'send',
  'sendAndSetStatus',
  'fileUpload',
  'inlineImageUpload',
  'fileDelete',
  'filesDropped',
  'aiGenerationChange',
  'generateReply'
])

const conversationStore = useConversationStore()
const liveChatUuid = computed(() =>
  conversationStore.current?.inbox_channel === 'livechat' ? conversationStore.current.uuid : undefined
)
const isWhatsAppReply = computed(
  () =>
    conversationStore.current?.inbox_channel === WHATSAPP_CHANNEL &&
    messageType.value !== 'private_note'
)
const isCramped = useIsComposerCramped()
const isTouchPrimary = useMediaQuery('(pointer: coarse)')
const isStandalone = useMediaQuery('(display-mode: standalone)')
const isDuoPwa = computed(() =>
  isTouchPrimary.value && window.devicePixelRatio === 3 && hasIPhoneDuoScreen() &&
  (isStandalone.value || navigator.standalone === true)
)
const emitter = useEmitter()
const { t } = useI18n()
const recipientId = useId()
const insertContent = ref(null)
const editorRef = ref(null)
const ccInputRef = ref(null)
const bccInputRef = ref(null)

// An existing draft can finish loading before the editor is mounted.
onMounted(() => {
  textContent.value = editorRef.value.getText()
  if (messageType.value === 'private_note') mentions.value = editorRef.value.extractMentions()
})

const showRecipientField = async (field) => {
  if (field === 'cc') showCc.value = true
  else showBcc.value = true
  await nextTick()
  const input = field === 'cc' ? ccInputRef.value : bccInputRef.value
  input?.$el?.focus()
}

// A hidden field must stay empty, its address would still be sent otherwise.
const hideRecipientField = async (field) => {
  if (field === 'cc') {
    showCc.value = false
    cc.value = ''
  } else {
    showBcc.value = false
    bcc.value = ''
  }
  await nextTick()
  validateEmails()
}

const toggleFullscreen = () => {
  emit('toggleFullscreen')
}

const canClearMessage = computed(() => {
  const html = htmlContent.value.trim()
  return !props.isDraftLoading && !props.isSending && !props.isGenerating &&
    (textContent.value.length > 0 || (html !== '' && html !== '<p></p>'))
})

const clearMessage = () => {
  if (!canClearMessage.value) return
  htmlContent.value = ''
  textContent.value = ''
  mentions.value = []
  if (!isTouchPrimary.value) nextTick(() => editorRef.value?.focus())
}

const enableSend = computed(() => {
  const html = htmlContent.value
  return (
    !hasPendingInlineUpload(html) &&
    (textContent.value.trim().length > 0 ||
      hasInlineImage(html) ||
      conversationStore.getMacro('reply')?.actions?.length > 0 ||
      props.uploadedFiles.length > 0) &&
    emailErrors.value.length === 0 &&
    !props.uploadingFiles.length &&
    !props.isDraftLoading
  )
})

/**
 * Validates email addresses in To, CC, and BCC fields.
 * Populates `emailErrors` with invalid emails grouped by field.
 */
const validateEmails = async () => {
  emailErrors.value = []
  await nextTick()

  const fields = ['to', 'cc', 'bcc']
  const values = { to: to.value, cc: cc.value, bcc: bcc.value }

  fields.forEach((field) => {
    const invalid = values[field]
      .split(',')
      .map((e) => e.trim())
      .filter((e) => e && !validateEmail(e))

    if (invalid.length)
      emailErrors.value.push(`${t('replyBox.invalidEmailsIn')} '${field}': ${invalid.join(', ')}`)
  })
}

const validateBeforeSend = async () => {
  await validateEmails()
  if (emailErrors.value.length > 0) {
    emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
      variant: 'destructive',
      description: t('globals.messages.correctEmailErrors')
    })
    return false
  }
  return true
}

/**
 * Send the reply or private note
 */
const handleSend = async () => {
  if (!(await validateBeforeSend())) return
  if (!enableSend.value || props.isSending) return
  emit('send')
}

/**
 * Send the reply or private note and set conversation status
 */
const handleSendAndSetStatus = async (status) => {
  if (!(await validateBeforeSend())) return
  if (!enableSend.value || props.isSending) return
  emit('sendAndSetStatus', status)
}

const handleFileUpload = (event) => {
  emit('fileUpload', event)
}

const handleFilesDropped = (files) => {
  emit('filesDropped', files)
}

const handleOnFileDelete = (uuid) => {
  emit('fileDelete', uuid)
}

const insertEditorContent = (content) => {
  insertContent.value = undefined
  // Allow the same emoji or reply to be inserted again.
  nextTick(() => (insertContent.value = content))
}

// Watch and update macro view based on message type this filters our macros.
watch(
  messageType,
  (newType) => {
    if (newType === 'reply') {
      macroStore.setCurrentView('replying')
    } else if (newType === 'private_note') {
      macroStore.setCurrentView('adding_private_note')
    }
  },
  { immediate: true }
)

watch(
  [messageType, () => props.isDraftLoading, () => conversationStore.current?.uuid],
  async () => {
    await nextTick()
    // Let touch users focus the editor directly, without scrolling or reopening the keyboard
    // when a draft finishes loading or the reply mode changes.
    if (
      isTouchPrimary.value ||
      props.isSending ||
      props.isDraftLoading ||
      document.activeElement?.matches('input, textarea')
    ) return
    editorRef.value?.focus()
  },
  { immediate: true, flush: 'post' }
)

// Expose focus method for parent components
const focus = () => {
  editorRef.value?.focus()
}
const hasEditorFocus = () => editorRef.value?.$el?.contains(document.activeElement) &&
  document.activeElement.matches('[contenteditable="true"]')
defineExpose({ focus, hasEditorFocus })
</script>

<style scoped>
.duo-pwa-reply-box {
  container: duo-reply / inline-size;
}

@container duo-reply (max-width: 25rem) {
  .reply-box-header {
    flex-wrap: nowrap;
    gap: 0.25rem;
  }

  .reply-box-modes,
  .reply-box-mode-tab {
    min-width: 0;
  }

  .reply-box-mode-list {
    max-width: 100%;
    height: 2.75rem;
    padding-block: 0;
  }

  .reply-box-mode-tab {
    min-height: 2.75rem;
    padding-inline: 0.5rem;
  }

  .reply-box-size-button {
    width: 2.75rem;
    height: 2.75rem;
    padding: 0;
  }

  .reply-box-header :deep(.quick-reply-trigger) {
    min-height: 2.75rem;
    max-width: min(8rem, 33cqi);
    gap: 0.25rem;
    padding-inline: 0.5rem;
  }

  .reply-box-clear {
    padding-inline: 0.5rem;
  }

  :deep(.reply-box-tools),
  :deep(.reply-box-send-actions) {
    gap: 0.25rem;
  }

  :deep(.reply-box-send) {
    padding-inline: 0.625rem;
  }
}

@media (pointer: coarse) {
  .reply-box-content-inline {
    /* Reserve space for the conversation header, recent messages and both toolbars.
       Cap only the scrollable body so the toolbars cannot squeeze it to zero. */
    --reply-room: calc(var(--visual-viewport-height, 100dvh) - 18rem);
    --reply-body-limit: clamp(3rem, var(--reply-room), 13rem);
    --reply-gap: clamp(0.125rem, var(--reply-room), 0.5rem);
  }

  .reply-box-content-inline .reply-box-header {
    margin-bottom: var(--reply-gap);
  }

  .reply-box-content-inline .reply-box-footer {
    margin-top: var(--reply-gap);
    min-height: clamp(2.75rem, var(--reply-room), 3.5rem);
  }

  .reply-box-content-inline .reply-box-body {
    min-height: 3rem;
    max-height: var(--reply-body-limit);
  }

  .reply-box-content-inline .reply-box-editor {
    flex-shrink: 0;
    min-height: 3rem;
    max-height: min(var(--reply-body-limit), calc(var(--visual-viewport-height, 100dvh) * 0.25), 8rem);
  }

  .reply-box-content-inline :deep(.tiptap.ProseMirror) {
    min-height: 3rem;
  }
}

@media (pointer: coarse) and (max-width: 28rem) {
  .reply-box-content-inline .reply-box-clear {
    width: 2.75rem;
    padding: 0;
  }

  .reply-box-content-inline .reply-box-clear-icon {
    display: block;
  }

  .reply-box-content-inline .reply-box-clear-label {
    display: none;
  }
}
</style>
