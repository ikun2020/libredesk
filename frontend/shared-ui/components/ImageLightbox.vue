<template>
  <Teleport to="body">
    <div
      v-if="modelValue"
      ref="viewerHost"
      class="image-lightbox-host"
      role="dialog"
      aria-modal="true"
      :aria-label="$t('globals.terms.image', 1)"
      tabindex="-1"
      @load.capture="onImageLoad"
    >
      <VueEasyLightbox
        :key="attempt"
        :visible="viewerOpen"
        :imgs="imgs"
        :index="index"
        :loop="images.length > 1"
        @hide="close"
        @on-index-change="onIndexChange"
        @on-error="onImageError"
      >
        <template #close-btn="{ close: closeViewer }">
          <button
            type="button"
            class="image-lightbox-control image-lightbox-close"
            :aria-label="$t('globals.messages.close')"
            @click="closeViewer"
          >
            <X :size="20" />
          </button>
        </template>
        <template #prev-btn="{ prev }">
          <button
            v-if="images.length > 1"
            type="button"
            class="image-lightbox-control image-lightbox-previous"
            :aria-label="$t('imageLightbox.previous')"
            @click="prev"
          >
            <ChevronLeft :size="20" />
          </button>
        </template>
        <template #next-btn="{ next }">
          <button
            v-if="images.length > 1"
            type="button"
            class="image-lightbox-control image-lightbox-next"
            :aria-label="$t('imageLightbox.next')"
            @click="next"
          >
            <ChevronRight :size="20" />
          </button>
        </template>
        <template #toolbar="{ toolbarMethods }">
          <div class="image-lightbox-toolbar">
            <button
              v-for="control in toolbarControls"
              :key="control.action"
              type="button"
              class="image-lightbox-control"
              :aria-label="$t(control.label)"
              :title="$t(control.label)"
              :disabled="state !== 'ready'"
              @click="toolbarMethods[control.action]"
            >
              <component :is="control.icon" :size="18" />
            </button>
            <button
              v-if="canViewOriginal"
              type="button"
              class="image-lightbox-control image-lightbox-original"
              :aria-pressed="showOriginal"
              @click="toggleOriginal"
            >
              {{ $t('conversation.viewOriginalImage') }}
            </button>
          </div>
        </template>
      </VueEasyLightbox>

      <div v-if="viewerOpen && state !== 'ready'" class="image-lightbox-preview">
        <img
          v-if="previewUrl && previewUrl !== failedPreviewUrl"
          :key="previewUrl"
          :src="previewUrl"
          :alt="currentImage?.name || ''"
          @error="failedPreviewUrl = $event.target.getAttribute('src')"
        />
        <div v-if="state !== 'loading' || !hasLoadedImage" class="image-lightbox-status">
          <span role="status">{{ $t(statusMessage) }}</span>
          <Button
            v-if="state !== 'loading' && viewerUrl"
            size="sm"
            variant="secondary"
            @click="retry"
          >
            {{ $t('globals.terms.tryAgain') }}
          </Button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Maximize2, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-vue-next'
import VueEasyLightbox from 'vue-easy-lightbox'
import { Button } from '@shared-ui/components/ui/button'

const LOAD_TIMEOUT_MS = 12_000
// The viewer skips items with empty sources. Keep their gallery positions without a network request.
const EMPTY_SLIDE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const toolbarControls = [
  { action: 'zoomIn', label: 'imageLightbox.zoomIn', icon: ZoomIn },
  { action: 'zoomOut', label: 'imageLightbox.zoomOut', icon: ZoomOut },
  { action: 'resize', label: 'imageLightbox.resetZoom', icon: Maximize2 },
  { action: 'rotateLeft', label: 'imageLightbox.rotateLeft', icon: RotateCcw },
  { action: 'rotateRight', label: 'imageLightbox.rotateRight', icon: RotateCw }
]

const props = defineProps({
  modelValue: { type: Boolean, required: true },
  images: { type: Array, required: true },
  startIndex: { type: Number, default: 0 }
})
const emit = defineEmits(['update:modelValue', 'open', 'change-index', 'preview-error', 'retry-preview'])

const index = ref(0)
const viewerOpen = ref(false)
const viewerHost = ref(null)
const attempt = ref(0)
const state = ref('loading')
const failedPreviewUrl = ref('')
const showOriginal = ref(false)
// Keep this in the current gallery and match the full URL, including its signature.
const loadedImages = reactive(new Set())
const currentImage = computed(() => props.images[index.value])
const thumbnailFor = (image) => {
  if (!image) return ''
  if (image.previewUrl) return image.previewUrl
  if (image.thumbnail_url && image.thumbnail_url !== image.url) return image.thumbnail_url
  return image.url?.startsWith('blob:') ? image.url : ''
}
const previewFor = image => image?.previewPending ? '' : (image?.preview_url || thumbnailFor(image))
const imageSrc = (image, position) => showOriginal.value && position === index.value
  ? image?.url || ''
  : previewFor(image)
const viewerUrl = computed(() => imageSrc(currentImage.value, index.value))
const previewPending = computed(() => !showOriginal.value && currentImage.value?.previewPending === true)
const hasLoadedImage = computed(() => loadedImages.has(viewerUrl.value))
const previewUrl = computed(() => {
  if (hasLoadedImage.value) return viewerUrl.value
  const image = currentImage.value
  if (showOriginal.value && loadedImages.has(previewFor(image))) return previewFor(image)
  const thumbnail = thumbnailFor(image)
  return thumbnail === viewerUrl.value ? '' : thumbnail
})
const statusMessages = {
  preview: {
    loading: 'conversation.imagePreviewLoading',
    timeout: 'conversation.imagePreviewTimeout',
    error: 'conversation.imagePreviewError'
  },
  original: {
    loading: 'conversation.imageOriginalLoading',
    timeout: 'conversation.imageOriginalTimeout',
    error: 'conversation.imageOriginalError'
  }
}
const statusMessage = computed(() => (viewerUrl.value || previewPending.value)
  ? statusMessages[showOriginal.value ? 'original' : 'preview'][state.value]
  : 'conversation.imagePreviewUnavailable')
const imgs = computed(() => props.images.map((image, position) => ({
  src: imageSrc(image, position) || EMPTY_SLIDE,
  title: image.name || '',
  alt: image.name || ''
})))

const absoluteUrl = (url) => {
  if (!url) return ''
  try {
    return new URL(url, document.baseURI).href
  } catch {
    return ''
  }
}
const absoluteViewerUrl = computed(() => absoluteUrl(viewerUrl.value))
const canViewOriginal = computed(() => Boolean(currentImage.value?.url) &&
  absoluteUrl(currentImage.value.url) !== absoluteUrl(previewFor(currentImage.value)))

function close() {
  emit('update:modelValue', false)
}

function onIndexChange(_prev, next) {
  if (next === index.value) return
  showOriginal.value = false
  index.value = next
  emit('change-index', next)
}

function step(delta) {
  const total = props.images.length
  if (total <= 1) return
  onIndexChange(index.value, (index.value + delta + total) % total)
}

function isActiveViewerImage(image) {
  return viewerOpen.value && image instanceof HTMLImageElement &&
    image.src === absoluteViewerUrl.value && Boolean(image.closest('.vel-modal'))
}

function showLoadedImage(image) {
  if (!isActiveViewerImage(image) || !image.naturalWidth) return
  loadedImages.add(viewerUrl.value)
  state.value = 'ready'
}

function onImageLoad(event) {
  // The viewer initially loads a hidden image. Its success is enough to end the wait.
  showLoadedImage(event.target)
}

function onImageError(event) {
  if (!isActiveViewerImage(event.target)) return
  loadedImages.delete(viewerUrl.value)
  state.value = 'error'
  if (!showOriginal.value) emit('preview-error', index.value)
}

async function restartViewer(focusSelector) {
  viewerOpen.value = false
  const restartingAttempt = ++attempt.value
  await nextTick()
  if (!props.modelValue || attempt.value !== restartingAttempt) return
  viewerOpen.value = true
  await nextTick()
  if (props.modelValue && attempt.value === restartingAttempt) {
    const target = focusSelector && viewerHost.value?.querySelector(focusSelector)
    const focusTarget = target || viewerHost.value
    focusTarget?.focus({ preventScroll: true })
  }
}

function retry() {
  if (!showOriginal.value) emit('retry-preview', index.value)
  return restartViewer()
}

function toggleOriginal() {
  showOriginal.value = !showOriginal.value
  return restartViewer('.image-lightbox-original')
}

const KEY_ACTIONS = {
  ArrowLeft: () => step(-1),
  ArrowRight: () => step(1),
  Escape: close,
  ArrowUp: () => {},
  ArrowDown: () => {},
  PageUp: () => {},
  PageDown: () => {}
}

// Capture so the message list doesn't also receive navigation keys.
function onDocKeydown(event) {
  if (event.key === 'Tab') {
    const buttons = Array.from(viewerHost.value?.querySelectorAll('button:not(:disabled)') || [])
    if (!buttons.length) return
    const position = buttons.indexOf(document.activeElement)
    if (position === -1 || (event.shiftKey ? position === 0 : position === buttons.length - 1)) {
      event.preventDefault()
      buttons[event.shiftKey ? buttons.length - 1 : 0].focus()
    }
    return
  }
  const action = KEY_ACTIONS[event.key]
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  action()
}

watch(() => props.modelValue, async (open, _, onCleanup) => {
  viewerOpen.value = false
  if (!open) return

  showOriginal.value = false
  index.value = Math.max(0, Math.min(props.startIndex, props.images.length - 1))
  const previousFocus = document.activeElement
  document.addEventListener('keydown', onDocKeydown, true)
  onCleanup(() => {
    document.removeEventListener('keydown', onDocKeydown, true)
    nextTick(() => {
      if (!props.modelValue && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    })
  })

  // The viewer initializes its scroll lock and image state when visibility changes.
  await nextTick()
  if (props.modelValue && viewerHost.value) {
    viewerOpen.value = true
    viewerHost.value.focus({ preventScroll: true })
    emit('open')
  }
}, { immediate: true })

watch([viewerOpen, viewerUrl, previewPending], ([open, url, pending], _, onCleanup) => {
  if (!open) return
  failedPreviewUrl.value = ''
  state.value = url || pending ? 'loading' : 'error'
  if (!url) return
  const timer = window.setTimeout(() => {
    if (state.value === 'loading') state.value = 'timeout'
  }, LOAD_TIMEOUT_MS)
  onCleanup(() => window.clearTimeout(timer))
  // Cached images may already be complete when the viewer mounts or changes slides.
  nextTick(() => {
    if (viewerUrl.value !== url) return
    for (const image of viewerHost.value?.querySelectorAll('.vel-modal img') || []) {
      if (image.complete) showLoadedImage(image)
    }
  })
}, { flush: 'sync' })
</script>

<style>
.vel-img-wrapper,
.vel-img,
.vel-fade-enter-active,
.vel-fade-leave-active {
  transition: none !important;
}
</style>

<style scoped>
.image-lightbox-host :deep(.vel-loading),
.image-lightbox-host :deep(.vel-on-error) {
  display: none;
}

.image-lightbox-preview {
  position: fixed;
  inset: 4rem min(4rem, 12vw);
  z-index: 10000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: .75rem;
  pointer-events: none;
}

.image-lightbox-preview img {
  max-width: 100%;
  max-height: calc(100% - 3rem);
  object-fit: contain;
}

.image-lightbox-status {
  display: flex;
  align-items: center;
  gap: .5rem;
  border-radius: .5rem;
  padding: .5rem .75rem;
  background: rgb(0 0 0 / .75);
  color: white;
}

.image-lightbox-status button {
  pointer-events: auto;
}

.image-lightbox-toolbar {
  position: absolute;
  bottom: max(.5rem, env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  width: max-content;
  max-width: calc(100% - 1rem);
  border-radius: .5rem;
  background: #262626;
}

.image-lightbox-control {
  display: grid;
  place-items: center;
  min-width: 2.25rem;
  min-height: 2.25rem;
  border-radius: .5rem;
  padding: .375rem;
  color: white;
  background: #262626;
}

.image-lightbox-control:disabled {
  opacity: .45;
}

.image-lightbox-control:hover:enabled,
.image-lightbox-control[aria-pressed='true'] {
  background: #505050;
}

.image-lightbox-control:focus-visible {
  outline: 2px solid white;
  outline-offset: -2px;
}

.image-lightbox-original {
  padding-inline: .75rem;
  font-size: .875rem;
}

.image-lightbox-close,
.image-lightbox-previous,
.image-lightbox-next {
  position: absolute;
}

.image-lightbox-close {
  top: max(.5rem, env(safe-area-inset-top));
  right: .5rem;
}

.image-lightbox-previous,
.image-lightbox-next {
  top: 50%;
  transform: translateY(-50%);
}

.image-lightbox-previous {
  left: .5rem;
}

.image-lightbox-next {
  right: .5rem;
}
</style>
