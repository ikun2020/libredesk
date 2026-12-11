import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import App from './App.vue'
import api from './api/index.js'
import { resolveLanguage } from './utils/language.js'
import { setHTTPErrorTranslator } from '@shared-ui/utils/http.js'
import '@shared-ui/assets/styles/main.scss'

async function initWidget () {
    try {
        // Get `inbox_id` from URL params
        const urlParams = new URLSearchParams(window.location.search)
        const inboxID = urlParams.get('inbox_id')
        const hostLang = urlParams.get('lang')
        const isImageViewer = urlParams.get('view') === 'image'

        if (!inboxID) {
            throw new Error('`inbox_id` is missing in query parameters')
        }

        const bootstrapText = document.getElementById('widget-bootstrap')?.textContent.trim()
        const bootstrap = bootstrapText ? JSON.parse(bootstrapText) : null
        const widgetConfig = bootstrap?.config ?? (await api.getWidgetSettings(inboxID)).data.data

        const fallbackLang = widgetConfig.fallback_language || 'en-US'
        let availableCodes = bootstrap?.language_codes
        if (widgetConfig.language === 'auto' && !availableCodes) {
            const availableResp = await api.getAvailableLanguages()
            availableCodes = availableResp.data.data.map(l => l.code)
        }
        const browserLanguages = [navigator.language || navigator.languages?.[0] || '']
        const language = resolveLanguage(widgetConfig, hostLang, browserLanguages, availableCodes)
        const lang = language.locale

        const embeddedMessages = bootstrap?.language === lang ? bootstrap.messages : null
        const langMessages = embeddedMessages ?? (await api.getLanguage(lang)).data

        // Initialize i18n
        const i18nConfig = {
            legacy: false,
            locale: lang,
            fallbackLocale: fallbackLang,
            messages: {
                [lang]: langMessages
            }
        }

        const i18n = createI18n(i18nConfig)
        setHTTPErrorTranslator(i18n.global.t)
        if (isImageViewer) {
            const { default: WidgetImageViewer } = await import('./components/WidgetImageViewer.vue')
            createApp(WidgetImageViewer).use(i18n).mount('#app')
            return
        }

        const app = createApp(App)
        app.use(createPinia())
        app.use(i18n)
        // Store widget config globally for access in App.vue
        app.config.globalProperties.$widgetConfig = widgetConfig
        app.config.globalProperties.$widgetLanguagePreference = language.requestedLocale
        app.mount('#app')
    } catch (error) {
        console.error('Error initializing widget:', error)
    }
}

initWidget()
