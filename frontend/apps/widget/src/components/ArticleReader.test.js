// @vitest-environment jsdom
/* global jsdom */
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import ArticleReader from './ArticleReader.vue'

const originalParent = Object.getOwnPropertyDescriptor(window, 'parent')
const originalURL = window.location.href
const widgetOrigin = 'https://support.example.test'
const appOrigin = 'https://app.example.test'
const external = 'https://downloads.example.test/get?os=mac&next=%2Faccount#install'
let app, host

function mountReader({
  ua = 'OPWIN/1.6.3', integration = 'lite', baseUrl = widgetOrigin + '/hc/docs', parentOrigin = appOrigin
} = {}) {
  const params = new URLSearchParams({ integration, parent_origin: parentOrigin })
  jsdom.reconfigure({ url: widgetOrigin + '/widget?' + params })
  const parent = { postMessage: vi.fn() }
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua)
  host = document.body.appendChild(document.createElement('div'))
  app = createApp(ArticleReader, { baseUrl, article: { slug: 'install', locale: 'zh-CN', title: 'Install' } })
  app.config.globalProperties.$t = key => key
  app.use(createPinia())
  app.mount(host)
  const frame = host.querySelector('iframe').contentWindow
  const articleOrigin = new URL(baseUrl).origin
  const toArticle = vi.spyOn(frame, 'postMessage').mockImplementation(() => {})
  const receive = (type, { origin = articleOrigin, source = frame, url = external } = {}) => {
    const data = { source: 'libredesk-hc-embed', type }
    if (type === 'open-url') data.url = url
    const event = new MessageEvent('message', { origin, data })
    Object.defineProperty(event, 'source', { value: source })
    window.dispatchEvent(event)
  }
  return { toArticle, toApp: parent.postMessage, receive, articleOrigin }
}

afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'parent', originalParent)
  jsdom.reconfigure({ url: originalURL })
})

it.each([
  ['OPAND/1.6.3', 'lite', widgetOrigin + '/hc/docs'],
  ['OPWIN/1.6.3', 'support-sync', 'https://help.example.test'],
  ['OPMAC/1.6.5', 'support-sync', widgetOrigin + '/hc/docs']
])('routes article links through %s without requiring image preview support', (ua, integration, baseUrl) => {
  const { receive, toArticle, toApp, articleOrigin } = mountReader({ ua, integration, baseUrl })
  receive('loaded')
  expect(toArticle).toHaveBeenCalledExactlyOnceWith({ source: 'libredesk-widget', type: 'app-links' }, articleOrigin)
  receive('open-url')
  expect(toApp).toHaveBeenCalledExactlyOnceWith({ type: 'OPNANA_OPEN_URL', url: external }, appOrigin)
})

it('ignores other windows, other origins and unsafe article URLs', () => {
  const { receive, toArticle, toApp } = mountReader()
  const untrusted = [{ source: window }, { origin: 'https://other.example.test' }]
  for (const options of untrusted) receive('loaded', options)
  expect(toArticle).not.toHaveBeenCalled()
  receive('open-url')
  expect(toApp).not.toHaveBeenCalled()
  receive('loaded')
  for (const options of untrusted) receive('open-url', options)
  for (const url of ['javascript:void(0)', 'data:text/plain,ignored', 'https://user@example.test/', 'not a URL',
    'https://example.test/' + 'a'.repeat(8192), null]) {
    receive('open-url', { url })
  }
  expect(toApp).not.toHaveBeenCalled()
})

it.each([
  { ua: 'Mozilla/5.0' },
  { integration: 'other' },
  { parentOrigin: 'http://app.example.test' },
  { parentOrigin: appOrigin + '/path' }
])('loads articles without enabling the App bridge for %o', async options => {
  const { receive, toArticle, toApp } = mountReader(options)
  receive('loaded')
  await nextTick()
  expect(host.querySelector('[role="status"]')).toBeNull()
  receive('open-url')
  expect(toArticle).not.toHaveBeenCalled()
  expect(toApp).not.toHaveBeenCalled()
})
