<template>
  <div class="flex flex-wrap gap-2" v-if="attachments && attachments.length > 0">
    <div
      v-for="attachment in attachments"
      :key="attachment.uuid"
      class="flex items-center cursor-pointer"
    >
      <button
        v-if="isImage(attachment)"
        type="button"
        class="rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="attachment.name || $t('globals.terms.image', 1)"
        :disabled="!attachment.url"
        @click="openImage(attachment)"
      >
        <img
          v-if="getThumbnailUrl(attachment)"
          :src="getThumbnailUrl(attachment)"
          alt=""
          class="max-h-32 max-w-48 rounded-md object-cover"
          @error="failedThumbnails.add($event.target.getAttribute('src'))"
        />
        <span v-else class="flex max-w-48 items-center gap-2 rounded-md border border-current/20 px-3 py-2">
          <ImageIcon class="size-4 shrink-0" aria-hidden="true" />
          <span class="truncate">{{ attachment.name || $t('globals.terms.image', 1) }}</span>
        </span>
      </button>

      <div
        v-else
        class="flex items-center gap-2 p-2 bg-muted rounded-md border border-border hover:bg-muted/80 transition-colors"
        @click="downloadFile(attachment)"
      >
        <div class="flex-shrink-0">
          <File class="text-muted-foreground" size="20"/>
        </div>
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium text-foreground">{{ truncateFileName(attachment.name) }}</p>
          <p class="text-xs text-muted-foreground">{{ formatBytes(attachment.size) }}</p>
        </div>
      </div>
    </div>
    <ImageLightbox
      v-if="lightboxIndex !== null && images.length"
      v-model="lightboxOpen"
      :images="images"
      :start-index="lightboxIndex"
      @open="setPageImageViewer(true)"
    />
  </div>
</template>

<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { File, Image as ImageIcon } from 'lucide-vue-next'
import { formatBytes, getThumbFilepath } from '@shared-ui/utils/file'
import { postToParent } from '@widget/api/index.js'

const ImageLightbox = defineAsyncComponent(() => import('@shared-ui/components/ImageLightbox.vue'))

const props = defineProps({
  attachments: {
    type: Array,
    default: () => []
  }
})

const failedThumbnails = ref(new Set())
const lightboxIndex = ref(null)
const lightboxOpen = ref(false)

const isImage = (attachment) => {
  return attachment.content_type && attachment.content_type.startsWith('image/')
}

const getThumbnailUrl = (attachment) => {
  const thumbnail = attachment.thumbnail_url || getThumbFilepath(attachment.url)
  if (!thumbnail || failedThumbnails.value.has(thumbnail)) return ''
  if (thumbnail === attachment.url && !thumbnail.startsWith('blob:')) return ''
  return thumbnail
}

const images = computed(() => (props.attachments ?? [])
  .filter(attachment => isImage(attachment) && attachment.url)
  .map(attachment => ({ ...attachment, thumbnail_url: getThumbnailUrl(attachment) })))

let pageImageViewerOpen = false
const setPageImageViewer = (open) => {
  if (pageImageViewerOpen === open) return
  pageImageViewerOpen = open
  postToParent({ type: 'WIDGET_IMAGE_VIEWER', open })
}

watch(() => lightboxOpen.value && images.value.length > 0, (hasOpenGallery) => {
  if (!hasOpenGallery) setPageImageViewer(false)
})
onBeforeUnmount(() => setPageImageViewer(false))

const openImage = (attachment) => {
  const index = images.value.findIndex(image => image.uuid === attachment.uuid)
  if (index === -1) return
  lightboxIndex.value = index
  lightboxOpen.value = true
}

const downloadFile = (attachment) => {
  window.open(attachment.url, '_blank', 'noopener,noreferrer')
}

const truncateFileName = (name) => {
  if (name.length > 20) {
    return name.slice(0, 17) + '...'
  }
  return name
}
</script>
