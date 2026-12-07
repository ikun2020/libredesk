<template>
  <div ref="body" @load.capture="onImageLoad" @error.capture="onImageError">
    <Letter
      :html="displayHtml"
      :allowed-schemas="['cid', 'https', 'http', 'mailto']"
      :allowed-css-properties="extendedCssProperties"
      class="native-html [&_pre]:whitespace-pre-wrap [&_code]:whitespace-pre-wrap"
    />
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Letter } from 'vue-letter'
import { allowedCssProperties } from 'lettersanitizer'

const props = defineProps({
  html: { type: String, default: '' },
  attachments: { type: Array, default: () => [] }
})

const extendedCssProperties = [...allowedCssProperties, 'transform', 'transform-origin']
const body = ref(null)
const { t } = useI18n()

function imageErrorLabel() {
  const label = document.createElement('span')
  label.textContent = t('conversation.imagePreviewError')
  return label
}

function imageSource(src) {
  if (!src) return ''
  try {
    const url = src.startsWith('/uploads/') ? new URL(src, window.location.origin) : new URL(src)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''
  } catch {
    return ''
  }
}

const displayHtml = computed(() => {
  if (!/<img\b/i.test(props.html)) return props.html

  const template = document.createElement('template')
  template.innerHTML = props.html
  const attachmentSources = new Set()
  for (const attachment of props.attachments ?? []) {
    if (!attachment.content_type?.startsWith('image/') || !attachment.url) continue
    attachmentSources.add(imageSource(attachment.url))
    if (attachment.content_id) attachmentSources.add(`cid:${attachment.content_id}`)
  }

  for (const image of template.content.querySelectorAll('img')) {
    const src = image.getAttribute('src')?.trim()
    const url = imageSource(src)
    if (attachmentSources.has(src) || (url && attachmentSources.has(url))) {
      // The attachment card already shows this image and provides the full-page viewer.
      image.remove()
    } else if (url) {
      image.setAttribute('src', url)
    } else {
      image.replaceWith(imageErrorLabel())
    }
  }
  return template.innerHTML
})

function onImageLoad(event) {
  if (event.target instanceof HTMLImageElement) event.target.dataset.widgetImageReady = 'true'
}

function onImageError(event) {
  if (event.target instanceof HTMLImageElement) event.target.replaceWith(imageErrorLabel())
}

function updateCompletedImages() {
  for (const image of body.value?.querySelectorAll('img') ?? []) {
    if (!image.getAttribute('src') || (image.complete && !image.naturalWidth)) {
      image.replaceWith(imageErrorLabel())
    } else if (image.complete) {
      image.dataset.widgetImageReady = 'true'
    }
  }
}

onMounted(updateCompletedImages)
watch(displayHtml, updateCompletedImages, { flush: 'post' })
</script>

<style scoped>
:deep(img:not([data-widget-image-ready])) {
  min-width: min(8rem, 100%);
  min-height: 5rem;
  border-radius: .375rem;
  background: rgb(127 127 127 / 12%);
}
</style>
