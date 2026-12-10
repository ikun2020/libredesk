<template>
  <DropdownMenu :open="open" :modal="fitViewport ? false : undefined" @update:open="setOpen">
    <DropdownMenuTrigger as-child :disabled="disabled">
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="quick-reply-trigger shrink-0 max-md:min-h-11"
        @pointerenter="prepareLists"
        @focus="prepareLists"
      >
        <span class="truncate">{{ t('replyBox.quickSend') }}</span>
        <ChevronDown class="size-4" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      side="top"
      align="end"
      :avoid-collisions="fitViewport"
      :collision-padding="8"
      class="w-64 max-w-[--radix-dropdown-menu-content-available-width]"
    >
      <DropdownMenuLabel v-if="status" class="font-normal text-muted-foreground">
        {{ status }}
      </DropdownMenuLabel>
      <DropdownMenuItem
        v-for="reply in replies.items"
        :key="reply.id"
        :disabled="disabled || selecting"
        class="max-md:min-h-11"
        @select.prevent="selectReply(reply.id)"
      >
        <span class="truncate" :title="reply.name">{{ reply.name }}</span>
      </DropdownMenuItem>
      <template v-if="articles.items.length">
        <DropdownMenuSeparator v-if="replies.items.length" />
        <DropdownMenuLabel>{{ t('replyBox.quickSendArticles') }}</DropdownMenuLabel>
        <DropdownMenuItem
          v-for="article in articles.items"
          :key="article.id"
          :disabled="disabled || selecting"
          class="max-md:min-h-11"
          @select.prevent="selectArticle(article)"
        >
          <BookOpen class="size-4 shrink-0" aria-hidden="true" />
          <span class="truncate" :title="article.title">{{ article.title }}</span>
        </DropdownMenuItem>
      </template>
      <DropdownMenuItem v-if="replies.failed || articles.failed" @select.prevent="loadLists(true)">
        {{ t('globals.terms.tryAgain') }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useDocumentVisibility, useOnline } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { BookOpen, ChevronDown } from 'lucide-vue-next'
import api from '@main/api'
import { Button } from '@shared-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@shared-ui/components/ui/dropdown-menu'
import { useEmitter } from '@main/composables/useEmitter'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents'
import { handleHTTPError } from '@shared-ui/utils/http'

const props = defineProps({ disabled: Boolean, fitViewport: Boolean, liveChatUuid: String })
const emit = defineEmits(['insert'])
const { t } = useI18n()
const emitter = useEmitter()
const open = ref(false)
// Kept only in the current conversation's editor. Closing the menu can finish
// warming it, while switching conversations or signing out discards its data.
const newList = () => ({ items: [], freshUntil: 0, loading: false, failed: false })
const replies = reactive(newList())
const articles = ref(newList())
const requests = new AbortController()
const requestOptions = { signal: requests.signal, timeout: 6000 }
const selecting = ref(false)
let requestVersion = 0

const status = computed(() => {
  if (replies.failed || articles.value.failed) return t('replyBox.quickSendLoadFailed')
  if (replies.items.length || articles.value.items.length) return ''
  if (replies.loading || articles.value.loading) return t('globals.terms.loading')
  return t('replyBox.noQuickReplies')
})

const loadList = async (list, fetchItems, retry) => {
  if (list.loading || list.freshUntil > Date.now() || (list.failed && !retry)) return
  list.loading = true
  list.failed = false
  try {
    const response = await fetchItems()
    list.items = response.data?.data || []
    list.freshUntil = Date.now() + 60_000
  } catch (error) {
    if (requests.signal.aborted) return
    if ([401, 403, 404].includes(error.response?.status)) list.items = []
    list.failed = true
  } finally {
    list.loading = false
  }
}

const loadLists = (retry) => {
  if (props.disabled) return
  const replyParams = { view: 'replying', message_only: true, names_only: true }
  loadList(replies, () => api.searchMacros(replyParams, requestOptions), retry)
  if (props.liveChatUuid) {
    loadList(articles.value, () => api.getQuickSendArticles(props.liveChatUuid, requestOptions), retry)
  }
}
const visibility = useDocumentVisibility()
const isOnline = useOnline()
const canPrefetch = computed(() => !props.disabled && isOnline.value && visibility.value === 'visible')
const prepareLists = () => {
  if (canPrefetch.value) loadLists(false)
}

// The reply editor mounts after the conversation is shown. A short dwell avoids
// fetching for conversations that the agent merely switches through.
watch([canPrefetch, () => props.liveChatUuid], ([ready], _, onCleanup) => {
  if (!ready) return
  const timer = setTimeout(prepareLists, 500)
  onCleanup(() => clearTimeout(timer))
}, { immediate: true })

const setOpen = (value) => {
  requestVersion++
  open.value = value
  selecting.value = false
  if (value) loadLists(true)
}

watch(() => props.liveChatUuid, () => {
  articles.value = newList()
  if (open.value) loadLists(true)
})

const selectArticle = (article) => {
  if (props.disabled || selecting.value) return
  if (!/^https?:\/\//i.test(article.href)) return

  const link = document.createElement('a')
  link.href = article.href
  link.textContent = article.title
  emit('insert', `<p>${link.outerHTML}</p>`)
  setOpen(false)
}

const selectReply = async (id) => {
  if (props.disabled || selecting.value) return
  const version = requestVersion
  selecting.value = true
  try {
    const response = await api.getMacro(id)
    if (version !== requestVersion || props.disabled) return
    const reply = response.data.data
    if (!reply?.message_content || !reply.visible_when.includes('replying')) {
      replies.freshUntil = 0
      setOpen(true)
      return
    }
    emit('insert', reply.message_content)
    setOpen(false)
  } catch (error) {
    if (version !== requestVersion) return
    emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
      variant: 'destructive',
      description: handleHTTPError(error).message
    })
  } finally {
    if (version === requestVersion) selecting.value = false
  }
}

onBeforeUnmount(() => {
  requestVersion++
  requests.abort()
})
</script>
