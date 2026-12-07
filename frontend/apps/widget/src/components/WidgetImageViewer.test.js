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
  peer = {}
  parent = { frames: [{}, peer], postMessage: vi.fn() }
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  Object.defineProperty(window, 'parent', parentDescriptor)
  window.history.replaceState({}, '', location)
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
