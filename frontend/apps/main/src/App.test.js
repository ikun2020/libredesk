// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import mitt from 'mitt'
import { toast } from 'vue-sonner'
import App from './App.vue'
import { EMITTER_EVENTS } from './constants/emitterEvents'
import { useAppSettingsStore } from './stores/appSettings'

vi.mock('./websocket', () => ({ initWS: vi.fn() }))
vi.mock('./composables/useVisualViewportHeight', () => ({ useVisualViewportHeight: vi.fn() }))

const emitter = mitt()
const timeout = '等待服务器响应超时。'
let app

async function mountDesk () {
  const pinia = createPinia()
  useAppSettingsStore(pinia).setSettings({ 'app.version': 'test' })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'inbox', component: { render: () => null } }]
  })
  await router.push('/')
  app = createApp({ ...App, render: () => null })
  app.config.globalProperties.emitter = emitter
  app.use(pinia).use(router).use(createI18n({
    legacy: false,
    locale: 'zh-CN',
    messages: { 'zh-CN': { 'http.offline': '离线', 'http.timeout': timeout, 'http.noResponse': '无响应' } }
  }))
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  app.mount(document.createElement('div'))
}

afterEach(() => {
  app?.unmount()
  emitter.all.clear()
  vi.restoreAllMocks()
})

it('removes dashboard listeners on logout and reuses one toast per connectivity error after login', async () => {
  const error = vi.spyOn(toast, 'error')
  const notify = description => emitter.emit(EMITTER_EVENTS.SHOW_TOAST, { variant: 'destructive', description })
  await mountDesk()
  app.unmount()
  app = null
  notify(timeout)
  expect(error).not.toHaveBeenCalled()

  await mountDesk()
  notify(timeout)
  notify(timeout)
  notify('Permission denied')
  expect(error.mock.calls).toEqual([
    [timeout, { id: 'http.timeout' }],
    [timeout, { id: 'http.timeout' }],
    ['Permission denied', undefined]
  ])
})
