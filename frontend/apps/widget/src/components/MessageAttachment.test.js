// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import MessageAttachment from './MessageAttachment.vue'

let app, host

const viewer = () => document.body.querySelector('.image-lightbox-host')
const viewerSrc = () => viewer()?.querySelector('.vel-modal img')?.getAttribute('src')

function mount(attachments) {
  host = document.body.appendChild(document.createElement('div'))
  app = createApp(MessageAttachment, { attachments })
  app.config.globalProperties.$t = key => key
  app.mount(host)
}

afterEach(() => {
  app?.unmount()
  host?.remove()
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

it('asks the embedding page to expand and restore the same window', async () => {
  const originalParent = Object.getOwnPropertyDescriptor(window, 'parent')
  const originalLocation = window.location.href
  const parent = { postMessage: vi.fn() }
  const parentOrigin = 'https://panel.example.test'
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  window.history.replaceState(null, '', '/widget?parent_origin=https%3A%2F%2Fpanel.example.test')
  try {
    mount([{
      uuid: 'image', name: 'Image', content_type: 'image/png', url: '/uploads/image',
      preview_url: '/preview/image', thumbnail_url: '/thumb/image'
    }])
    const attachment = host.querySelector('button')
    attachment.click()
    await vi.waitFor(() => {
      expect(parent.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_IMAGE_VIEWER', open: true }, parentOrigin)
    }, { timeout: 5000 })

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'WIDGET_IMAGE_VIEWER', open: false }, parentOrigin)
    expect(viewer()).toBeNull()

    attachment.click()
    await vi.waitFor(() => expect(viewerSrc()).toBe('/preview/image'))
    app.unmount()
    app = null
    expect(parent.postMessage.mock.calls.map(([event]) => event.open)).toEqual([true, false, true, false])
  } finally {
    Object.defineProperty(window, 'parent', originalParent)
    window.history.replaceState(null, '', originalLocation)
  }
})
