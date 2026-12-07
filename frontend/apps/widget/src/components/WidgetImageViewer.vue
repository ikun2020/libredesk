<template>
  <ImageLightbox
    v-if="gallery"
    :model-value="true"
    :images="gallery.images"
    :start-index="gallery.startIndex"
    @change-index="loadPreview"
    @preview-error="restorePreviewSource"
    @retry-preview="retryPreview"
    @open="signal('WIDGET_IMAGE_VIEWER_SHOWN')"
    @update:model-value="close"
  />
</template>

<script setup>
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import ImageLightbox from '@shared-ui/components/ImageLightbox.vue'
import { cacheablePreviewURL, isCacheablePreviewBlob, MAX_PREVIEW_BYTES } from '@widget/utils/imagePreviewCache.js'

const params = new URLSearchParams(window.location.search)
const id = params.get('viewer_id')
const parentOrigin = params.get('parent_origin')
const sourceIndex = params.get('source_frame')
const gallery = shallowRef(null)
const MAX_LOCAL_PREVIEWS = 4
const PREVIEW_FETCH_TIMEOUT_MS = 8000
const compressedSources = new Map()
const localPreviews = new Map()
let sourceFrame
let pendingPreview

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
  const { type, id: requestId, startIndex, images, cachePreviews } = event.data ?? {}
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
  if (cachePreviews === true && typeof Image.prototype.decode === 'function' &&
      typeof URL.createObjectURL === 'function') {
    slides.forEach((slide, index) => {
      const url = cacheablePreviewURL(slide.preview_url, slide.url)
      if (!url) return
      const cached = images[index]?.preview_blob
      compressedSources.set(index, { url, cached: isCacheablePreviewBlob(cached) ? cached : null })
      slide.previewPending = true
    })
  }
  gallery.value = { images: slides, startIndex }
  void loadPreview(startIndex)
}

function setPreview(index, url, previewPending = false) {
  const images = [...gallery.value.images]
  images[index] = { ...images[index], preview_url: url, previewPending }
  gallery.value = { ...gallery.value, images }
}

function cancelPendingPreview() {
  const previous = pendingPreview
  pendingPreview = null
  previous?.controller.abort()
}

function installLocalPreview(index, objectURL) {
  if (localPreviews.size >= MAX_LOCAL_PREVIEWS) {
    const [oldIndex, oldURL] = localPreviews.entries().next().value
    URL.revokeObjectURL(oldURL)
    localPreviews.delete(oldIndex)
    setPreview(oldIndex, compressedSources.get(oldIndex).url, true)
  }
  localPreviews.set(index, objectURL)
  setPreview(index, objectURL)
}

function restorePreviewSource(index) {
  const objectURL = localPreviews.get(index)
  if (!objectURL) return
  URL.revokeObjectURL(objectURL)
  localPreviews.delete(index)
  setPreview(index, compressedSources.get(index).url)
}

function retryPreview(index) {
  const source = compressedSources.get(index)
  if (!source || localPreviews.has(index)) return
  setPreview(index, source.url, true)
  void loadPreview(index)
}

async function loadPreview(index) {
  if (pendingPreview?.index === index) return
  cancelPendingPreview()
  const source = compressedSources.get(index)
  if (!source || !gallery.value?.images[index]?.previewPending) return
  if (source.cached) {
    try {
      installLocalPreview(index, URL.createObjectURL(source.cached))
    } catch {
      setPreview(index, source.url)
    }
    return
  }

  const controller = new AbortController()
  const request = { index, controller }
  pendingPreview = request
  const timeout = setTimeout(() => controller.abort(), PREVIEW_FETCH_TIMEOUT_MS)
  let objectURL
  try {
    const response = await fetch(source.url, {
      mode: 'same-origin', credentials: 'omit', redirect: 'error', signal: controller.signal
    })
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_PREVIEW_BYTES) {
      throw new Error('Unavailable image preview')
    }
    const blob = await response.blob()
    if (!isCacheablePreviewBlob(blob)) throw new Error('Unsupported image preview')
    if (pendingPreview !== request) return
    if (controller.signal.aborted) throw new Error('Image preview request timed out')

    objectURL = URL.createObjectURL(blob)
    const decoder = new Image()
    const cancelDecode = () => { decoder.src = '' }
    controller.signal.addEventListener('abort', cancelDecode, { once: true })
    try {
      decoder.src = objectURL
      await decoder.decode()
    } finally {
      controller.signal.removeEventListener('abort', cancelDecode)
    }
    if (pendingPreview !== request) return
    if (controller.signal.aborted) throw new Error('Image preview request timed out')

    installLocalPreview(index, objectURL)
    objectURL = undefined
    // The exact chat frame receives bytes, never the embedding page.
    sourceFrame.postMessage({ type: 'WIDGET_IMAGE_VIEWER_PREVIEW_CACHED', id, url: source.url, blob }, window.location.origin)
  } catch {
    if (pendingPreview === request && !localPreviews.has(index)) setPreview(index, source.url)
  } finally {
    clearTimeout(timeout)
    if (objectURL) URL.revokeObjectURL(objectURL)
    if (pendingPreview === request) pendingPreview = null
  }
}

function releasePreviews() {
  cancelPendingPreview()
  localPreviews.forEach(url => URL.revokeObjectURL(url))
  localPreviews.clear()
  compressedSources.clear()
}

function signal(type) {
  window.parent.postMessage({ type, id }, parentOrigin)
}

function close(open) {
  if (open || !gallery.value) return
  gallery.value = null
  releasePreviews()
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
  releasePreviews()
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
