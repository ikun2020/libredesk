<template>
  <div ref="body" @load.capture="onImageLoad" @error.capture="onImageError">
    <Letter
      :key="helpCenter?.url"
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
  attachments: { type: Array, default: () => [] },
  helpCenter: { type: Object, default: null }
})
const emit = defineEmits(['open-help-article'])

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

function helpArticleFor(link, { url: baseUrl, slug: centerSlug }) {
  let target
  let base
  try {
    target = new URL(link.href)
    base = new URL(baseUrl)
  } catch {
    return
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return

  const canonicalPrefix = base.pathname.replace(/\/$/, '') + '/'
  const appPrefix = `/hc/${centerSlug}/`
  let prefix
  if (target.origin === base.origin && target.pathname.startsWith(canonicalPrefix)) {
    prefix = canonicalPrefix
  } else if (
    centerSlug && target.origin === window.location.origin && target.pathname.startsWith(appPrefix)
  ) {
    prefix = appPrefix
  } else {
    return
  }

  const path = target.pathname.slice(prefix.length).replace(/\/$/, '')
  const match = /^([A-Za-z0-9-]+)\/articles\/([a-z0-9_-]+)$/.exec(path)
  if (match) return { locale: match[1], slug: match[2], title: link.textContent.trim(), baseUrl }
}

function replaceHelpArticleLinks() {
  if (!props.helpCenter?.url) return
  for (const link of body.value?.querySelectorAll('a[href]') ?? []) {
    const article = helpArticleFor(link, props.helpCenter)
    if (!article) continue

    // The embedded App opens anchors in the system browser during document capture.
    // Create a button after Letter sanitizes the message so this action stays in the widget.
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'widget-help-article'
    button.addEventListener('click', () => emit('open-help-article', article, button))
    button.append(...link.childNodes)
    link.replaceWith(button)
  }
}

function updateRenderedMessage() {
  updateCompletedImages()
  replaceHelpArticleLinks()
}

onMounted(updateRenderedMessage)
watch([displayHtml, () => props.helpCenter], updateRenderedMessage, { flush: 'post' })
</script>

<style scoped>
:deep(img:not([data-widget-image-ready])) {
  min-width: min(8rem, 100%);
  min-height: 5rem;
  border-radius: .375rem;
  background: rgb(127 127 127 / 12%);
}

:deep(.widget-help-article) {
  color: hsl(var(--primary));
  text-align: start;
  text-decoration: underline;
  overflow-wrap: anywhere;
}
</style>
