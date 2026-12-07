// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { imagePreviewCacheKey } from '@widget/utils/imagePreviewCache.js'
import MessageAttachment from './MessageAttachment.vue'

let app, host, restoreParent

const viewer = () => document.body.querySelector('.image-lightbox-host')
const viewerSrc = () => viewer()?.querySelector('.vel-modal img')?.getAttribute('src')

function mount(attachments, cache) {
  host = document.body.appendChild(document.createElement('div'))
  app = createApp(MessageAttachment, { attachments })
  if (cache) app.provide(imagePreviewCacheKey, cache)
  app.config.globalProperties.$t = key => key
  app.mount(host)
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  restoreParent?.()
  app = host = restoreParent = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('opens the selected compressed preview inside the widget', async () => {
  mount([
    { uuid: 'file', name: 'notes.txt', content_type: 'text/plain', url: '/uploads/file' },
    { uuid: 'first', name: 'First', content_type: 'image/jpeg', url: '/uploads/first', preview_url: '/preview/first', thumbnail_url: '/thumb/first' },
    { uuid: 'second', name: 'Second', content_type: 'image/png', url: '/uploads/second', preview_url: '/preview/second', thumbnail_url: '/thumb/second' }
  ])
  expect([...host.querySelectorAll('img')].map(image => image.getAttribute('src')))
    .toEqual(['/thumb/first', '/thumb/second'])
  expect(viewer()).toBeNull()

  host.querySelector('[aria-label="Second"]').click()
  await vi.waitFor(() => {
    expect(viewerSrc()).toBe('/preview/second')
  }, { timeout: 5000 })
  expect(document.querySelector('img[src="/uploads/second"]')).toBeNull()
})

it('keeps a broken or missing thumbnail clickable without loading the original', async () => {
  mount([
    { uuid: 'missing', name: 'Missing', content_type: 'image/png', url: '/uploads/missing' },
    { uuid: 'broken', name: 'Broken', content_type: 'image/png', url: '/uploads/broken', thumbnail_url: '/thumb/broken', preview_url: '/preview/broken' }
  ])
  expect(host.querySelector('[aria-label="Missing"] img')).toBeNull()
  const broken = host.querySelector('[aria-label="Broken"]')
  broken.querySelector('img').dispatchEvent(new Event('error'))
  await nextTick()
  expect(broken.querySelector('img')).toBeNull()
  broken.click()
  await vi.waitFor(() => {
    expect(viewerSrc()).toBe('/preview/broken')
  }, { timeout: 5000 })
  expect(document.querySelector('img[src="/uploads/broken"], img[src="/thumb/broken"]')).toBeNull()
})

function mountEmbedded({ supportsPageViewer = true, appUA, appImagePreview = false, imageOverrides = {}, cache } = {}) {
  const originalParent = Object.getOwnPropertyDescriptor(window, 'parent')
  const originalLocation = window.location.href
  const sibling = { postMessage: vi.fn() }
  const parent = { frames: [window, sibling], postMessage: vi.fn() }
  const parentOrigin = 'https://panel.example.test'
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  const params = new URLSearchParams({ parent_origin: parentOrigin })
  if (supportsPageViewer) params.set('image_viewer', '1')
  if (appImagePreview) params.set('opnana_image_preview', '1')
  if (appUA) {
    jsdom.reconfigure({ url: 'https://support.example.test/' })
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(appUA)
    params.set('integration', 'support-sync')
  }
  window.history.replaceState(null, '', `/widget?${params}`)
  restoreParent = () => {
    Object.defineProperty(window, 'parent', originalParent)
    if (appUA) jsdom.reconfigure({ url: originalLocation })
    window.history.replaceState(null, '', originalLocation)
  }
  const image = { name: 'Image', url: '/uploads/image?sig=example', preview_url: '/preview/image', thumbnail_url: '/thumb/image', ...imageOverrides }
  mount([{ ...image, uuid: 'image', content_type: 'image/png' }], cache)
  const attachment = host.querySelector('button')
  attachment.click()
  const id = parent.postMessage.mock.calls[0]?.[0].id

  const receive = (type, { source = parent, origin = parentOrigin, requestId = id, viewerId } = {}) => {
    const event = new MessageEvent('message', { origin, data: { type, id: requestId, index: 1, viewerId } })
    Object.defineProperty(event, 'source', { value: source })
    window.dispatchEvent(event)
  }

  return { parent, parentOrigin, sibling, image, id, attachment, receive }
}

it('sends signed attachment URLs directly to the separate viewer and restores focus on close', () => {
  const { parent, parentOrigin, sibling, image, id, attachment, receive } = mountEmbedded()
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'OPEN_WIDGET_IMAGE_VIEWER', id }, parentOrigin)

  receive('WIDGET_IMAGE_VIEWER_TARGET', { source: sibling })
  receive('WIDGET_IMAGE_VIEWER_TARGET', { origin: 'https://different.example.test' })
  receive('WIDGET_IMAGE_VIEWER_TARGET', { requestId: 'other' })
  expect(sibling.postMessage).not.toHaveBeenCalled()

  receive('WIDGET_IMAGE_VIEWER_TARGET')
  expect(sibling.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'RENDER_WIDGET_IMAGE_VIEWER', id, startIndex: 0, images: [image]
  }, window.location.origin)
  receive('WIDGET_IMAGE_VIEWER_SHOWN')
  receive('WIDGET_IMAGE_VIEWER_CLOSED')
  expect(document.activeElement).toBe(attachment)
  expect(viewer()).toBeNull()
  expect(parent.postMessage).toHaveBeenCalledTimes(1)
})

it('opens the in-chat preview immediately with older embedding scripts', async () => {
  const { parent } = mountEmbedded({ supportsPageViewer: false })
  expect(parent.postMessage).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(viewerSrc()).toBe('/preview/image'), { timeout: 5000 })
})

it('uses the prewarmed frame nonce without sending an attachment to the host', () => {
  const { parent, parentOrigin, sibling, image, id, receive } = mountEmbedded()
  receive('WIDGET_IMAGE_VIEWER_TARGET', { viewerId: 'invalid/id' })
  expect(sibling.postMessage).not.toHaveBeenCalled()
  receive('WIDGET_IMAGE_VIEWER_TARGET', { viewerId: 'warm-viewer-id' })
  expect(sibling.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'RENDER_WIDGET_IMAGE_VIEWER', id: 'warm-viewer-id', startIndex: 0, images: [image]
  }, window.location.origin)
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'OPEN_WIDGET_IMAGE_VIEWER', id }, parentOrigin)
})

it('accepts cached previews only from the authorized viewer for the attachment', () => {
  const blob = new Blob(['preview'], { type: 'image/webp' })
  const cache = { generation: 0, get: vi.fn(() => blob), add: vi.fn(), remove: vi.fn() }
  const { parent, sibling, image, receive } = mountEmbedded({ cache })
  receive('WIDGET_IMAGE_VIEWER_TARGET', { viewerId: 'warm-viewer-id' })
  expect(sibling.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'RENDER_WIDGET_IMAGE_VIEWER', id: 'warm-viewer-id', startIndex: 0, cachePreviews: true,
    images: [{ ...image, preview_blob: blob }]
  }, window.location.origin)

  const url = new URL(image.preview_url, window.location.href).href
  function sendPreview(source, id, receivedUrl) {
    const event = new MessageEvent('message', {
      origin: window.location.origin,
      data: { type: 'WIDGET_IMAGE_VIEWER_PREVIEW_CACHED', id, url: receivedUrl, blob }
    })
    Object.defineProperty(event, 'source', { value: source })
    window.dispatchEvent(event)
  }
  sendPreview(parent, 'warm-viewer-id', url)
  sendPreview(sibling, 'wrong-id', url)
  sendPreview(sibling, 'warm-viewer-id', new URL('/unrelated', window.location.href).href)
  expect(cache.add).not.toHaveBeenCalled()
  sendPreview(sibling, 'warm-viewer-id', url)
  expect(cache.add).toHaveBeenCalledExactlyOnceWith(url, blob)
  cache.generation++
  sendPreview(sibling, 'warm-viewer-id', url)
  expect(cache.add).toHaveBeenCalledTimes(1)
})

it('falls back to the in-chat preview when the separate viewer cannot load', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { parent, parentOrigin, id } = mountEmbedded()
  vi.advanceTimersByTime(3000)
  vi.useRealTimers()

  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'CLOSE_WIDGET_IMAGE_VIEWER', id }, parentOrigin)
  await vi.waitFor(() => expect(viewerSrc()).toBe('/preview/image'), { timeout: 5000 })
})

it.each(['OPWIN/1.6.3', 'OPAND/1.6.3', 'OPMAC/1.6.3'])('uses the existing native image viewer for %s', (appUA) => {
  const { parent, parentOrigin, image } = mountEmbedded({ supportsPageViewer: false, appUA })
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'OPNANA_IMAGE', url: new URL(image.preview_url, window.location.href).href
  }, parentOrigin)
  expect(viewer()).toBeNull()

  host.querySelectorAll('button')[1].click()
  expect(parent.postMessage).toHaveBeenLastCalledWith({
    type: 'OPNANA_IMAGE', url: new URL(image.url, window.location.href).href
  }, parentOrigin)
})

it('provides the original inside the new native preview without rendering or loading it in chat', () => {
  const { parent, parentOrigin, image } = mountEmbedded({
    supportsPageViewer: false, appUA: 'OPAND/1.6.5', appImagePreview: true
  })
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(host.querySelectorAll('img')).toHaveLength(1)
  expect(host.querySelector('img').getAttribute('src')).toBe(image.thumbnail_url)
  expect(viewer()).toBeNull()
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'OPNANA_IMAGE',
    url: new URL(image.preview_url, window.location.href).href,
    originalUrl: new URL(image.url, window.location.href).href,
    originalLabel: 'conversation.viewOriginalImage'
  }, parentOrigin)
})

it.each([
  'https://media.example.test/image',
  'https://account@support.example.test/uploads/image',
  'http://support.example.test/uploads/image',
  'https://support.example.test/preview/image'
])('does not send a second URL for an ineligible original %s', (url) => {
  const { parent, parentOrigin, image } = mountEmbedded({
    supportsPageViewer: false, appUA: 'OPWIN/1.6.5', appImagePreview: true, imageOverrides: { url }
  })
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'OPNANA_IMAGE', url: new URL(image.preview_url, window.location.href).href
  }, parentOrigin)
})

it('keeps the standard page viewer when its embedding passes the App capability flag', () => {
  const { parent, parentOrigin, id } = mountEmbedded({ appUA: 'OPMAC/1.6.5', appImagePreview: true })
  expect(host.querySelectorAll('button')).toHaveLength(1)
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'OPEN_WIDGET_IMAGE_VIEWER', id }, parentOrigin)
})

it('keeps third-party image URLs inside the chat instead of forwarding them to the app host', async () => {
  const { parent, image } = mountEmbedded({
    supportsPageViewer: false, appUA: 'OPWIN/1.6.3', imageOverrides: { preview_url: 'https://media.example.test/image' }
  })
  expect(parent.postMessage).not.toHaveBeenCalled()
  expect(host.querySelectorAll('button')).toHaveLength(1)
  await vi.waitFor(() => expect(viewerSrc()).toBe(image.preview_url))
})
