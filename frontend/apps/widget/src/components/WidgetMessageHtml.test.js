// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import WidgetMessageHtml from './WidgetMessageHtml.vue'

let app, host

function mount(html, attachments = []) {
  host = document.body.appendChild(document.createElement('div'))
  app = createApp(WidgetMessageHtml, { html, attachments })
  app.use(createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: { conversation: { imagePreviewError: 'Image could not be loaded' } } }
  }))
  app.mount(host)
}

afterEach(() => {
  app.unmount()
  host.remove()
})

it('renders signed relative images and replaces a failed source with visible feedback', () => {
  const path = '/uploads/image?sig=example&exp=9999999999'
  mount(`<p>Here is the image</p><img src="${path}">`)
  const image = host.querySelector('img')
  expect(image.src).toBe(new URL(path, window.location.origin).href)
  expect(image.dataset.widgetImageReady).toBeUndefined()
  image.dispatchEvent(new Event('load'))
  expect(image.dataset.widgetImageReady).toBe('true')
  image.dispatchEvent(new Event('error'))
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).toContain('Image could not be loaded')
  expect(host.textContent).toContain('Here is the image')
})

it('uses the attachment card for a duplicate inline image and labels unresolved CIDs', () => {
  const image = { url: '/uploads/attached', content_id: 'ldsk-attached', content_type: 'image/png' }
  mount('<img src="/uploads/attached"><img src="cid:ldsk-attached"><img src="cid:ldsk-missing">', [image])
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).toBe('Image could not be loaded')
})
