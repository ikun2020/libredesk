// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import api from '@widget/api/index.js'
import { useChatStore } from './chat.js'
import { useUserStore } from './user.js'

vi.mock('@widget/api/index.js', () => ({
  default: { getChatConversation: vi.fn(), getOlderChatMessages: vi.fn(), getChatConversations: vi.fn() },
  setApiSessionToken: vi.fn()
}))

const conversationUUID = 'conversation'
const first = '2026-11-17T10:00:00Z'
const second = '2026-11-17T10:01:00Z'
const edited = '2026-11-17T10:02:00.000123Z'
const outdated = '2026-11-17T10:02:00.000122Z'
const message = (uuid, created_at) => ({
  uuid, created_at, content: uuid, content_type: 'text', text_content: uuid,
  author: { id: 1, type: 'agent' }
})
const conversationResponse = (messages) => ({
  data: { data: { conversation: { uuid: conversationUUID }, messages } }
})
const messagePage = (messages, nextBeforeID = 0) => ({
  messages, has_more_messages: nextBeforeID > 0, next_before_id: nextBeforeID
})
const saved = id => ({ ...message(`msg-${id}`, first), id })
const synced = (ids, nextBeforeID, changes = []) => {
  const messages = ids.map(saved)
  const response = conversationResponse(messages)
  Object.assign(response.data.data, messagePage(messages, nextBeforeID), { message_changes: changes })
  return response
}
const older = (ids, nextBeforeID = 0) => ({ data: { data: messagePage(ids.map(saved), nextBeforeID) } })

let chat, original, latest
beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  chat = useChatStore()
  useUserStore().setSessionToken('session')
  original = message('original', first)
  latest = message('latest', second)
  chat.setCurrentConversation({ uuid: conversationUUID })
  chat.replaceMessages([original, latest])
  chat.conversations = [{
    uuid: conversationUUID,
    last_message: latest,
    unread_message_count: 2,
    unread_messages: [latest, original]
  }]
})

test('edits the existing bubble and unread preview without moving the message or adding unread', () => {
  const update = {
    conversation_uuid: conversationUUID,
    uuid: original.uuid,
    content: 'new text',
    text_content: 'new text',
    content_type: 'text',
    updated_at: edited,
    edited_at: edited,
    conversation_last_message: latest,
    unread_message_count: 2
  }
  chat.applyMessageUpdate(update)
  chat.applyMessageUpdate({ ...update, content: 'stale text', updated_at: outdated, edited_at: outdated })

  expect(chat.getCurrentConversationMessages.map(({ content }) => content)).toEqual(['new text', 'latest'])
  expect(chat.getCurrentConversationMessages[0].edited_at).toBe(edited)
  expect(chat.conversations[0].unread_messages[1].text_content).toBe('new text')
  expect(chat.conversations[0].last_message.uuid).toBe(latest.uuid)
  expect(chat.conversations[0].unread_message_count).toBe(2)
})

test('removes a recalled message and its unread preview, keeping the previous message as the summary', () => {
  chat.applyMessageUpdate({
    conversation_uuid: conversationUUID,
    uuid: latest.uuid,
    updated_at: edited,
    recalled_at: edited,
    conversation_last_message: original,
    unread_message_count: 1
  })
  chat.applyMessageUpdate({
    conversation_uuid: conversationUUID,
    uuid: latest.uuid,
    updated_at: outdated,
    edited_at: outdated,
    conversation_last_message: latest,
    unread_message_count: 2
  })

  expect(chat.getCurrentConversationMessages.map(({ uuid }) => uuid)).toEqual([original.uuid])
  expect(chat.conversations[0].unread_messages).toEqual([original])
  expect(chat.conversations[0].last_message).toEqual(original)
  expect(chat.conversations[0].unread_message_count).toBe(1)
})

test('reloads a snapshot that raced a recall', async () => {
  let resolveOldResponse
  api.getChatConversation
    .mockImplementationOnce(() => new Promise((resolve) => { resolveOldResponse = resolve }))
    .mockResolvedValueOnce(conversationResponse([latest]))
  chat.replaceMessages([original])
  const loaded = chat.loadConversation(conversationUUID, true, true)
  chat.applyMessageUpdate({
    conversation_uuid: conversationUUID,
    uuid: original.uuid,
    updated_at: edited,
    recalled_at: edited,
    unread_message_count: 0
  })
  resolveOldResponse(conversationResponse([original]))

  expect(await loaded).toBe(true)
  expect(api.getChatConversation).toHaveBeenCalledTimes(2)
  expect(chat.getCurrentConversationMessages).toEqual([latest])
})

test('a dismissal update invalidates stale unread snapshots and cannot move backward', async () => {
  const dismissal = {
    uuid: conversationUUID,
    reply_preview_dismissed_through: second,
    reply_preview_dismissed_message_id: 2
  }
  const response = (conversation) => ({ data: { data: [conversation] } })
  const stale = { ...chat.conversations[0] }
  let resolveOldResponse
  api.getChatConversations
    .mockImplementationOnce(() => new Promise((resolve) => { resolveOldResponse = resolve }))
    .mockResolvedValueOnce(response({ ...stale, ...dismissal }))

  const loaded = chat.fetchConversations(true, true)
  chat.updateCurrentConversation(dismissal)
  chat.updateCurrentConversation({ ...dismissal, reply_preview_dismissed_message_id: 1 })
  expect(chat.conversations[0].reply_preview_dismissed_message_id).toBe(2)
  resolveOldResponse(response(stale))

  expect(await loaded).toBe(true)
  expect(api.getChatConversations).toHaveBeenCalledTimes(2)
  expect(chat.conversations[0]).toMatchObject({ ...dismissal, unread_message_count: 2 })
})

test('keeps a new reply inside the preview limit when replies share a millisecond', () => {
  chat.conversations[0].unread_messages = [
    { ...latest, id: 3, created_at: edited },
    { ...latest, id: 2, created_at: edited },
    { ...original, id: 1, created_at: outdated }
  ]
  const newest = { ...latest, id: 4, created_at: edited }

  chat.updateConversationListLastMessage(conversationUUID, newest, true)

  expect(chat.conversations[0].unread_messages.map(({ id }) => id)).toEqual([4, 3, 2])
})

test('clears cached history when all messages were recalled while disconnected', async () => {
  api.getChatConversation.mockResolvedValueOnce(conversationResponse([]))

  expect(await chat.loadConversation(conversationUUID, true, true)).toBe(true)
  expect(chat.getCurrentConversationMessages).toEqual([])
})

test('opens with one page and loads older messages in order without duplicates', async () => {
  const recent = Array.from({ length: 30 }, (_, index) => ({ ...latest, uuid: `recent-${index}`, id: index + 2 }))
  const response = conversationResponse(recent.toReversed())
  Object.assign(response.data.data, messagePage(recent.toReversed(), 2))
  api.getChatConversation.mockResolvedValueOnce(response)

  await chat.loadConversation(conversationUUID, true)
  expect(chat.getCurrentConversationMessages).toHaveLength(30)
  expect(api.getOlderChatMessages).not.toHaveBeenCalled()
  expect(chat.hasOlderMessages).toBe(true)

  let resolvePage
  api.getOlderChatMessages.mockImplementationOnce(() => new Promise((resolve) => { resolvePage = resolve }))
  const loading = chat.loadOlderMessages()
  await chat.loadOlderMessages()
  expect(api.getOlderChatMessages).toHaveBeenCalledExactlyOnceWith(conversationUUID, 2)
  resolvePage({ data: { data: messagePage([recent[0], { ...original, id: 1 }]) } })
  await loading

  expect(chat.getCurrentConversationMessages.map(({ id }) => id)).toEqual(
    Array.from({ length: 31 }, (_, index) => index + 1)
  )
  expect(chat.hasOlderMessages).toBe(false)
})

test('discards an older page if the contact changes while it is loading', async () => {
  chat.replaceMessages([latest], messagePage([latest], 2))
  let resolvePage
  api.getOlderChatMessages.mockImplementationOnce(() => new Promise((resolve) => { resolvePage = resolve }))
  const loading = chat.loadOlderMessages()

  chat.setCurrentConversation(null)
  useUserStore().setSessionToken('other-session')
  chat.setCurrentConversation({ uuid: 'other-conversation' })
  chat.replaceMessages([])
  resolvePage({ data: { data: messagePage([original], 1) } })
  await loading

  expect(chat.getCurrentConversationMessages).toEqual([])
  expect(chat.hasOlderMessages).toBe(false)
  expect(chat.messageCache.hasMessage(conversationUUID, original.uuid)).toBe(false)
})

test('reset removes private chat data and invalidates in-flight requests even if the same token returns', async () => {
  const user = useUserStore()
  user.setUserMeta({ user_id: 42, is_visitor: false }, 'support-sync')
  chat.drafts = { [conversationUUID]: 'unsent' }
  chat.preChatDraft = { name: 'previous' }
  chat.handoffDraft = { email: 'previous@example.test' }
  chat.previewUnreadUUID = latest.uuid
  chat.replaceMessages([original], messagePage([original], 2))
  chat.setTypingStatus(conversationUUID, true)
  let list, detail, page, newList
  api.getChatConversations
    .mockImplementationOnce(() => new Promise(resolve => { list = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { newList = resolve }))
  api.getChatConversation.mockImplementationOnce(() => new Promise(resolve => { detail = resolve }))
  api.getOlderChatMessages.mockImplementationOnce(() => new Promise(resolve => { page = resolve }))
  const oldList = chat.fetchConversations(true)
  const oldPage = chat.loadOlderMessages()
  const oldDetail = chat.loadConversation(conversationUUID, true)

  chat.resetSession()
  const newRequest = chat.fetchConversations()
  list({ data: { data: [{ uuid: conversationUUID }] } })
  detail(conversationResponse([original]))
  page({ data: { data: messagePage([original]) } })
  expect(await Promise.all([oldList, oldDetail, oldPage])).toEqual([false, false, null])
  expect(chat.isLoadingConversations).toBe(true)
  expect(chat.currentConversation).toEqual({})
  expect(chat.messageCache.hasConversation(conversationUUID)).toBe(false)
  expect(chat.getConversations).toEqual([])
  expect(chat.previewUnreadUUID).toBeNull()
  expect(chat.isTyping).toBe(false)
  expect([chat.drafts, chat.preChatDraft, chat.handoffDraft]).toEqual([{}, {}, {}])
  newList({ data: { data: [] } })
  expect(await newRequest).toBe(true)
})

test('a verified profile token refresh can finish loading the same account history', async () => {
  const user = useUserStore()
  user.setUserMeta({ user_id: 42, is_visitor: false }, 'support-sync')
  let list, detail
  api.getChatConversations.mockImplementationOnce(() => new Promise(resolve => { list = resolve }))
  api.getChatConversation.mockImplementationOnce(() => new Promise(resolve => { detail = resolve }))
  const listing = chat.fetchConversations(true)
  const loading = chat.loadConversation(conversationUUID, true)
  user.setSessionToken('renewed')
  list({ data: { data: [{ uuid: conversationUUID, last_message: latest }] } })
  detail(conversationResponse([latest]))
  expect(await Promise.all([listing, loading])).toEqual([true, true])
  expect(chat.getCurrentConversationMessages).toEqual([latest])
})

test('refreshes already visible older pages to remove messages recalled while disconnected', async () => {
  chat.replaceMessages([latest], messagePage([latest], 3))
  api.getOlderChatMessages.mockResolvedValueOnce({ data: { data: messagePage([original], 1) } })
  await chat.loadOlderMessages()
  const kept = { ...original, uuid: 'still-visible' }
  const response = conversationResponse([latest])
  Object.assign(response.data.data, messagePage([latest], 3))
  api.getChatConversation.mockResolvedValueOnce(response)
  api.getOlderChatMessages.mockResolvedValueOnce({ data: { data: messagePage([kept]) } })

  await chat.loadConversation(conversationUUID, true, true)

  expect(chat.getCurrentConversationMessages).toEqual([kept, latest])
  expect(chat.hasOlderMessages).toBe(false)
})

test('reconnect applies offline edits and recalls without downloading viewed pages or losing the cursor', async () => {
  chat.replaceMessages([saved(8), saved(7)], messagePage([], 7))
  api.getOlderChatMessages.mockResolvedValueOnce(older([6, 5], 5)).mockResolvedValueOnce(older([4, 3], 3))
  await chat.loadOlderMessages()
  await chat.loadOlderMessages()
  api.getOlderChatMessages.mockClear()
  const purge = vi.spyOn(chat.messageCache, 'purgeConversation')
  api.getChatConversation.mockResolvedValueOnce(synced([9, 8], 8, [
    { ...saved(4), content: 'edited offline', updated_at: edited, edited_at: edited },
    { uuid: 'msg-3', updated_at: edited, recalled_at: edited },
    { uuid: 'msg-6', conversation_uuid: 'different', recalled_at: edited },
    { uuid: 'outside', updated_at: edited, edited_at: edited }
  ]))

  expect(await chat.loadConversation(conversationUUID, true, true)).toBe(true)
  expect(api.getChatConversation).toHaveBeenCalledExactlyOnceWith(conversationUUID, 3)
  expect(api.getOlderChatMessages).not.toHaveBeenCalled()
  expect(purge).not.toHaveBeenCalled()
  expect(chat.getCurrentConversationMessages.map(m => m.id)).toEqual([4, 5, 6, 7, 8, 9])
  expect(chat.getCurrentConversationMessages[0]).toMatchObject({
    content: 'edited offline', edited_at: edited, author: { type: 'agent' }
  })
  expect(chat.conversations[0].unread_message_count).toBe(2)
  api.getOlderChatMessages.mockResolvedValueOnce(older([2, 1]))
  await chat.loadOlderMessages()
  expect(api.getOlderChatMessages).toHaveBeenCalledExactlyOnceWith(conversationUUID, 3)
  expect(chat.hasOlderMessages).toBe(false)
})

test('fills only the gap to the last HTTP page even after its newest message was recalled and a live reply arrived', async () => {
  chat.replaceMessages([saved(6), saved(5), saved(4)], messagePage([], 4))
  chat.addMessageToConversation(conversationUUID, saved(10))
  api.getChatConversation.mockResolvedValueOnce(synced([10, 9], 9, [
    { uuid: 'msg-6', updated_at: edited, recalled_at: edited }
  ]))
  api.getOlderChatMessages.mockResolvedValueOnce(older([8, 7], 7)).mockResolvedValueOnce(older([5, 4], 4))

  expect(await chat.loadConversation(conversationUUID, true, true)).toBe(true)
  expect(api.getOlderChatMessages.mock.calls).toEqual([[conversationUUID, 9], [conversationUUID, 7]])
  expect(chat.getCurrentConversationMessages.map(m => m.id)).toEqual([4, 5, 7, 8, 9, 10])
  api.getChatConversation.mockResolvedValueOnce(synced([10, 9], 9))
  await chat.loadConversation(conversationUUID, true, true)
  expect(api.getOlderChatMessages).toHaveBeenCalledTimes(2)
})

test('switching identity during gap recovery discards the whole response and stops pagination', async () => {
  chat.replaceMessages([saved(3), saved(2)], messagePage([], 2))
  api.getChatConversation.mockResolvedValueOnce(synced([9, 8], 8))
  let finish
  api.getOlderChatMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const restoring = chat.loadConversation(conversationUUID, true, true)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  chat.resetSession()
  useUserStore().setSessionToken('different-token')
  chat.setCurrentConversation({ uuid: 'new-chat' })
  chat.replaceMessages([latest])
  finish(older([7, 6], 6))

  expect(await restoring).toBe(false)
  expect(api.getOlderChatMessages).toHaveBeenCalledExactlyOnceWith(conversationUUID, 8)
  expect(chat.messageCache.hasConversation(conversationUUID)).toBe(false)
  expect(chat.getCurrentConversationMessages).toEqual([latest])
})

test('replays live changes only for the requested conversation while reconnect and older pages overlap', async () => {
  chat.replaceMessages([saved(4), saved(3)], messagePage([], 3))
  let detail, page
  api.getChatConversation.mockImplementationOnce(() => new Promise(resolve => { detail = resolve }))
  api.getOlderChatMessages.mockImplementationOnce(() => new Promise(resolve => { page = resolve }))
  const refreshing = chat.loadConversation(conversationUUID, true, true)
  const scrolling = chat.loadOlderMessages()
  chat.addMessageToConversation('other', saved(20))
  chat.addMessageToConversation(conversationUUID, saved(5))
  chat.applyMessageUpdate({ ...saved(4), content: 'live', conversation_uuid: conversationUUID, updated_at: edited, edited_at: edited })
  chat.applyMessageUpdate({ uuid: 'msg-2', conversation_uuid: conversationUUID, updated_at: edited, recalled_at: edited })
  page(older([2, 1]))
  expect(await scrolling).toBe(true)
  detail(synced([4, 3], 3, [{ ...saved(4), content: 'stale', updated_at: outdated, edited_at: outdated }]))

  expect(await refreshing).toBe(true)
  expect(chat.getCurrentConversationMessages.map(m => m.id)).toEqual([1, 3, 4, 5])
  expect(chat.getCurrentConversationMessages[2].content).toBe('live')
  expect(chat.hasOlderMessages).toBe(false)
  expect(api.getChatConversation).toHaveBeenCalledOnce()
  expect(api.getOlderChatMessages).toHaveBeenCalledOnce()
})

test('text and image placeholders survive snapshots until acknowledged by permanent UUID', async () => {
  const textID = chat.addPendingMessage(conversationUUID, 'hello', 'contact', 42)
  const fileID = chat.addPendingMessage(conversationUUID, 'photo.png', 'contact', 42, [{ name: 'photo.png' }])
  const text = { ...saved(3), author: { type: 'contact', id: 42 } }
  const file = { ...saved(4), author: text.author, attachments: [{ name: 'photo.png' }] }
  api.getChatConversation.mockResolvedValueOnce(conversationResponse([text, latest, original]))
  await chat.loadConversation(conversationUUID, true, true)

  expect(chat.messageCache.getMessage(conversationUUID, textID)).toMatchObject({ status: 'sending', content: 'hello' })
  expect(chat.messageCache.getMessage(conversationUUID, fileID)).toMatchObject({ status: 'uploading', content: 'photo.png' })
  chat.replaceMessage(conversationUUID, textID, text)
  chat.messageCache.removeMessage(conversationUUID, fileID)
  chat.replaceMessage(conversationUUID, fileID, file)
  chat.addMessageToConversation(conversationUUID, file)
  expect(chat.getCurrentConversationMessages).toHaveLength(4)
  expect(chat.getCurrentConversationMessages.filter(m => m.uuid === text.uuid)).toEqual([text])
  expect(chat.getCurrentConversationMessages.filter(m => m.uuid === file.uuid)).toEqual([file])
})

test('a send acknowledged before a stale snapshot returns survives without a second request', async () => {
  const temp = chat.addPendingMessage(conversationUUID, 'hello', 'contact', 42)
  const sent = { ...saved(4), author: { type: 'contact', id: 42 } }
  let resolve
  api.getChatConversation.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const loading = chat.loadConversation(conversationUUID, true, true)
  chat.replaceMessage(conversationUUID, temp, sent)
  const stale = conversationResponse([original])
  stale.data.data.conversation.last_message = original
  resolve(stale)

  expect(await loading).toBe(true)
  expect(chat.getCurrentConversationMessages).toEqual([original, sent])
  expect(chat.conversations[0].last_message.uuid).toBe(sent.uuid)
  expect(api.getChatConversation).toHaveBeenCalledOnce()
})

test('failed sends and acknowledgements from a previous identity never return on the next snapshot', async () => {
  const failed = chat.addPendingMessage(conversationUUID, 'failed', 'visitor', 1)
  chat.removeMessage(conversationUUID, failed)
  chat.replaceMessages([original])
  expect(chat.getCurrentConversationMessages).toEqual([original])
  const old = chat.addPendingMessage(conversationUUID, 'private', 'visitor', 1)
  chat.resetSession()
  chat.setCurrentConversation({ uuid: conversationUUID })
  const fresh = chat.addPendingMessage(conversationUUID, 'new', 'visitor', 2)
  chat.replaceMessage(conversationUUID, old, saved(42))
  api.getChatConversation.mockResolvedValueOnce(conversationResponse([]))
  await chat.loadConversation(conversationUUID, true, true)
  expect(chat.getCurrentConversationMessages.map(m => m.uuid)).toEqual([fresh])
})

test('a busy conversation cannot cause unbounded retries or overwrite another summary', async () => {
  const other = { uuid: 'other', last_message: original }
  const stale = { uuid: conversationUUID, last_message: original }
  api.getChatConversations
    .mockImplementationOnce(async () => {
      chat.addMessageToConversation(conversationUUID, saved(3))
      return { data: { data: [stale] } }
    })
    .mockImplementationOnce(async () => {
      chat.addMessageToConversation(conversationUUID, saved(4))
      return { data: { data: [stale, other] } }
    })

  expect(await chat.fetchConversations(true, true)).toBe(true)
  expect(api.getChatConversations).toHaveBeenCalledTimes(2)
  expect(chat.conversations.map(c => c.last_message.uuid)).toEqual(['msg-4', original.uuid])
})
