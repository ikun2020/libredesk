<template>
  <ImageLightbox
    v-if="gallery"
    :model-value="true"
    :images="gallery.images"
    :start-index="gallery.startIndex"
    @open="signal('WIDGET_IMAGE_VIEWER_SHOWN')"
    @update:model-value="close"
  />
</template>

<script setup>
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import ImageLightbox from '@shared-ui/components/ImageLightbox.vue'

const params = new URLSearchParams(window.location.search)
const id = params.get('viewer_id')
const parentOrigin = params.get('parent_origin')
const sourceIndex = params.get('source_frame')
const gallery = shallowRef(null)
let sourceFrame

function isParentOrigin(origin) {
  try {
    const url = new URL(origin)
    return ['https:', 'http:'].includes(url.protocol) && url.origin === origin
  } catch {
    return false
  }
}

function imageUrl(value) {
  if (typeof value !== 'string' || !value) return ''
  try {
    const { protocol } = new URL(value, document.baseURI)
    return ['https:', 'http:', 'blob:'].includes(protocol) ? value : ''
  } catch {
    return ''
  }
}

function receiveGallery(event) {
  if (event.source !== sourceFrame || event.origin !== window.location.origin) return
  const { type, id: requestId, startIndex, images } = event.data ?? {}
  if (type !== 'RENDER_WIDGET_IMAGE_VIEWER' || requestId !== id || !Array.isArray(images)) return
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= images.length) return

  const slides = images.map((image) => ({
    name: typeof image?.name === 'string' ? image.name : '',
    url: imageUrl(image?.url),
    preview_url: imageUrl(image?.preview_url),
    thumbnail_url: imageUrl(image?.thumbnail_url)
  }))
  const selected = slides[startIndex]
  if (!selected.url && !selected.preview_url && !selected.thumbnail_url) return

  window.removeEventListener('message', receiveGallery)
  gallery.value = { images: slides, startIndex }
}

function signal(type) {
  window.parent.postMessage({ type, id }, parentOrigin)
}

function close(open) {
  if (open || !gallery.value) return
  gallery.value = null
  signal('CLOSE_WIDGET_IMAGE_VIEWER')
}

onMounted(() => {
  if (window.parent === window || !isParentOrigin(parentOrigin) || !/^[\w-]{1,128}$/.test(id || '')) return
  if (!/^(0|[1-9]\d*)$/.test(sourceIndex || '')) return

  sourceFrame = window.parent.frames[Number(sourceIndex)]
  if (!sourceFrame || sourceFrame === window) return

  document.documentElement.classList.add('widget-image-viewer-page')
  // The embedding page coordinates frames. The signed image URLs come from the chat frame.
  window.addEventListener('message', receiveGallery)
  signal('WIDGET_IMAGE_VIEWER_READY')
})

onBeforeUnmount(() => {
  window.removeEventListener('message', receiveGallery)
  document.documentElement.classList.remove('widget-image-viewer-page')
})
</script>

<style>
.widget-image-viewer-page,
.widget-image-viewer-page body {
  background: transparent;
  overflow: hidden;
}
</style>
