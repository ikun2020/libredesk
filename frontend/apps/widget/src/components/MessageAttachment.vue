<template>
  <div class="flex flex-wrap gap-2" v-if="attachments && attachments.length > 0">
    <div
      v-for="attachment in attachments"
      :key="attachment.uuid"
      class="flex cursor-pointer"
      :class="nativeAppOrigin && !nativeAppImagePreview && isImage(attachment) ? 'flex-col items-start gap-1' : 'items-center'"
    >
      <template v-if="isImage(attachment)">
        <button
          type="button"
          class="rounded-md text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-label="attachment.name || $t('globals.terms.image', 1)"
          :disabled="!attachment.url"
          @click="openImage(attachment, $event.currentTarget, $t('conversation.viewOriginalImage'))"
        >
          <MessageAttachmentThumbnail
            v-if="getThumbnailUrl(attachment)"
            :src="getThumbnailUrl(attachment)"
            @unavailable="failedThumbnails.add($event)"
          />
          <span v-else class="flex max-w-48 items-center gap-2 rounded-md border border-current/20 px-3 py-2">
            <ImageIcon class="size-4 shrink-0" aria-hidden="true" />
            <span class="truncate">{{ attachment.name || $t('globals.terms.image', 1) }}</span>
          </span>
        </button>
        <button
          v-if="nativeAppOrigin && !nativeAppImagePreview && nativeImageURL(attachment.preview_url) && nativeImageURL(attachment.url)"
          type="button"
          class="rounded-md px-1 text-xs underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="openNativeImage(attachment.url)"
        >
          {{ $t('conversation.viewOriginalImage') }}
        </button>
      </template>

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
    />
  </div>
</template>

<script setup>
import { computed, defineAsyncComponent, inject, onBeforeUnmount, ref, watch } from 'vue'
import { File, Image as ImageIcon } from 'lucide-vue-next'
import { formatBytes, getThumbFilepath } from '@shared-ui/utils/file'
import { cacheablePreviewURL, imagePreviewCacheKey } from '@widget/utils/imagePreviewCache.js'
import MessageAttachmentThumbnail from './MessageAttachmentThumbnail.vue'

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
const previewCache = inject(imagePreviewCacheKey, null)

const params = new URLSearchParams(window.location.search)
const parentOrigin = getParentOrigin(params.get('parent_origin'))
const nativeAppOrigin = parentOrigin.startsWith('https://') &&
  params.get('image_viewer') !== '1' && ['lite', 'support-sync'].includes(params.get('integration')) &&
  /^OP(?:WIN|AND|MAC)\/\d/.test(navigator.userAgent) ? parentOrigin : ''
const nativeAppImagePreview = Boolean(nativeAppOrigin) && params.get('opnana_image_preview') === '1'

function getParentOrigin(origin) {
  if (window.parent === window || !/^https?:\/\//.test(origin ?? '')) return ''
  try {
    return new URL(origin).origin === origin ? origin : ''
  } catch {
    return ''
  }
}

function nativeImageURL(value) {
  if (typeof value !== 'string' || !value) return ''
  try {
    const url = new URL(value, window.location.href)
    return url.protocol === 'https:' && url.origin === window.location.origin &&
      !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

function openNativeImage(value, original, originalLabel) {
  if (!nativeAppOrigin) return false
  const url = nativeImageURL(value)
  if (!url) return false
  const message = { type: 'OPNANA_IMAGE', url }
  if (nativeAppImagePreview) {
    const originalUrl = nativeImageURL(original)
    if (originalUrl && originalUrl !== url) Object.assign(message, { originalUrl, originalLabel })
  }
  window.parent.postMessage(message, nativeAppOrigin)
  return true
}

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

let closePageImageViewer
const getPreviewSource = image => cacheablePreviewURL(image.preview_url, image.url)

const openLocalLightbox = (index) => {
  lightboxIndex.value = index
  lightboxOpen.value = true
}

const openPageImageViewer = (index, trigger) => {
  const parent = window.parent
  if (!parentOrigin || params.get('image_viewer') !== '1') return false
  if (closePageImageViewer) return true

  const id = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
  const gallery = images.value
  const cacheGeneration = previewCache?.generation
  const notifyParent = type => parent.postMessage({ type, id }, parentOrigin)
  let targetViewer
  let viewerNonce
  let shown = false

  const cleanup = () => {
    clearTimeout(timeout)
    window.removeEventListener('message', onMessage)
    closePageImageViewer = undefined
  }

  const fallback = () => {
    closePageImageViewer()
    if (cacheGeneration !== previewCache?.generation) return
    const currentIndex = images.value.findIndex(image => image.uuid === gallery[index].uuid)
    if (currentIndex !== -1) openLocalLightbox(currentIndex)
  }

  const onMessage = (event) => {
    if (cacheGeneration !== previewCache?.generation) {
      closePageImageViewer()
      return
    }
    if (previewCache && targetViewer && event.source === targetViewer && event.origin === window.location.origin &&
        event.data?.type === 'WIDGET_IMAGE_VIEWER_PREVIEW_CACHED' && event.data.id === viewerNonce) {
      const { url, blob } = event.data
      if (url && gallery.some(image => getPreviewSource(image) === url) &&
          images.value.some(image => getPreviewSource(image) === url)) previewCache.add(url, blob)
      return
    }
    if (event.source !== parent || event.origin !== parentOrigin || event.data?.id !== id) return
    const { type, index: frameIndex, viewerId = id } = event.data
    if (type === 'WIDGET_IMAGE_VIEWER_TARGET' && !targetViewer && Number.isInteger(frameIndex) && frameIndex >= 0) {
      if (typeof viewerId !== 'string' || !/^[\w-]{1,128}$/.test(viewerId)) return
      const viewer = parent.frames[frameIndex]
      if (!viewer || viewer === window) return
      targetViewer = viewer
      viewerNonce = viewerId
      // The host page relays frame indexes only. Keep signed attachment URLs in LibreDesk frames.
      viewer.postMessage({
        type: 'RENDER_WIDGET_IMAGE_VIEWER', id: viewerId, startIndex: index,
        ...(previewCache && { cachePreviews: true }),
        images: gallery.map(image => {
          const { name, url, thumbnail_url, preview_url } = image
          const previewBlob = previewCache?.get(getPreviewSource(image))
          return { name, url, thumbnail_url, preview_url, ...(previewBlob && { preview_blob: previewBlob }) }
        })
      }, window.location.origin)
    } else if (type === 'WIDGET_IMAGE_VIEWER_SHOWN' && targetViewer) {
      shown = true
      clearTimeout(timeout)
    } else if (type === 'WIDGET_IMAGE_VIEWER_CLOSED') {
      cleanup()
      if (shown) trigger.focus({ preventScroll: true })
    }
  }

  const timeout = setTimeout(fallback, 3000)
  closePageImageViewer = () => {
    cleanup()
    notifyParent('CLOSE_WIDGET_IMAGE_VIEWER')
  }
  window.addEventListener('message', onMessage)
  notifyParent('OPEN_WIDGET_IMAGE_VIEWER')
  return true
}

watch(images, (current, previous) => {
  if (previous.some(image => !current.some(item => item.uuid === image.uuid))) closePageImageViewer?.()
  if (!previewCache) return
  const sources = new Set(current.map(getPreviewSource))
  for (const image of previous) {
    const source = getPreviewSource(image)
    if (!sources.has(source)) previewCache.remove(source)
  }
})
onBeforeUnmount(() => {
  closePageImageViewer?.()
  if (previewCache) images.value.forEach(image => previewCache.remove(getPreviewSource(image)))
})

const openImage = (attachment, trigger, originalLabel) => {
  const index = images.value.findIndex(image => image.uuid === attachment.uuid)
  if (index === -1) return
  if (openPageImageViewer(index, trigger) ||
      openNativeImage(attachment.preview_url || attachment.url, attachment.url, originalLabel)) return
  openLocalLightbox(index)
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
