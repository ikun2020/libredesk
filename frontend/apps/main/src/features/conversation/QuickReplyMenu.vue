<template>
  <DropdownMenu :open="open" :modal="fitViewport ? false : undefined" @update:open="setOpen">
    <DropdownMenuTrigger as-child :disabled="disabled">
      <Button type="button" variant="outline" size="sm" class="quick-reply-trigger shrink-0 max-md:min-h-11">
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
        v-for="reply in replies"
        :key="reply.id"
        :disabled="disabled || selecting"
        class="max-md:min-h-11"
        @select.prevent="selectReply(reply.id)"
      >
        <span class="truncate" :title="reply.name">{{ reply.name }}</span>
      </DropdownMenuItem>
      <template v-if="articles.length">
        <DropdownMenuSeparator v-if="replies.length" />
        <DropdownMenuLabel>{{ t('replyBox.quickSendArticles') }}</DropdownMenuLabel>
        <DropdownMenuItem
          v-for="article in articles"
          :key="article.id"
          :disabled="disabled || selecting"
          class="max-md:min-h-11"
          @select.prevent="selectArticle(article)"
        >
          <BookOpen class="size-4 shrink-0" aria-hidden="true" />
          <span class="truncate" :title="article.title">{{ article.title }}</span>
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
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
const replies = ref([])
const articles = ref([])
const pendingLists = ref(0)
const loadError = ref('')
const selecting = ref(false)
let requestVersion = 0

const status = computed(() => {
  if (loadError.value) return loadError.value
  if (pendingLists.value) return t('globals.terms.loading')
  return replies.value.length || articles.value.length ? '' : t('replyBox.noQuickReplies')
})

const loadItems = async (request, items, version) => {
  try {
    const response = await request
    if (version === requestVersion) items.value = response.data?.data || []
  } catch (error) {
    if (version === requestVersion) loadError.value = handleHTTPError(error).message
  } finally {
    if (version === requestVersion) pendingLists.value--
  }
}

const setOpen = (value) => {
  const version = ++requestVersion
  open.value = value
  selecting.value = false
  if (!value) return

  replies.value = []
  articles.value = []
  loadError.value = ''
  pendingLists.value = props.liveChatUuid ? 2 : 1
  loadItems(api.searchMacros({ view: 'replying', message_only: true }), replies, version)
  if (props.liveChatUuid) loadItems(api.getQuickSendArticles(props.liveChatUuid), articles, version)
}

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

onBeforeUnmount(() => requestVersion++)
</script>
