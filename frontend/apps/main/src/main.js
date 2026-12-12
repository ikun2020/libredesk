import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { initI18n } from './i18n'
import { useAppSettingsStore } from './stores/appSettings'
import router, { updatePageTitle } from './router'
import mitt from 'mitt'
import api from './api'
import { discardInitialInbox, startInitialInbox } from './api/inbox-list'
import '@shared-ui/assets/styles/main.scss'
import '@shared-ui/utils/string.js'
import Root from './Root.vue'

const setFavicon = (url) => {
  let link = document.createElement("link")
  link.rel = "icon"
  document.head.appendChild(link)
  link.href = url
}

const localeCacheKey = 'libredesk:startup-locale'
const localeCacheLifetime = 24 * 60 * 60 * 1000

function readInboxLocale () {
  if (!window.location.pathname.startsWith('/inboxes/')) return null
  try {
    const cached = JSON.parse(localStorage.getItem(localeCacheKey))
    if (cached?.build === import.meta.url && cached.expires > Date.now() &&
        typeof cached.lang === 'string' && cached.messages && typeof cached.messages === 'object') {
      return cached
    }
  } catch { /* Storage is optional in restricted browser contexts. */ }
  return null
}

async function loadAppSettings (settingsStore, cached) {
  const response = await api.getConfig({ include_language: !cached })
  const { 'app.lang_messages': bundledMessages, ...config } = response.data.data
  settingsStore.setPublicConfig(config)
  const lang = config['app.lang'] || 'en-US'

  // Set favicon.
  if (config['app.favicon_url'])
    setFavicon(config['app.favicon_url'])

  // Reuse the pack without extending its original expiry on every visit.
  if (!bundledMessages && cached?.lang === lang) return cached
  const messages = bundledMessages ?? (await api.getLanguage(lang)).data

  // Only public translations are reusable. Always fetch login options and private data live.
  try {
    localStorage.setItem(localeCacheKey, JSON.stringify({
      build: import.meta.url, expires: Date.now() + localeCacheLifetime, lang, messages
    }))
  } catch { /* A full or unavailable cache must not block startup. */ }
  return { lang, messages }
}

function createLocale ({ lang, messages }) {
  return initI18n({
    legacy: false,
    locale: lang,
    fallbackLocale: 'en-US',
    messages: {
      [lang]: messages
    }
  })
}

async function initApp () {
  startInitialInbox(window.location.pathname)
  window.addEventListener('pagehide', discardInitialInbox, { once: true })
  const pinia = createPinia()
  const app = createApp(Root)
  app.use(pinia)
  app.config.globalProperties.emitter = mitt()
  const settingsStore = useAppSettingsStore(pinia)
  const cached = readInboxLocale()
  const settingsRequest = loadAppSettings(settingsStore, cached)

  // Start loading the first route alongside the settings and language.
  app.use(router)
  const i18n = cached ? createLocale(cached) : null
  if (i18n) {
    void settingsRequest.then(({ lang, messages }) => {
      i18n.global.setLocaleMessage(lang, messages)
      i18n.global.locale.value = lang
      updatePageTitle(router.currentRoute.value)
    }).catch(() => console.warn('Unable to refresh public workspace settings'))
  }
  const [initialLocale] = await Promise.all([i18n || settingsRequest.then(createLocale), router.isReady()])
  app.use(initialLocale)
  updatePageTitle(router.currentRoute.value)
  app.mount('#app')
  document.getElementById('app-startup')?.remove()
}

initApp().catch((error) => {
  discardInitialInbox()
  document.getElementById('app-startup')?.setAttribute('data-startup-error', '')
  console.error('Error initializing app: ', error)
})
