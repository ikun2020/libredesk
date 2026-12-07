// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import ImageLightbox from './ImageLightbox.vue'

const images = ['first', 'second'].map(name => ({
  url: `/uploads/${name}?sig=original`,
  preview_url: `/uploads/${name}?sig=original&preview=2`,
  thumbnail_url: `/uploads/thumb_${name}?sig=original`,
  name
}))

let app
let host
let open
let gallery
const fallback = () => document.querySelector('.image-lightbox-preview img')?.getAttribute('src')
const preloader = () => document.querySelector('.vel-modal > img')
const requestedImage = () => preloader()?.getAttribute('src')
const status = () => document.querySelector('.image-lightbox-preview [role="status"]')?.textContent
const originalButton = () => document.querySelector('.image-lightbox-original')
const retryButton = () => document.querySelector('.image-lightbox-status button')

async function paint() {
  await nextTick()
  await vi.advanceTimersByTimeAsync(80)
  await nextTick()
}

async function finishImage() {
  const image = preloader()
  Object.defineProperty(image, 'naturalWidth', { value: 900 })
  image.dispatchEvent(new Event('load'))
  await paint()
}

beforeEach(() => {
  vi.useFakeTimers()
  open = ref(false)
  gallery = ref(images)
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () => h(ImageLightbox, {
      modelValue: open.value,
      images: gallery.value,
      'onUpdate:modelValue': value => { open.value = value }
    })
  })
  app.config.globalProperties.$t = key => key
  app.mount(host)
})

afterEach(() => {
  app.unmount()
  host.remove()
  vi.useRealTimers()
})

it('opens the compressed preview and reuses it when reopening', async () => {
  expect(requestedImage()).toBeUndefined()
  open.value = true
  await paint()
  expect(fallback()).toBe(images[0].thumbnail_url)
  expect(requestedImage()).toBe(images[0].preview_url)
  expect(status()).toBe('conversation.imagePreviewLoading')

  await finishImage()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(fallback()).toBeUndefined()
  expect(status()).toBeUndefined()
  expect(document.querySelector('.vel-img')?.getAttribute('src')).toBe(images[0].preview_url)

  open.value = false
  await paint()
  expect(requestedImage()).toBeUndefined()
  open.value = true
  await paint()
  expect(requestedImage()).toBe(images[0].preview_url)
  expect(fallback()).toBe(images[0].preview_url)
  expect(status()).toBeUndefined()
})

it('holds the thumbnail on preview failure and only retries the same preview', async () => {
  open.value = true
  await paint()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(status()).toBe('conversation.imagePreviewTimeout')
  expect(fallback()).toBe(images[0].thumbnail_url)

  const previous = preloader()
  retryButton().click()
  await paint()
  expect(preloader()).not.toBe(previous)
  expect(requestedImage()).toBe(images[0].preview_url)
  preloader().dispatchEvent(new Event('error'))
  await nextTick()
  expect(status()).toBe('conversation.imagePreviewError')
  expect(fallback()).toBe(images[0].thumbnail_url)
})

it('loads the original only on request and keeps the sharp preview through retry', async () => {
  open.value = true
  await paint()
  await finishImage()
  originalButton().click()
  await paint()
  expect(requestedImage()).toBe(images[0].url)
  expect(fallback()).toBe(images[0].preview_url)
  expect(status()).toBe('conversation.imageOriginalLoading')

  await vi.advanceTimersByTimeAsync(12_000)
  expect(status()).toBe('conversation.imageOriginalTimeout')
  preloader().dispatchEvent(new Event('error'))
  await nextTick()
  expect(status()).toBe('conversation.imageOriginalError')
  expect(fallback()).toBe(images[0].preview_url)

  retryButton().click()
  await paint()
  expect(requestedImage()).toBe(images[0].url)
  await finishImage()
  expect(fallback()).toBeUndefined()
  expect(document.querySelector('.vel-img')?.getAttribute('src')).toBe(images[0].url)

  originalButton().click()
  await paint()
  expect(requestedImage()).toBe(images[0].preview_url)
})

it('resets original mode and the load timeout when switching slides', async () => {
  open.value = true
  await paint()
  originalButton().click()
  await paint()
  expect(requestedImage()).toBe(images[0].url)
  await vi.advanceTimersByTimeAsync(6_000)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  await paint()
  expect(requestedImage()).toBe(images[1].preview_url)
  expect(fallback()).toBe(images[1].thumbnail_url)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(status()).toBe('conversation.imagePreviewLoading')

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  await paint()
  expect(requestedImage()).toBe(images[0].preview_url)
})

it('uses a thumbnail for older attachments and asks before opening an image with no preview', async () => {
  gallery.value = [
    { ...images[0], preview_url: '' },
    { ...images[1], preview_url: '', thumbnail_url: '' }
  ]
  open.value = true
  await paint()
  expect(requestedImage()).toBe(images[0].thumbnail_url)

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  await paint()
  expect(requestedImage()).toMatch(/^data:image\//)
  expect(status()).toBe('conversation.imagePreviewUnavailable')
  expect(retryButton()).toBeNull()
  originalButton().click()
  await paint()
  expect(requestedImage()).toBe(images[1].url)

  open.value = false
  await paint()
  open.value = true
  await paint()
  expect(requestedImage()).toBe(images[0].thumbnail_url)
})
