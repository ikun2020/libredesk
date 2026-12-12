<template>
  <dialog
    ref="dialog"
    class="reply-copy m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-background p-0 text-foreground shadow-xl backdrop:bg-black/35"
    aria-labelledby="reply-copy-title"
    @click.self="dialog.close()"
    @close="resetSelection"
  >
    <div v-if="text" class="flex max-h-[90dvh] flex-col gap-3 overflow-y-auto p-4">
      <div class="flex items-center justify-between">
        <h2 id="reply-copy-title" class="font-semibold">{{ $t('widget.selectText') }}</h2>
        <button
          type="button"
          class="flex size-8 items-center justify-center rounded-full bg-muted"
          :aria-label="$t('globals.messages.close')"
          @click="dialog.close()"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </div>
      <textarea
        ref="field"
        readonly
        :aria-label="$t('widget.selectText')"
        :value="text"
        class="min-h-16 w-full resize-none rounded-lg border bg-muted p-3 text-base leading-6 outline-none focus-visible:ring-1 focus-visible:ring-ring"
        @select="updateSelection"
        @selectionchange="updateSelection"
        @pointerup="updateSelection"
      />
      <p v-if="failed" role="alert" class="text-sm text-destructive">{{ $t('copilot.copyFailed') }}</p>
      <p v-else class="text-xs text-muted-foreground">{{ $t('widget.adjustSelection') }}</p>
      <div class="flex gap-2 text-sm font-medium">
        <button type="button" class="min-h-10 flex-1 rounded-lg border px-2" @mousedown.prevent @click="copy(text)">
          {{ $t('widget.copyEntireReply') }}
        </button>
        <button
          type="button"
          class="min-h-10 flex-1 rounded-lg bg-primary px-2 text-primary-foreground disabled:opacity-50"
          :disabled="!selected"
          @mousedown.prevent
          @click="copy(selected)"
        >
          {{ $t('widget.copySelection') }}
        </button>
      </div>
    </div>
  </dialog>
  <div
    v-if="copied"
    role="status"
    class="pointer-events-none fixed inset-x-0 top-4 z-50 mx-auto flex w-fit items-center gap-2 rounded-full bg-foreground px-4 py-2 text-sm text-background shadow-md"
  >
    <Check class="size-4" aria-hidden="true" />
    {{ $t('globals.messages.copied') }}
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Check, X } from 'lucide-vue-next'
import { copyReplyText } from '@widget/utils/copyReplyText.js'
import { replySelection } from '@widget/utils/replySelection.js'

const props = defineProps({ container: HTMLElement })
const list = computed(() => props.container)
const dialog = ref(null)
const field = ref(null)
const text = ref('')
const selected = ref('')
const copied = ref(false)
const failed = ref(false)
let toastTimer
let press

function resetSelection() {
  if (dialog.value?.open) return
  text.value = ''
  selected.value = ''
}

function updateSelection() {
  const el = field.value
  selected.value = el.value.slice(el.selectionStart, el.selectionEnd)
}

async function showSelection(value, start, end, error = false) {
  if (!value) return
  copied.value = false
  text.value = value
  failed.value = error
  await nextTick()
  if (!dialog.value) return
  dialog.value.showModal()
  const el = field.value
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight + 2, window.innerHeight * 0.4) + 'px'
  el.focus({ preventScroll: true })
  el.setSelectionRange(start, end)
  updateSelection()
}

async function copy(value) {
  const success = await copyReplyText(value)
  if (!dialog.value) return
  if (!success) {
    if (dialog.value.open) failed.value = true
    else showSelection(value, 0, value.length, true)
    return
  }
  if (dialog.value.open) dialog.value.close()
  copied.value = true
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { copied.value = false }, 1600)
}

function copyMessage(body) {
  const selection = window.getSelection()
  const partial = selection && body.contains(selection.anchorNode) && body.contains(selection.focusNode) &&
    selection.toString()
  copy(partial || (body.innerText ?? body.textContent).trim())
}
defineExpose({ copyMessage })

function cancelPress() {
  if (press) clearTimeout(press.timer)
  press = null
}

// One gesture handler for the list. Leave ordinary taps, links and scrolling native.
useEventListener(list, 'pointerdown', event => {
  cancelPress()
  if (event.pointerType === 'mouse' || !event.isPrimary || event.button !== 0) return
  if (event.target.closest('a, button, [role="button"], img, input, textarea, video, audio')) return
  const body = event.target.closest('[data-reply-text]')
  if (!body) return
  const { clientX: x, clientY: y } = event
  const timer = setTimeout(() => {
    press = null
    if (!list.value?.contains(body)) return
    const { text, start, end } = replySelection(body, x, y)
    showSelection(text, start, end)
  }, 420)
  press = { x, y, timer }
})
useEventListener(list, 'pointermove', event => {
  if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress()
})
useEventListener(list, ['pointerup', 'pointercancel', 'scroll'], cancelPress)
// The finger that opened the dialog is still down over the message. Don't
// let its synthesized click activate a dialog button or dismiss the backdrop.
useEventListener(list, 'touchend', event => {
  if (dialog.value?.open && event.cancelable) event.preventDefault()
}, { passive: false })
useEventListener(list, 'contextmenu', event => {
  if (press || dialog.value?.open) event.preventDefault()
})
onBeforeUnmount(() => {
  cancelPress()
  clearTimeout(toastTimer)
})
</script>

<style scoped>
.reply-copy textarea::selection {
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
}
</style>
