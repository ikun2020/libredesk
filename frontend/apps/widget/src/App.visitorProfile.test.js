// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'

const api = vi.hoisted(() => ({ exchangeJWTForSession: vi.fn(), getAuthMe: vi.fn() }))
const saveSession = vi.hoisted(() => vi.fn())
const usesVisitorProfileIntegration = vi.hoisted(() => vi.fn(() => false))
const setVisitorProfile = vi.hoisted(() => vi.fn())
const clearVisitorProfile = vi.hoisted(() => vi.fn())
const flushVisitorProfile = vi.hoisted(() => vi.fn())
const registerStores = vi.hoisted(() => vi.fn())
const pending = vi.hoisted(() => ({ token: '' }))
const widget = reactive({ config: {}, isDark: false, branding: {}, currentView: 'chat' })
const user = reactive({ userSessionToken: 'old-session', isVisitor: false })
const chat = reactive({ drafts: {}, conversations: [], currentConversation: null })
const help = reactive({ reset: vi.fn(), load: vi.fn() })
const proactive = reactive({ reset: vi.fn(), setSessionKey: vi.fn(), setBrowserKey: vi.fn() })

vi.mock('@widget/api/index.js', () => ({ default: api, saveSession, usesVisitorProfileIntegration,
  setVisitorProfile, clearVisitorProfile, flushVisitorProfile,
  hasPendingSupportSyncIdentity: () => !!pending.token,
  setPendingSupportSyncIdentity: vi.fn(token => { pending.token = token }),
  saveSupportSyncSession: vi.fn((token, meta, store) => {
    pending.token = ''
    store.setSessionToken(token)
    store.setUserMeta(meta, 'support-sync')
  }),
  setApiSessionToken: vi.fn(), initVisitorToken: vi.fn(), registerStores }))
vi.mock('@widget/store/widget.js', () => ({ useWidgetStore: () => widget }))
vi.mock('@widget/store/chat.js', () => ({ useChatStore: () => chat }))
vi.mock('@widget/store/user.js', () => ({ useUserStore: () => user }))
vi.mock('@widget/store/help.js', () => ({ useHelpStore: () => help }))
vi.mock('@widget/store/proactive.js', () => ({ useProactiveStore: () => proactive }))
vi.mock('@widget/websocket.js', () => ({ initWidgetWS: vi.fn(), closeWidgetWebSocket: vi.fn(), sendPageVisit: vi.fn(), skipInitialWsSync: vi.fn() }))
vi.mock('@widget/composables/useUnreadCount.js', () => ({ useUnreadCount: vi.fn() }))
vi.mock('@widget/composables/useReplyPreviews.js', () => ({ useReplyPreviews: vi.fn() }))
vi.mock('@shared-ui/composables/useNotificationSound.js', () => ({ initAudioContext: vi.fn() }))
vi.mock('@widget/layouts/MainLayout.vue', () => ({ default: { template: '<textarea aria-label="Message"></textarea>' } }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ locale: { value: 'en' }, t: key => key, setLocaleMessage: vi.fn() }) }))

import App from './App.vue'

let app, host, parent, originalParent, listeners
const settle = async () => { for (let i = 0; i < 12; i++) await nextTick() }
const response = () => ({ data: { data: { session_token: 'authenticated-session', user: { user_id: 42, is_visitor: false } } } })
const message = async (type, extra = {}, origin = 'https://panel.example.test') => {
  window.dispatchEvent(new MessageEvent('message', { source: parent, origin, data: { type, ...extra } }))
  await settle()
}

beforeEach(async () => {
  vi.clearAllMocks()
  pending.token = ''
  api.exchangeJWTForSession.mockReset().mockResolvedValue(response())
  usesVisitorProfileIntegration.mockReturnValue(false)
  Object.assign(chat, {
    drafts: { thread: '尚未发送的正文' }, preChatDraft: { message: 'first draft' }, handoffDraft: {},
    conversations: [{ uuid: 'thread' }], currentConversation: { uuid: 'thread' },
    hasConversations: false, getConversations: [], getCurrentConversationMessages: [], supportSyncConversation: null,
    fetchConversations: vi.fn().mockResolvedValue(true), loadConversation: vi.fn().mockResolvedValue(true),
    setCurrentConversation: vi.fn(value => { chat.currentConversation = value }),
    resetSession: vi.fn(() => {
      chat.conversations = null
      chat.setCurrentConversation(null)
      chat.drafts = {}
      chat.preChatDraft = {}
      chat.handoffDraft = {}
    })
  })
  Object.assign(widget, {
    config: {}, currentView: 'chat', navigateToHome: vi.fn(), navigateToMessages: vi.fn(), navigateToChat: vi.fn()
  })
  user.userSessionToken = 'old-session'
  user.userID = null
  user.isVisitor = false
  user.isSupportSync = false
  user.setSessionToken = vi.fn(token => { user.userSessionToken = token })
  user.setUserMeta = vi.fn((meta, provider) => {
    user.userID = meta.user_id || null
    user.isVisitor = meta.is_visitor
    user.isSupportSync = provider === 'support-sync' && !meta.is_visitor
  })
  user.clearSessionToken = vi.fn(() => {
    Object.assign(user, { userSessionToken: '', userID: null, isVisitor: true, isSupportSync: false })
    pending.token = ''
  })
  saveSession.mockImplementation(token => { user.userSessionToken = token })
  originalParent = Object.getOwnPropertyDescriptor(window, 'parent')
  parent = { postMessage: vi.fn() }
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  window.history.replaceState({}, '', '/widget?parent_origin=https%3A%2F%2Fpanel.example.test&inbox_id=inbox')
  listeners = vi.spyOn(window, 'addEventListener')
  host = document.createElement('div')
  document.body.append(host)
  app = createApp(App)
  app.config.globalProperties.$t = key => key
  app.mount(host)
  await settle()
  parent.postMessage.mockClear()
})

afterEach(() => {
  for (const [type, listener] of listeners.mock.calls) if (type === 'message') window.removeEventListener(type, listener)
  app.unmount()
  host.remove()
  Object.defineProperty(window, 'parent', originalParent)
  vi.restoreAllMocks()
})

test('a late identity exchange cannot restore the session after CLEAR_SESSION', async () => {
  let resolve
  api.exchangeJWTForSession.mockReturnValue(new Promise(done => { resolve = done }))
  await message('SET_JWT_TOKEN', { jwt: 'identity.jwt' })
  await message('CLEAR_SESSION')
  resolve(response())
  await settle()
  expect(saveSession).not.toHaveBeenCalled()
  expect(user.userSessionToken).toBe('')
  expect(chat.currentConversation).toBeNull()
})

test('a different origin cannot replace the identity', async () => {
  await message('SET_JWT_TOKEN', { jwt: 'attacker.jwt' }, 'https://attacker.example.test')
  expect(api.exchangeJWTForSession).not.toHaveBeenCalled()
  expect(user.userSessionToken).toBe('old-session')
})

test('failed identity exchange emits no credential-bearing error object', async () => {
  const logger = vi.spyOn(console, 'error').mockImplementation(() => {})
  api.exchangeJWTForSession.mockRejectedValue({ config: { data: { jwt: 'private.jwt' } } })
  await message('SET_JWT_TOKEN', { jwt: 'private.jwt' })
  expect(logger).toHaveBeenCalledExactlyOnceWith('Failed to exchange JWT for session')
  expect(saveSession).not.toHaveBeenCalled()
})

test('normal identity replacement still clears the former user draft', async () => {
  await message('SET_JWT_TOKEN', { jwt: 'new-user.jwt' })
  expect(saveSession).toHaveBeenCalledWith('authenticated-session', expect.objectContaining({ user_id: 42 }), user)
  expect(chat.drafts).toEqual({})
  expect(chat.preChatDraft).toEqual({})
  expect(chat.setCurrentConversation).toHaveBeenCalledWith(null)
})

test('only a lite iframe accepts a profile from its exact parent origin', async () => {
  const profile = { email: 'user@example.test', contact_custom_attributes: { xboard_plan: 'Basic' } }
  await message('SET_VISITOR_PROFILE', { profile })
  expect(setVisitorProfile).not.toHaveBeenCalled()
  usesVisitorProfileIntegration.mockReturnValue(true)
  await message('SET_VISITOR_PROFILE', { profile }, 'https://attacker.example.test')
  expect(setVisitorProfile).not.toHaveBeenCalled()
  const drafts = chat.drafts
  await message('SET_VISITOR_PROFILE', { profile })
  expect(setVisitorProfile).toHaveBeenCalledExactlyOnceWith(profile)
  expect(chat.drafts).toBe(drafts)
  expect(api.exchangeJWTForSession).not.toHaveBeenCalled()
})

test('clearing or upgrading identity discards unsigned reference data', async () => {
  await message('CLEAR_SESSION')
  expect(clearVisitorProfile).toHaveBeenCalledOnce()
  await message('SET_JWT_TOKEN', { jwt: 'new-user.jwt' })
  expect(clearVisitorProfile).toHaveBeenCalledTimes(2)
})

const signedMode = () => window.history.replaceState({}, '', window.location.href + '&integration=support-sync')
const signedResponse = (userID = 42) => ({
  data: { data: { identity_provider: 'support-sync', session_token: 'signed-session', user: { user_id: userID, is_visitor: false } } }
})
const pendingResponse = (token = 'pending-proof') => ({
  data: { data: { identity_provider: 'support-sync', pending_identity: token, user: { is_visitor: false } } }
})
const ongoingThread = (uuid = 'ongoing') => {
  chat.supportSyncConversation = { uuid, status_category: 'open' }
  chat.getConversations = [chat.supportSyncConversation]
  chat.hasConversations = true
}

test('a returning Lite visitor opens after the session check and loads only the history list on Home', async () => {
  usesVisitorProfileIntegration.mockReturnValue(true)
  window.history.replaceState({}, '', window.location.href + '&integration=lite')
  widget.currentView = 'home'
  widget.config.visitors = { direct_to_conversation: false }
  const identity = Promise.withResolvers()
  const list = Promise.withResolvers()
  api.getAuthMe.mockReturnValueOnce(identity.promise)
  chat.fetchConversations.mockReturnValueOnce(list.promise)
  await message('SESSION_DATA', { sessionToken: 'returning-visitor' })
  const loaded = expect.objectContaining({ type: 'WIDGET_LOADED' })
  expect(parent.postMessage).not.toHaveBeenCalledWith(loaded, '*')

  identity.resolve({ data: { data: { user_id: 12, is_visitor: true } } })
  await settle()
  expect(user.userID).toBe(12)
  expect(parent.postMessage).toHaveBeenCalledWith(loaded, '*')
  expect(chat.fetchConversations).toHaveBeenCalledOnce()
  expect(host.querySelector('textarea')).toBeNull()
  chat.hasConversations = true
  chat.getConversations = [{ uuid: 'old-thread' }]
  list.resolve(true)
  await settle()
  expect(chat.loadConversation).not.toHaveBeenCalled()
  expect(widget.navigateToChat).not.toHaveBeenCalled()
  expect(host.querySelector('textarea')).not.toBeNull()
})

test('a returning guest retries a temporary identity failure before history or the composer is available', async () => {
  window.history.replaceState({}, '', window.location.href + '&integration=lite')
  api.getAuthMe.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ data: { data: { user_id: 12, is_visitor: true } } })
  await message('SESSION_DATA', { sessionToken: 'guest-session' })
  expect(chat.fetchConversations).not.toHaveBeenCalled()
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  expect(host.querySelector('textarea')).toBeNull()
  host.querySelector('button').click()
  await settle()
  expect(api.getAuthMe).toHaveBeenCalledTimes(2)
  expect(chat.fetchConversations).toHaveBeenCalledOnce()
  expect(user.userSessionToken).toBe('guest-session')
  expect(host.querySelector('textarea')).not.toBeNull()
})

test.each([false, true])('expiry during history restoration discards the late failure (signed=%s)', async signed => {
  const list = Promise.withResolvers()
  chat.fetchConversations.mockReturnValueOnce(list.promise)
  if (signed) {
    signedMode()
    api.exchangeJWTForSession.mockResolvedValueOnce(signedResponse())
    await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  } else {
    window.history.replaceState({}, '', window.location.href + '&integration=lite')
    api.getAuthMe.mockResolvedValueOnce({ data: { data: { user_id: 12, is_visitor: true } } })
    await message('SESSION_DATA', { sessionToken: 'guest-session' })
  }
  parent.postMessage.mockClear()
  user.clearSessionToken()
  chat.resetSession()
  registerStores.mock.calls[0][0].onSessionExpired(signed)
  list.resolve(false)
  await settle()
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(host.querySelector('textarea') !== null).toBe(!signed)
  expect(parent.postMessage.mock.calls.some(([data]) => data.type === 'WIDGET_LOADED')).toBe(!signed)
})

test('Support Sync keeps a new signed user pending and rotates the sealed identity without replacing drafts', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValueOnce(pendingResponse())
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt', visitorToken: 'prior-visitor' })
  expect(api.exchangeJWTForSession).toHaveBeenCalledExactlyOnceWith('signed.jwt', 'prior-visitor')
  expect(pending.token).toBe('pending-proof')
  expect(user.userSessionToken).toBe('')
  expect(user.isVisitor).toBe(false)
  expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'WIDGET_LOADED' }), '*')
  expect(parent.postMessage).toHaveBeenCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: true }, 'https://panel.example.test')
  const drafts = chat.drafts
  api.exchangeJWTForSession.mockResolvedValueOnce(pendingResponse('new-pending-proof'))
  await message('SUPPORT_SYNC_PROFILE', { jwt: 'refresh.jwt' })
  expect(pending.token).toBe('new-pending-proof')
  expect(chat.drafts).toBe(drafts)
  expect(JSON.stringify(parent.postMessage.mock.calls)).not.toContain('pending-proof')
})

test('a pending profile refresh cannot overwrite a completed first contact', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValueOnce(pendingResponse())
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  const profile = Promise.withResolvers()
  api.exchangeJWTForSession.mockReturnValueOnce(profile.promise)
  await message('SUPPORT_SYNC_PROFILE', { jwt: 'refresh.jwt' })
  user.setSessionToken('newly-created-session')
  user.setUserMeta({ user_id: 42, is_visitor: false }, 'support-sync')
  pending.token = ''
  profile.resolve(pendingResponse('late-proof'))
  await settle()
  expect(user.userSessionToken).toBe('newly-created-session')
  expect(pending.token).toBe('')
})

test('Support Sync rejects exchanges without the strict server marker', async () => {
  signedMode()
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(user.setSessionToken).not.toHaveBeenCalled()
  expect(parent.postMessage).toHaveBeenCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: false }, 'https://panel.example.test')
  expect(parent.postMessage.mock.calls.some(([event]) => event.type === 'WIDGET_LOADED')).toBe(false)
})

test('Support Sync opens after verification while the list, messages and help are still loading', async () => {
  signedMode()
  widget.config.help = { help_center_id: 1 }
  const identity = Promise.withResolvers()
  const list = Promise.withResolvers()
  const history = Promise.withResolvers()
  const helpData = Promise.withResolvers()
  api.exchangeJWTForSession.mockReturnValueOnce(identity.promise)
  chat.fetchConversations.mockReturnValueOnce(list.promise)
  chat.loadConversation.mockReturnValueOnce(history.promise)
  help.load.mockReturnValueOnce(helpData.promise)

  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(parent.postMessage).not.toHaveBeenCalled()
  expect(chat.fetchConversations).not.toHaveBeenCalled()

  identity.resolve(signedResponse())
  await settle()
  expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'WIDGET_LOADED' }), '*')
  expect(parent.postMessage).toHaveBeenCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: true }, 'https://panel.example.test')
  expect(chat.fetchConversations).toHaveBeenCalledOnce()
  expect(host.querySelector('[role="status"]')).not.toBeNull()
  expect(host.querySelector('textarea')).toBeNull()

  ongoingThread()
  list.resolve(true)
  await settle()
  expect(chat.loadConversation).toHaveBeenCalledWith('ongoing')
  expect(host.querySelector('textarea')).toBeNull()
  history.resolve(true)
  await settle()
  expect(widget.navigateToChat).toHaveBeenCalledOnce()
  expect(host.querySelector('textarea')).not.toBeNull()
  expect(help.load).toHaveBeenCalledOnce()
  helpData.resolve()
})

test('Support Sync restores history and updates profile without exposing the session or clearing drafts', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValue(signedResponse())
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt', visitorToken: 'prior-visitor' })
  expect(user.userID).toBe(42)
  expect(user.setUserMeta).toHaveBeenCalledWith(expect.objectContaining({ user_id: 42 }), 'support-sync')
  expect(chat.fetchConversations).toHaveBeenCalledOnce()
  expect(parent.postMessage).toHaveBeenCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: true }, 'https://panel.example.test')
  expect(saveSession).not.toHaveBeenCalled()
  const drafts = chat.drafts
  await message('SUPPORT_SYNC_PROFILE', { jwt: 'refresh.jwt' })
  expect(chat.fetchConversations).toHaveBeenCalledOnce()
  expect(chat.drafts).toBe(drafts)
  api.exchangeJWTForSession.mockResolvedValue(signedResponse(99))
  await message('SUPPORT_SYNC_PROFILE', { jwt: 'different.jwt' })
  expect(user.userID).toBe(42)
  expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: false }, 'https://panel.example.test')
})

test('same-account profile rotation during history restore keeps loading the selected conversation', async () => {
  signedMode()
  const history = Promise.withResolvers()
  ongoingThread()
  chat.loadConversation.mockReturnValueOnce(history.promise)
  api.exchangeJWTForSession.mockResolvedValueOnce(signedResponse())
  await message('SUPPORT_SYNC_AUTH', { jwt: 'initial.jwt' })
  expect(chat.loadConversation).toHaveBeenCalledWith('ongoing')
  const drafts = chat.drafts
  const refreshed = signedResponse()
  refreshed.data.data.session_token = 'renewed-session'
  api.exchangeJWTForSession.mockResolvedValueOnce(refreshed)
  await message('SUPPORT_SYNC_PROFILE', { jwt: 'refresh.jwt' })
  history.resolve(true)
  await settle()
  expect(user.userSessionToken).toBe('renewed-session')
  expect(chat.drafts).toBe(drafts)
  expect(widget.navigateToChat).toHaveBeenCalledOnce()
  expect(host.querySelector('textarea')).not.toBeNull()
})

test('verified Support Sync opens the ongoing thread even when newer resolved history exists', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValue(signedResponse())
  const ongoing = { uuid: 'ongoing', status_category: 'open' }
  chat.hasConversations = true
  chat.getConversations = [{ uuid: 'resolved', status_category: 'resolved' }, ongoing]
  chat.supportSyncConversation = ongoing
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(chat.loadConversation).toHaveBeenCalledExactlyOnceWith('ongoing')
  expect(widget.navigateToChat).toHaveBeenCalledOnce()
  expect(chat.getConversations.map(({ uuid }) => uuid)).toEqual(['resolved', 'ongoing'])
})

test('Support Sync does not enter an empty chat when the ongoing conversation fails to load', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValue(signedResponse())
  ongoingThread()
  chat.loadConversation.mockResolvedValueOnce(false)
  widget.config.users = { direct_to_conversation: true }
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(chat.loadConversation).toHaveBeenCalledExactlyOnceWith('ongoing')
  expect(widget.navigateToChat).not.toHaveBeenCalled()
})

test.each(['list', 'messages'])('failure loading %s keeps the signed session and allows a retry', async stage => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValue(signedResponse())
  ongoingThread()
  const request = stage === 'list' ? chat.fetchConversations : chat.loadConversation
  request.mockResolvedValueOnce(false)

  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(user.userSessionToken).toBe('signed-session')
  expect(parent.postMessage).not.toHaveBeenCalledWith({ type: 'SUPPORT_SYNC_RESULT', ok: false }, expect.anything())
  expect(widget.navigateToChat).not.toHaveBeenCalled()
  expect(host.querySelector('textarea')).toBeNull()
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  const retry = [...host.querySelectorAll('button')].find(button => button.textContent.includes('globals.terms.tryAgain'))
  expect(retry).toBeDefined()
  retry.click()
  await settle()
  expect(request).toHaveBeenCalledTimes(2)
  expect(api.exchangeJWTForSession).toHaveBeenCalledOnce()
  expect(user.userID).toBe(42)
  expect(widget.navigateToChat).toHaveBeenCalledOnce()
  expect(host.querySelector('textarea')).not.toBeNull()
})

test.each(['sign out', 'switch account'])('a late detail response after %s cannot open the former thread', async action => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValueOnce(signedResponse())
  const history = Promise.withResolvers()
  ongoingThread('former-thread')
  chat.loadConversation.mockReturnValueOnce(history.promise)
  await message('SUPPORT_SYNC_AUTH', { jwt: 'first.jwt' })
  expect(chat.loadConversation).toHaveBeenCalledWith('former-thread')

  chat.hasConversations = false
  chat.supportSyncConversation = null
  chat.getConversations = []
  if (action === 'sign out') {
    await message('CLEAR_SESSION')
  } else {
    api.exchangeJWTForSession.mockResolvedValueOnce(signedResponse(99))
    await message('SUPPORT_SYNC_AUTH', { jwt: 'next-account.jwt' })
    expect(user.userID).toBe(99)
  }
  parent.postMessage.mockClear()
  history.resolve(true)
  await settle()
  expect(widget.navigateToChat).not.toHaveBeenCalled()
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(host.querySelector('textarea')).not.toBeNull()
  expect(parent.postMessage).not.toHaveBeenCalled()
})

test('a notification opens the chosen thread while the default history request is still pending', async () => {
  signedMode()
  api.exchangeJWTForSession.mockResolvedValue(signedResponse())
  ongoingThread('default-thread')
  chat.getConversations.push({ uuid: 'notification-thread' })
  const defaultDetail = Promise.withResolvers()
  chat.loadConversation.mockImplementation(async uuid => {
    if (uuid === 'default-thread') return defaultDetail.promise
    chat.currentConversation = { uuid }
    return true
  })
  await message('SUPPORT_SYNC_AUTH', { jwt: 'signed.jwt' })
  expect(chat.loadConversation).toHaveBeenCalledWith('default-thread')

  await message('OPEN_CONVERSATION', { uuid: 'notification-thread' })
  expect(chat.loadConversation.mock.calls.map(([uuid]) => uuid)).toEqual(['default-thread', 'notification-thread'])
  expect(chat.currentConversation.uuid).toBe('notification-thread')
  expect(host.querySelector('textarea')).not.toBeNull()
  expect(widget.navigateToChat).toHaveBeenCalledOnce()

  defaultDetail.resolve(false)
  await settle()
  expect(widget.navigateToChat).toHaveBeenCalledOnce()
  expect(host.querySelector('[role="alert"]')).toBeNull()
})
