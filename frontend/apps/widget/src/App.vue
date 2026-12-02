<template>
  <div
    class="libredesk-widget-app text-foreground bg-background"
    :class="{ dark: widgetStore.isDark, mobile: widgetStore.isMobileFullScreen }"
    :style="customColorStyle"
    @click.once="initAudioContext"
    @touchstart.once="initAudioContext"
  >
    <div class="widget-container">
      <MainLayout v-if="historyState === 'ready'" />
      <div v-else class="flex h-full flex-col">
        <header class="relative flex h-14 shrink-0 items-center justify-center border-b px-12">
          <span class="truncate font-semibold">{{ widgetStore.config.brand_name || $t('globals.terms.message', 2) }}</span>
          <CloseWidgetButton class="absolute right-2" />
        </header>
        <ConversationLoading :failed="historyState === 'error'" @retry="retryPanelLoad" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch, getCurrentInstance } from 'vue'
import { useWidgetStore } from './store/widget.js'
import { useChatStore } from '@widget/store/chat.js'
import { useUserStore } from './store/user.js'
import { initWidgetWS, closeWidgetWebSocket, sendPageVisit, skipInitialWsSync } from './websocket.js'
import api, { setApiSessionToken, initVisitorToken, saveSession, registerStores,
  usesVisitorProfileIntegration, setVisitorProfile, clearVisitorProfile, flushVisitorProfile,
  hasPendingSupportSyncIdentity, setPendingSupportSyncIdentity, saveSupportSyncSession } from '@widget/api/index.js'
import { useUnreadCount } from './composables/useUnreadCount.js'
import { initAudioContext } from '@shared-ui/composables/useNotificationSound.js'
import { hexToHSL, getContrastingHSL } from '@shared-ui/utils/color.js'
import MainLayout from '@widget/layouts/MainLayout.vue'
import CloseWidgetButton from '@widget/components/CloseWidgetButton.vue'
import ConversationLoading from '@widget/components/ConversationLoading.vue'
import { useHelpStore } from '@widget/store/help.js'
import { useI18n } from 'vue-i18n'
import { useProactiveStore } from '@widget/store/proactive.js'
import { useReplyPreviews } from '@widget/composables/useReplyPreviews.js'
import { resolveLanguage } from '@widget/utils/language.js'

const widgetStore = useWidgetStore()
const chatStore = useChatStore()
const userStore = useUserStore()
const help = useHelpStore()
const proactive = useProactiveStore()
const { locale, setLocaleMessage } = useI18n()
useReplyPreviews()

// Register stores for the global 401 response interceptor.
registerStores({ userStore, chatStore, widgetStore, onSessionExpired })

// Initialize unread count tracking and sending to parent window.
useUnreadCount()

const globals = getCurrentInstance().appContext.config.globalProperties
const widgetConfig = globals.$widgetConfig
help.requestedLocale = globals.$widgetLanguagePreference || locale.value
help.fallbackLocale = locale.value
if (widgetConfig) {
  widgetStore.updateConfig(widgetConfig)
}

const customColorStyle = computed(() => {
  const style = {}
  const colors = widgetStore.branding?.colors
  if (colors?.primary) {
    style['--primary'] = hexToHSL(colors.primary)
    style['--primary-foreground'] = getContrastingHSL(colors.primary)
  }
  return style
})

// Dropdowns and dialogs portal to document.body, outside the app wrapper.
watch(
  () => widgetStore.isDark,
  (dark) => document.documentElement.classList.toggle('dark', dark),
  { immediate: true }
)

onMounted(() => {
  setupParentMessageListeners()
  window.parent.postMessage({ type: 'VUE_APP_READY', visitorProfileProtocol: 1, supportSyncIdentityProtocol: 1 }, '*')
})

const signalWidgetLoaded = (identityReady = true) => {
  window.parent.postMessage(
    {
      type: 'WIDGET_LOADED',
      campaigns: identityReady && widgetStore.config.has_campaigns,
      campaignDelay: widgetStore.config.campaign_delay_seconds || 0
    },
    '*'
  )
  if (identityReady && widgetStore.config.help?.help_center_id) void help.load()
}

const historyState = ref('ready')
let historyRequest = 0
let requestedConversation = ''
let visitorSessionToVerify = ''

function resetInitialHistory() {
  historyRequest++
  requestedConversation = ''
  visitorSessionToVerify = ''
  historyState.value = 'ready'
}

function onSessionExpired(signed) {
  if (!isPanelIntegration(new URLSearchParams(window.location.search))) return
  identityRequest++
  resetInitialHistory()
  help.reset()
  proactive.reset()
  // The signed parent will authenticate again. An expired guest can reopen Home.
  if (signed) historyState.value = 'identifying'
  else signalWidgetLoaded()
}

function isPanelIntegration(params) {
  return ['lite', 'support-sync'].includes(params.get('integration'))
}

function highlightUnread() {
  const seen = new Date(chatStore.currentConversation.contact_last_seen_at)
  chatStore.previewUnreadUUID = chatStore.getCurrentConversationMessages.find(message =>
    ['agent', 'ai_assistant'].includes(message.author?.type) && new Date(message.created_at) > seen
  )?.uuid || null
}

const fetchInitialConversations = async (request, panel = false) => {
  if (!await chatStore.fetchConversations() || request !== historyRequest) return false
  const ongoing = chatStore.supportSyncConversation
  const audience = userStore.isVisitor ? widgetStore.config?.visitors : widgetStore.config?.users
  const direct = audience?.direct_to_conversation ?? widgetStore.config?.direct_to_conversation
  const preview = panel && requestedConversation &&
    chatStore.getConversations.find(item => item.uuid === requestedConversation)
  // The XBoard home card already has its preview in the conversation list.
  if (chatStore.hasConversations && (!panel || preview || ongoing || direct)) {
    const target = preview || ongoing || chatStore.getConversations[0]
    if (!await chatStore.loadConversation(target.uuid) || request !== historyRequest) return false
    if (preview) highlightUnread()
  }
  if (preview || ongoing || direct) widgetStore.navigateToChat()
  return true
}

async function restorePanelHistory() {
  const request = ++historyRequest
  historyState.value = 'loading'
  try {
    const loaded = await fetchInitialConversations(request, true)
    if (request === historyRequest) historyState.value = loaded ? 'ready' : 'error'
  } catch {
    if (request === historyRequest) historyState.value = 'error'
  }
}

async function verifyPanelVisitor() {
  const request = ++historyRequest
  const session = visitorSessionToVerify
  historyState.value = 'identifying'
  let me
  try {
    me = (await api.getAuthMe()).data.data
  } catch {
    // A 401 resets the session in the interceptor. Other failures are retryable.
    if (request === historyRequest) {
      historyState.value = 'error'
      signalWidgetLoaded(false)
    }
    return
  }
  if (request !== historyRequest || userStore.userSessionToken !== session) return
  userStore.setUserMeta(me)
  void flushVisitorProfile()
  visitorSessionToVerify = ''
  void restorePanelHistory()
  signalWidgetLoaded()
}

function retryPanelLoad() {
  if (visitorSessionToVerify) void verifyPanelVisitor()
  else void restorePanelHistory()
}

let languageRequest = 0
const setLanguage = async (requested) => {
  if (widgetStore.config.language !== 'auto') return
  const request = ++languageRequest
  try {
    const available = await api.getAvailableLanguages()
    const availableCodes = available.data.data.map((l) => l.code)
    const browserLanguages = [navigator.language || navigator.languages?.[0] || '']
    const language = resolveLanguage(widgetStore.config, requested, browserLanguages, availableCodes)
    if (request !== languageRequest) return
    if (language.locale === locale.value && language.requestedLocale === help.requestedLocale) return
    if (language.locale !== locale.value) {
      const messages = await api.getLanguage(language.locale)
      if (request !== languageRequest) return
      setLocaleMessage(language.locale, messages.data)
      locale.value = language.locale
    }
    help.requestedLocale = language.requestedLocale
    help.fallbackLocale = language.locale
    if (widgetStore.config.help?.help_center_id) {
      if (widgetStore.currentView === 'help' && widgetStore.isExpanded) {
        widgetStore.collapseWidget()
      }
      help.reset()
      await help.load()
    }
  } catch (error) {
    console.error('Error switching widget language:', error)
  }
}

// Listen for messages from parent window (widget.js)
let identityRequest = 0

const exchangeSupportSyncIdentity = async (message, parentOrigin) => {
  const refresh = message.type === 'SUPPORT_SYNC_PROFILE'
  const wasPending = hasPendingSupportSyncIdentity()
  if (refresh && !wasPending && (!userStore.userID || !userStore.userSessionToken || userStore.isVisitor)) return
  const request = ++identityRequest
  if (!refresh) {
    resetInitialHistory()
    historyState.value = 'identifying'
    closeWidgetWebSocket()
    userStore.clearSessionToken()
    clearVisitorProfile()
    chatStore.resetSession()
    help.reset()
    proactive.reset()
    widgetStore.navigateToHome()
  }
  try {
    const response = await api.exchangeJWTForSession(message.jwt, refresh ? undefined : message.visitorToken)
    if (request !== identityRequest) return
    const { identity_provider, session_token, pending_identity, user } = response.data.data
    const pending = typeof pending_identity === 'string' && pending_identity !== ''
    const currentUser = userStore.userID
    if (identity_provider !== 'support-sync' || user?.is_visitor !== false ||
      (pending ? session_token || (refresh && !wasPending) :
        !session_token || !user.user_id || (refresh && currentUser && user.user_id !== currentUser))) {
      throw new Error('Invalid Support Sync identity')
    }

    if (!refresh) {
      initVisitorToken(response.headers?.['x-libredesk-clear-visitor'] ? '' : message.visitorToken || '')
    }
    const restoreHistory = !refresh || (!pending && !userStore.userSessionToken)
    if (pending) {
      // A refresh may complete just after the first send installs a verified
      // session. In that case the pending response is already out of date.
      if (!refresh || !userStore.userSessionToken) {
        setPendingSupportSyncIdentity(pending_identity)
        userStore.setUserMeta(user, identity_provider)
      }
    } else {
      if (restoreHistory) skipInitialWsSync()
      saveSupportSyncSession(session_token, user, userStore)
    }
    if (restoreHistory) {
      void restorePanelHistory()
      signalWidgetLoaded()
    }
    if (request === identityRequest) window.parent.postMessage({ type: 'SUPPORT_SYNC_RESULT', ok: true }, parentOrigin)
  } catch {
    if (request !== identityRequest) return
    if (!refresh) {
      userStore.clearSessionToken()
      initVisitorToken('')
    }
    window.parent.postMessage({ type: 'SUPPORT_SYNC_RESULT', ok: false }, parentOrigin)
  }
}

const setupParentMessageListeners = () => {
  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || !event.data || typeof event.data !== 'object') return
    const params = new URLSearchParams(window.location.search)
    const parentOrigin = params.get('parent_origin')
    if (parentOrigin && event.origin !== parentOrigin) return
    if (event.data.campaignSessionKey) proactive.setSessionKey(event.data.campaignSessionKey)
    if (event.data.campaignBrowserKey) proactive.setBrowserKey(event.data.campaignBrowserKey)
    if (event.data.type == 'WIDGET_CLOSED') {
      widgetStore.setOpen(false)
    } else if (event.data.type === 'WIDGET_OPENED') {
      widgetStore.setOpen(true)
    } else if (event.data.type === 'SET_MOBILE_STATE') {
      widgetStore.setMobileFullScreen(event.data.isMobile)
    } else if (event.data.type === 'WIDGET_EXPANDED') {
      widgetStore.setExpanded(event.data.isExpanded)
    } else if (event.data.type === 'SET_VISITOR_PROFILE') {
      // Lite profiles are reference data for the current random visitor only.
      if (parentOrigin && usesVisitorProfileIntegration()) setVisitorProfile(event.data.profile)
    } else if (event.data.type === 'SESSION_DATA') {
      const sessionToken = event.data.sessionToken
      if (sessionToken && userStore.userSessionToken && userStore.userSessionToken !== sessionToken) {
        resetInitialHistory()
        chatStore.resetSession()
        widgetStore.navigateToHome()
      }
      const request = historyRequest
      if (event.data.visitorToken) {
        initVisitorToken(event.data.visitorToken)
      }
      if (sessionToken) {
        userStore.setSessionToken(sessionToken)
        setApiSessionToken(sessionToken)
        skipInitialWsSync()
        if (isPanelIntegration(params)) {
          visitorSessionToVerify = sessionToken
          await verifyPanelVisitor()
          return
        }
        let me
        try {
          me = (await api.getAuthMe()).data.data
        } catch {
          // The global interceptor clears an expired visitor session.
        }
        if (request !== historyRequest) return
        if (me && userStore.userSessionToken === sessionToken) {
          userStore.setUserMeta(me)
          void flushVisitorProfile()
        }
      }
      try {
        await fetchInitialConversations(request)
      } finally {
        if (request === historyRequest) signalWidgetLoaded()
      }
    } else if (event.data.type === 'SET_LANGUAGE') {
      await setLanguage(event.data.language)
    } else if (event.data.type === 'SUPPORT_SYNC_AUTH' || event.data.type === 'SUPPORT_SYNC_PROFILE') {
      if (parentOrigin && params.get('integration') === 'support-sync') {
        await exchangeSupportSyncIdentity(event.data, parentOrigin)
      }
    } else if (event.data.type === 'SET_JWT_TOKEN') {
      const request = ++identityRequest
      resetInitialHistory()
      clearVisitorProfile()
      if (event.data.visitorToken) {
        initVisitorToken(event.data.visitorToken)
      }
      if (event.data.jwt) {
        proactive.reset()
        help.reset()
        if (widgetStore.currentView === 'help') widgetStore.navigateToHome()
        chatStore.resetSession()
        try {
          const resp = await api.exchangeJWTForSession(event.data.jwt)
          if (request !== identityRequest) return
          const { session_token, user } = resp.data.data
          saveSession(session_token, user, userStore)
          // Session exists, fetchInitialConversations will load data. Skip WS sync.
          skipInitialWsSync()
          chatStore.conversations = null
          await fetchInitialConversations(historyRequest)
          if (request === identityRequest) signalWidgetLoaded()
        } catch {
          // Axios errors can include the signed identity in config.data.
          console.error('Failed to exchange JWT for session')
          if (request !== identityRequest) return
          signalWidgetLoaded()
        }
      }
    } else if (event.data.type === 'CLEAR_SESSION') {
      identityRequest++
      resetInitialHistory()
      clearVisitorProfile()
      initVisitorToken('')
      proactive.reset()
      closeWidgetWebSocket()
      userStore.clearSessionToken()
      chatStore.resetSession()
      help.reset()
      widgetStore.navigateToHome()
      signalWidgetLoaded()
    } else if (event.data.type === 'CAMPAIGN_CONTEXT') {
      if (historyState.value === 'ready') await proactive.next(event.data.context, event.data.pageGeneration)
    } else if (event.data.type === 'CAMPAIGN_EVENT') {
      await proactive.event(event.data.event, event.data.id)
    } else if (event.data.type === 'PAGE_VISIT') {
      sendPageVisit(event.data.url, event.data.title)
    } else if (event.data.type === 'OPEN_CONVERSATION') {
      if (historyState.value === 'identifying') return
      if (historyState.value !== 'ready') {
        requestedConversation = event.data.uuid
        // The list may still be loading. Once it is available, give the selected
        // preview precedence over any request for the default conversation.
        if (chatStore.getConversations.some(item => item.uuid === requestedConversation)) void restorePanelHistory()
        return
      }
      if (!chatStore.getConversations.some(conversation => conversation.uuid === event.data.uuid)) return
      const request = historyRequest
      const loaded = await widgetStore.navigateToChat(event.data.uuid, true)
      if (loaded && request === historyRequest && widgetStore.isChatView && chatStore.currentConversation?.uuid === event.data.uuid) {
        highlightUnread()
      }
    }
  })
}

const initializeWebSocket = () => {
  const token = userStore.userSessionToken
  if (token) {
    const urlParams = new URLSearchParams(window.location.search)
    const inboxId = urlParams.get('inbox_id')
    if (inboxId) {
      initWidgetWS(token, inboxId)
    } else {
      console.error('Cannot initialize WebSocket: missing `inbox_id`')
    }
  } else {
    closeWidgetWebSocket()
  }
}

watch(
  () => userStore.userSessionToken,
  (newToken) => {
    if (newToken) {
      initializeWebSocket()
    } else {
      closeWidgetWebSocket()
    }
  }
)
</script>

<style scoped>
.libredesk-widget-app {
  width: 100vw;
  height: 100dvh;
  overflow: hidden;
}

.widget-container {
  width: 100%;
  height: 100%;
}

/* iOS Safari auto-zooms on focus when font-size < 16px. Force 16px on mobile to prevent it. */
.mobile :deep(input),
.mobile :deep(textarea),
.mobile :deep(select) {
  font-size: 16px;
}
</style>
