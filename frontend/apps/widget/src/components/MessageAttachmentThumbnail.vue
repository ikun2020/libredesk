<template>
  <span class="relative block">
    <span
      v-if="status === 'loading'"
      class="flex h-24 w-36 max-w-full items-center justify-center rounded-md border border-current/20 px-2 text-center text-xs"
    >
      {{ $t('conversation.imagePreviewLoading') }}
    </span>
    <img
      :key="src"
      ref="thumbnail"
      :src="src"
      alt=""
      class="max-h-32 max-w-48 rounded-md object-cover"
      :class="{ 'invisible absolute left-0 top-0': status !== 'loaded' }"
      @load="onImageResult($event, 'loaded')"
      @error="onImageResult($event, 'unavailable')"
    />
  </span>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'

const THUMBNAIL_LOAD_TIMEOUT_MS = 10_000
const props = defineProps({ src: { type: String, required: true } })
const emit = defineEmits(['unavailable'])
const thumbnail = ref(null)
const status = ref('loading')
let loadTimeout

function finish(source, result) {
  if (props.src !== source || status.value !== 'loading') return
  clearTimeout(loadTimeout)
  status.value = result
  if (result === 'unavailable') emit('unavailable', source)
}

function onImageResult(event, result) {
  const image = event.currentTarget
  if (image === thumbnail.value) finish(image.getAttribute('src'), result)
}

watch(() => props.src, (source, _, onCleanup) => {
  status.value = 'loading'
  const timeout = setTimeout(() => finish(source, 'unavailable'), THUMBNAIL_LOAD_TIMEOUT_MS)
  loadTimeout = timeout
  onCleanup(() => clearTimeout(timeout))

  nextTick(() => {
    const image = thumbnail.value
    if (image?.getAttribute('src') === source && image.complete && image.naturalWidth > 0) {
      finish(source, 'loaded')
    }
  })
}, { immediate: true })
</script>
