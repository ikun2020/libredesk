// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { api, settings, router, app, updatePageTitle, initI18n } = vi.hoisted(() => ({
  api: { getConfig: vi.fn(), getLanguage: vi.fn() },
  settings: { fetchSettings: vi.fn(), setPublicConfig: vi.fn() },
  router: { isReady: vi.fn(), currentRoute: { value: { name: 'inbox' } } },
  app: { use: vi.fn(), mount: vi.fn(), config: { globalProperties: {} } },
  updatePageTitle: vi.fn(),
  initI18n: vi.fn()
}))

vi.mock('./api', () => ({ default: api }))
vi.mock('./api/inbox-list', () => ({ discardInitialInbox: vi.fn(), startInitialInbox: vi.fn() }))
vi.mock('./stores/appSettings', () => ({ useAppSettingsStore: () => settings }))
vi.mock('./router', () => ({ default: router, updatePageTitle }))
vi.mock('./Root.vue', () => ({ default: {} }))
vi.mock('vue', () => ({ createApp: () => app }))
vi.mock('pinia', () => ({ createPinia: () => ({}) }))
vi.mock('./i18n', () => ({ initI18n }))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  document.body.innerHTML = '<div id="app-startup"></div><div id="app"></div>'
  api.getConfig.mockResolvedValue({ data: { data: { 'app.lang': 'zh-CN' } } })
  api.getLanguage.mockResolvedValue({ data: {} })
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('loads the first route alongside the public config without fetching private settings on the login page', async () => {
  const publicConfig = Promise.withResolvers()
  const initialRoute = Promise.withResolvers()
  api.getConfig.mockReturnValue(publicConfig.promise)
  router.isReady.mockReturnValue(initialRoute.promise)

  await import('./main.js')
  expect(settings.fetchSettings).not.toHaveBeenCalled()
  expect(api.getConfig).toHaveBeenCalledWith({ include_language: true })
  expect(router.isReady).toHaveBeenCalled()
  expect(app.mount).not.toHaveBeenCalled()
  expect(document.getElementById('app-startup')).not.toBeNull()

  const messages = { welcome: '你好' }
  publicConfig.resolve({ data: { data: { 'app.lang': 'zh-CN', 'app.lang_messages': messages } } })
  await vi.waitFor(() => expect(initI18n).toHaveBeenCalledWith(expect.objectContaining({
    locale: 'zh-CN', messages: { 'zh-CN': messages }
  })))
  expect(settings.setPublicConfig).toHaveBeenCalledWith({ 'app.lang': 'zh-CN' })
  expect(api.getLanguage).not.toHaveBeenCalled()
  expect(app.mount).not.toHaveBeenCalled()
  expect(document.getElementById('app-startup')).not.toBeNull()

  initialRoute.resolve()
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledWith('#app'))
  expect(updatePageTitle).toHaveBeenCalledWith(router.currentRoute.value)
  expect(document.getElementById('app-startup')).toBeNull()
})

async function rememberLocale () {
  const publicSettings = {
    'app.lang': 'zh-CN',
    'app.lang_messages': { welcome: '你好' },
    'app.sso_providers': [{ client_id: 'login-client-id' }]
  }
  api.getConfig.mockResolvedValueOnce({ data: { data: publicSettings } })
  await import('./main.js')
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledOnce())
  expect(JSON.parse(localStorage.getItem('libredesk:startup-locale'))).toEqual({
    lang: 'zh-CN', messages: { welcome: '你好' }, build: expect.any(String), expires: expect.any(Number)
  })
  vi.resetModules()
  vi.clearAllMocks()
}

it('requests only fresh settings while the matching public language pack is valid', async () => {
  await rememberLocale()
  const before = localStorage.getItem('libredesk:startup-locale')
  window.history.replaceState({}, '', '/inboxes/assigned')
  initI18n.mockReturnValue({ global: { setLocaleMessage: vi.fn(), locale: { value: 'zh-CN' } } })
  await import('./main.js')
  await vi.waitFor(() => expect(settings.setPublicConfig).toHaveBeenCalledOnce())
  expect(api.getConfig).toHaveBeenCalledWith({ include_language: false })
  expect(api.getLanguage).not.toHaveBeenCalled()
  expect(localStorage.getItem('libredesk:startup-locale')).toBe(before)
})

it('mounts the inbox with only the previous public language pack while fresh config is pending', async () => {
  await rememberLocale()
  window.history.replaceState({}, '', '/inboxes/assigned')
  const refresh = Promise.withResolvers()
  api.getConfig.mockReturnValueOnce(refresh.promise)
  const global = { setLocaleMessage: vi.fn(), locale: { value: 'zh-CN' } }
  initI18n.mockReturnValue({ global })

  await import('./main.js')
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledOnce())
  expect(settings.setPublicConfig).not.toHaveBeenCalled()
  expect(initI18n).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locale: 'zh-CN' }))

  refresh.resolve({ data: { data: { 'app.lang': 'en-US', 'app.lang_messages': { welcome: 'Hello' } } } })
  await vi.waitFor(() => expect(global.setLocaleMessage).toHaveBeenCalledWith('en-US', { welcome: 'Hello' }))
  expect(global.locale.value).toBe('en-US')
})

it('allows the inbox to request live conversations even if the background locale refresh fails', async () => {
  await rememberLocale()
  window.history.replaceState({}, '', '/inboxes/assigned')
  api.getConfig.mockRejectedValueOnce(new Error('offline'))
  initI18n.mockReturnValue({ global: { locale: { value: 'zh-CN' } } })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await import('./main.js')
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledOnce())
  expect(warn).toHaveBeenCalledOnce()
  expect(settings.setPublicConfig).not.toHaveBeenCalled()
})

it.each(['login', 'expired', 'different build'])('waits for fresh config on %s startup', async state => {
  await rememberLocale()
  if (state !== 'login') {
    window.history.replaceState({}, '', '/inboxes/assigned')
    const key = 'libredesk:startup-locale'
    const saved = JSON.parse(localStorage.getItem(key))
    if (state === 'expired') saved.expires = Date.now() - 1
    else saved.build = 'old-entry.js'
    localStorage.setItem(key, JSON.stringify(saved))
  }
  const refresh = Promise.withResolvers()
  api.getConfig.mockReturnValueOnce(refresh.promise)
  await import('./main.js')
  expect(app.mount).not.toHaveBeenCalled()
  refresh.resolve({ data: { data: { 'app.lang': 'en-US', 'app.lang_messages': {} } } })
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledOnce())
  expect(initI18n).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locale: 'en-US' }))
})

it('requests the language separately when the public config has no translations', async () => {
  const messages = { welcome: '你好' }
  api.getLanguage.mockResolvedValueOnce({ data: messages })
  await import('./main.js')
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledWith('#app'))
  expect(api.getLanguage).toHaveBeenCalledExactlyOnceWith('zh-CN')
  expect(initI18n).toHaveBeenCalledWith(expect.objectContaining({ messages: { 'zh-CN': messages } }))
})

it.each(['configuration', 'route'])('shows a retry state when the initial %s fails', async (step) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const error = new Error('offline')
  if (step === 'configuration') {
    api.getConfig.mockRejectedValue(error)
  } else {
    router.isReady.mockRejectedValue(error)
  }

  await import('./main.js')
  await vi.waitFor(() => expect(document.getElementById('app-startup').hasAttribute('data-startup-error')).toBe(true))
  expect(app.mount).not.toHaveBeenCalled()
})
