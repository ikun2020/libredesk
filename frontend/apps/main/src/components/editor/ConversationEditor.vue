<template>
  <div
    class="editor-wrapper flex flex-col h-full min-h-0 overflow-y-auto"
    :class="{ 'pointer-events-none': disabled }"
  >
    <BubbleMenu
      v-if="editor"
      :editor="editor"
      :tippy-options="{ duration: 100, maxWidth: 'none' }"
      :should-show="shouldShowBubble"
      class="bg-background p-1 box will-change-transform"
    >
      <EditorToolbar
        :editor="editor"
        :show-ai="showAI"
        @open-link="linkDialog?.open()"
        @ai-generation-change="emit('aiGenerationChange', $event)"
      />
    </BubbleMenu>
    <EditorContent :editor="editor" class="native-html flex min-h-0 flex-1 flex-col" />

    <EditorLinkDialog ref="linkDialog" :editor="editor" :allow-button="false" />
  </div>
</template>

<script setup>
import { ref, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { EditorContent, BubbleMenu } from '@tiptap/vue-3'
import { useTypingIndicator } from '@shared-ui/composables'
import { useConversationStore } from '@main/stores/conversation'
import EditorToolbar from './EditorToolbar.vue'
import EditorLinkDialog from './EditorLinkDialog.vue'
import { buildConversationExtensions } from './editorExtensions'
import { useTextEditor } from './useTextEditor'

const textContent = defineModel('textContent', { default: '' })
const htmlContent = defineModel('htmlContent', { default: '' })

const props = defineProps({
  placeholder: String,
  insertContent: String,
  messageType: String,
  autoFocus: { type: Boolean, default: true },
  broadcastTyping: { type: Boolean, default: true },
  showAI: { type: Boolean, default: true },
  disabled: { type: Boolean, default: false },
  sendOnEnter: { type: Boolean, default: false },
  keepCaretVisibleOnResize: Boolean,
  enableMentions: { type: Boolean, default: false },
  getSuggestions: { type: Function, default: null },
  enableConversationReferences: { type: Boolean, default: false },
  getConversationSuggestions: { type: Function, default: null },
  enableInlineImages: { type: Boolean, default: false },
  linkedModel: { type: String, default: 'messages' }
})

const emit = defineEmits([
  'send',
  'aiGenerationChange',
  'mentionsChanged',
  'filesDropped',
  'toggleMessageType'
])

const linkDialog = ref(null)

// Suppress the formatting bubble when an image node is selected so it
// doesn't fight with the image's own size/remove toolbar.
const shouldShowBubble = ({ editor: e, state }) => {
  const { selection } = state
  if (selection.node?.type?.name === 'image') return false
  if (!e.view.hasFocus()) return false
  // Keep the menu open while editing a table so its row/column controls stay reachable with a collapsed cursor.
  if (e.isActive('table')) return true
  if (selection.empty) return false
  return true
}

const conversationStore = useConversationStore()
const { startTyping, stopTyping } = useTypingIndicator(conversationStore.sendTyping, {
  get isPrivateMessage() {
    return props.messageType === 'private_note'
  }
})

const { editor, extractMentions, focus } = useTextEditor({
  extensions: buildConversationExtensions({ getPlaceholder: () => props.placeholder }),
  htmlContent,
  textContent,
  autoFocus: props.autoFocus,
  editable: !props.disabled,
  insertContent: () => props.insertContent,
  isInlineEnabled: () => props.enableInlineImages,
  linkedModel: props.linkedModel,
  getSuggestions: props.getSuggestions,
  enableMentions: () => props.enableMentions,
  getConversationSuggestions: props.getConversationSuggestions,
  conversationReferencesEnabled: () => props.enableConversationReferences,
  sendOnEnter: () => props.sendOnEnter,
  onSend: () => {
    emit('send')
    stopTyping()
  },
  onToggleMessageType: () => emit('toggleMessageType'),
  onUpdate: () => {
    if (props.broadcastTyping) startTyping()
    if (props.enableMentions) emit('mentionsChanged', extractMentions())
  },
  onBlur: stopTyping,
  onOtherFiles: (files) => emit('filesDropped', files)
})

// A keyboard or fold can resize the editor without a selection change. Scroll
// only the editor, leaving the conversation and the page at their current offsets.
useResizeObserver(
  () => props.keepCaretVisibleOnResize ? editor.value?.view.dom : null,
  () => {
    const instance = editor.value
    if (!instance || instance.isDestroyed) return
    const { view } = instance
    const { selection } = view.state
    if (!view.hasFocus() || !selection.empty || view.dom.scrollHeight <= view.dom.clientHeight) return

    const caret = view.coordsAtPos(selection.head)
    const bounds = view.dom.getBoundingClientRect()
    if (caret.bottom > bounds.bottom) view.dom.scrollTop += Math.ceil(caret.bottom - bounds.bottom)
    else if (caret.top < bounds.top) view.dom.scrollTop -= Math.ceil(bounds.top - caret.top)
  }
)

// Pointer-events alone still lets an already-focused editor take keystrokes.
watch(
  () => props.disabled,
  (disabled) => editor.value?.setEditable(!disabled, false)
)

const getText = () => editor.value?.getText() ?? ''
defineExpose({ focus, extractMentions, getText })
</script>

<style lang="scss" src="./editorStyles.scss"></style>
