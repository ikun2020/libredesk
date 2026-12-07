// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import WidgetImageViewer from './WidgetImageViewer.vue'

const parentOrigin = 'https://shop.example.test'
const id = 'request-123'
const images = ['first', 'second'].map(name => ({
  name,
  url: `/uploads/${name}?sig=original`,
  preview_url: `/uploads/${name}?sig=original&preview=2`,
  thumbnail_url: `/uploads/thumb_${name}?sig=original`
}))
const render = { type: 'RENDER_WIDGET_IMAGE_VIEWER', id, images, startIndex: 1 }
const input = new URLSearchParams({ viewer_id: id, parent_origin: parentOrigin, source_frame: '1' })

let app, host, peer, parent, location, parentDescriptor

const viewerSource = () => document.querySelector('.vel-modal img')?.getAttribute('src')

function mockPreviewEnvironment() {
  const blob = new Blob(['preview bytes'], { type: 'image/webp' })
  const response = { ok: true, headers: new Headers(), blob: () => Promise.resolve(blob) }
  const fetch = vi.fn().mockResolvedValue(response)
  const decode = vi.fn().mockResolvedValue()
  const objectURL = `blob:${window.location.origin}/preview-test`
  const create = vi.fn().mockReturnValue(objectURL)
  const revoke = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('Image', class { decode() { return decode() } })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  return { blob, fetch, decode, objectURL, create, revoke }
}

function mount(params = input) {
  window.history.replaceState({}, '', `/widget?${params}`)
  host = document.body.appendChild(document.createElement('div'))
  app = createApp(WidgetImageViewer)
  app.config.globalProperties.$t = key => key
  app.mount(host)
}

function deliver(data = render, source = peer, origin = window.location.origin) {
  const event = new MessageEvent('message', { data, origin })
  Object.defineProperty(event, 'source', { value: source })
  window.dispatchEvent(event)
}

beforeEach(() => {
  location = window.location.href
  parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent')
  peer = { postMessage: vi.fn() }
  parent = { frames: [{}, peer], postMessage: vi.fn() }
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  Object.defineProperty(window, 'parent', parentDescriptor)
  window.history.replaceState({}, '', location)
  vi.unstubAllGlobals()
})

it('downloads only the selected compressed preview and reports its decoded bytes to the chat frame', async () => {
  const { blob, fetch, objectURL, revoke } = mockPreviewEnvironment()
  mount()
  deliver({ ...render, cachePreviews: true })
  const source = new URL(images[1].preview_url, window.location.href).href

  await vi.waitFor(() => expect(viewerSource()).toBe(objectURL))
  expect(fetch).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({
    mode: 'same-origin', credentials: 'omit', redirect: 'error'
  }))
  expect(peer.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'WIDGET_IMAGE_VIEWER_PREVIEW_CACHED', id, url: source, blob
  }, window.location.origin)
  expect(parent.postMessage.mock.calls.map(([data]) => data.type)).toEqual([
    'WIDGET_IMAGE_VIEWER_READY', 'WIDGET_IMAGE_VIEWER_SHOWN'
  ])

  document.querySelector('.image-lightbox-original').click()
  await vi.waitFor(() => expect(viewerSource()).toBe(images[1].url))
  expect(fetch).toHaveBeenCalledTimes(1)

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(revoke).toHaveBeenCalledExactlyOnceWith(objectURL)
})

it('uses an existing cached preview immediately without requesting it or exposing it to the host', async () => {
  const { blob, fetch, create, objectURL, revoke } = mockPreviewEnvironment()
  mount()
  deliver({ ...render, cachePreviews: true, images: [images[0], { ...images[1], preview_blob: blob }] })

  await vi.waitFor(() => expect(viewerSource()).toBe(objectURL))
  expect(fetch).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledExactlyOnceWith(blob)
  expect(peer.postMessage).not.toHaveBeenCalled()

  document.querySelector('.vel-modal img').dispatchEvent(new Event('error'))
  await vi.waitFor(() => expect(viewerSource()).toBe(new URL(images[1].preview_url, window.location.href).href))
  expect(revoke).toHaveBeenCalledExactlyOnceWith(objectURL)
})

it('falls back to the regular compressed URL if the downloaded image cannot be decoded', async () => {
  const { fetch, decode, objectURL, revoke } = mockPreviewEnvironment()
  decode.mockRejectedValueOnce(new Error('invalid image'))
  mount()
  deliver({ ...render, cachePreviews: true })

  await vi.waitFor(() => expect(viewerSource()).toBe(new URL(images[1].preview_url, window.location.href).href))
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(revoke).toHaveBeenCalledExactlyOnceWith(objectURL)
  expect(peer.postMessage).not.toHaveBeenCalled()
})

it('keeps the selected thumbnail visible while loading and cancels that request when changing slides', async () => {
  const { blob, fetch, objectURL } = mockPreviewEnvironment()
  fetch.mockImplementationOnce((_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  mount()
  deliver({ ...render, cachePreviews: true })

  await vi.waitFor(() => expect(document.querySelector('.image-lightbox-preview img')?.getAttribute('src'))
    .toBe(images[1].thumbnail_url))
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(peer.postMessage).not.toHaveBeenCalled()

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  await vi.waitFor(() => expect(viewerSource()).toBe(objectURL))
  const [[, { signal }], [firstSource]] = fetch.mock.calls
  expect(signal.aborted).toBe(true)
  expect(firstSource).toBe(new URL(images[0].preview_url, window.location.href).href)
  expect(peer.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: 'WIDGET_IMAGE_VIEWER_PREVIEW_CACHED', id, url: firstSource, blob
  }, window.location.origin)
})

it('accepts a gallery only from the chat frame on the widget origin for this request', async () => {
  mount()
  expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_IMAGE_VIEWER_READY', id }, parentOrigin)

  deliver(render, parent)
  deliver(render, parent.frames[0])
  deliver(render, peer, parentOrigin)
  deliver({ ...render, id: 'another-request' })
  deliver({ ...render, startIndex: 2 })
  deliver({ ...render, startIndex: 0, images: [{ url: 'javascript:void(0)' }] })
  await nextTick()
  expect(document.querySelector('.image-lightbox-host')).toBeNull()
  expect(parent.postMessage).toHaveBeenCalledTimes(1)

  deliver()
  await vi.waitFor(() => expect(document.querySelector('.vel-modal img')?.getAttribute('src'))
    .toBe(images[1].preview_url))
  expect(document.querySelector(`img[src="${images[1].url}"]`)).toBeNull()
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'WIDGET_IMAGE_VIEWER_SHOWN', id }, parentOrigin)

  document.querySelector('.image-lightbox-original').click()
  await vi.waitFor(() => expect(document.querySelector('.vel-modal img')?.getAttribute('src'))
    .toBe(images[1].url))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(document.querySelector('.image-lightbox-host')).toBeNull()
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'CLOSE_WIDGET_IMAGE_VIEWER', id }, parentOrigin)
})

it.each([
  { parent_origin: '*' },
  { source_frame: '3' }
])('rejects invalid viewer frame parameters %o', (invalid) => {
  const params = new URLSearchParams(input)
  for (const [key, value] of Object.entries(invalid)) params.set(key, value)
  mount(params)
  expect(parent.postMessage).not.toHaveBeenCalled()
  expect(document.documentElement.classList.contains('widget-image-viewer-page')).toBe(false)
})
