// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import MessageAttachmentThumbnail from './MessageAttachmentThumbnail.vue'

let app
let host
const firstSource = '/uploads/thumb_first'
const secondSource = '/uploads/thumb_second'
const loadingLabel = 'conversation.imagePreviewLoading'

function mount() {
  vi.useFakeTimers()
  const src = ref(firstSource)
  const onUnavailable = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  app = createApp({ render: () => h(MessageAttachmentThumbnail, { src: src.value, onUnavailable }) })
  app.config.globalProperties.$t = key => key
  app.mount(host)
  return { src, onUnavailable }
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = undefined
  vi.useRealTimers()
})

it('reserves a placeholder until the thumbnail loads and cancels the timeout on success', async () => {
  const { onUnavailable } = mount()
  const image = host.querySelector('img')
  expect(image.getAttribute('src')).toBe(firstSource)
  expect(image.classList.contains('invisible')).toBe(true)
  expect(host.textContent).toContain(loadingLabel)

  image.dispatchEvent(new Event('load'))
  await nextTick()
  expect(image.classList.contains('invisible')).toBe(false)
  expect(host.textContent).not.toContain(loadingLabel)

  vi.advanceTimersByTime(10_000)
  expect(onUnavailable).not.toHaveBeenCalled()
})

it('reports the current thumbnail on network failure without also firing a timeout', () => {
  const { onUnavailable } = mount()
  host.querySelector('img').dispatchEvent(new Event('error'))
  vi.advanceTimersByTime(10_000)
  expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(firstSource)
})

it('treats a changed URL as a new request and ignores stale callbacks', async () => {
  const { src, onUnavailable } = mount()
  const oldImage = host.querySelector('img')
  vi.advanceTimersByTime(9_000)
  src.value = secondSource
  await nextTick()
  oldImage.dispatchEvent(new Event('error'))
  vi.advanceTimersByTime(1_000)
  expect(onUnavailable).not.toHaveBeenCalled()
  expect(host.querySelector('img').getAttribute('src')).toBe(secondSource)
  expect(host.textContent).toContain(loadingLabel)
  vi.advanceTimersByTime(9_000)
  expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(secondSource)
})
