// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive, ref } from 'vue'
import { useConversationStore } from './conversation'
import { useUsersStore } from '@main/stores/users'
import { useNotificationStore } from '@main/stores/notification'
import { WebSocketClient } from '@main/websocket'

const { api, emit } = vi.hoisted(() => ({ emit: vi.fn(), api: {
  getAllDrafts: vi.fn(),
  getConversationMessage: vi.fn(), getConversationMessages: vi.fn(), updateAssigneeLastSeen: vi.fn(),
  markConversationAsUnread: vi.fn(), getConversation: vi.fn(), getAllConversations: vi.fn(), getUsersCompact: vi.fn(),
  getAssignedConversations: vi.fn(), getTeamUnassignedConversations: vi.fn(),
  updateConversationStatus: vi.fn(), updateAssignee: vi.fn(), removeAssignee: vi.fn(), getSidebarCounts: vi.fn()
} }))
vi.mock('@main/api', () => ({ default: api }))
vi.mock('vue-router', () => ({ useRouter: () => ({
  currentRoute: ref({ name: 'inbox-conversation', params: { uuid: 'conversation-a' } })
}) }))
const testUser = reactive({ userID: 7, user: {}, can: () => true })
vi.mock('@main/stores/user', () => ({ useUserStore: () => testUser }))
vi.mock('@main/composables/useEmitter', () => ({ useEmitter: () => ({ emit }) }))
vi.mock('@main/websocket', async importOriginal => ({
  ...await importOriginal(),
  subscribeToConversation: vi.fn(),
  sendTypingIndicator: vi.fn(),
  subscribeListReplace: vi.fn()
}))
vi.mock('@main/i18n', () => ({ getI18n: () => ({ global: { t: key => key } }) }))
vi.mock('@shared-ui/utils/http.js', async importOriginal => ({
  ...await importOriginal(),
  handleHTTPError: error => error
}))

const oldMessage = { id: 1, uuid: 'old-message', created_at: '2026-01-01T00:00:00Z', type: 'incoming' }
const reply = { id: 2, uuid: 'new-reply', created_at: '2026-01-01T00:00:01Z', type: 'incoming', conversation_uuid: 'conversation-a' }
const activity = { id: 3, uuid: 'activity', created_at: '2026-01-01T00:00:02Z', type: 'activity', conversation_uuid: 'conversation-a' }

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.getSidebarCounts.mockResolvedValue({ data: { data: {} } })
})

const setup = () => {
  const store = useConversationStore()
  store.conversation.data = { uuid: 'conversation-a' }
  store.messages.data.addMessages('conversation-a', [oldMessage], 1, 1)
  store.conversations.data = [{ uuid: 'conversation-a', unread_message_count: 2, last_message_at: reply.created_at }]
  return store
}

describe('draft warmup', () => {
  const draft = { conversation_uuid: 'conversation-a', type: 'reply', content: 'old' }
  it('preserves newer edits and deletions made before the response', async () => {
    const store = setup()
    api.getAllDrafts.mockResolvedValueOnce({ data: { data: [draft, { ...draft, type: 'private_note' }] } })
    const load = store.fetchAllDrafts()
    store.setDraft('conversation-a', 'reply', { content: 'updated' })
    store.removeDraft('conversation-a', 'private_note')
    await load
    expect(store.getDraft('conversation-a', 'reply').content).toBe('updated')
    expect(store.getDraft('conversation-a', 'private_note')).toBeUndefined()
  })

  it('discards previous account drafts and ignores their late responses', async () => {
    const store = setup()
    const oldReady = store.draftsReady
    store.setDraft('conversation-a', 'reply', draft)
    api.getAllDrafts.mockResolvedValueOnce({ data: { data: [draft] } })
    const load = store.fetchAllDrafts()
    try {
      testUser.userID = 8
      expect(store.draftsReady).not.toBe(oldReady)
      await load
      expect(store.conversationHasDraft('conversation-a')).toBe(false)
      api.getAllDrafts.mockResolvedValueOnce({ data: { data: [] } })
      await store.fetchAllDrafts()
      await store.draftsReady
    } finally { testUser.userID = 7 }
  })
})

describe('recovering missed conversation messages', () => {
  const page = (results, page = 1, total_pages = 1) => ({ data: { data: { results, page, total_pages } } })

  it('keeps cached messages during a network failure and recovers on the next visit without a popup', async () => {
    vi.useFakeTimers()
    try {
      const store = setup()
      store.conversations.data[0].last_message_at = oldMessage.created_at
      const timeout = { code: 'ECONNABORTED', message: 'timeout' }
      api.getConversationMessages.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
      const first = store.fetchMessages('conversation-a', false, true)
      const concurrent = store.fetchMessages('conversation-a', false, true)
      await vi.advanceTimersByTimeAsync(3000)
      await Promise.all([first, concurrent])
      expect(api.getConversationMessages).toHaveBeenCalledTimes(2)
      expect(store.conversationMessages).toEqual([oldMessage])
      expect(store.messages.errorMessage).toBe('')
      expect(emit).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: 'destructive' }))

      api.getConversationMessages.mockResolvedValueOnce(page([reply, oldMessage]))
      await store.fetchMessages('conversation-a')
      expect(store.conversationMessages.map(message => message.uuid)).toEqual([oldMessage.uuid, reply.uuid])
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows an initial history failure inline for the selected conversation and clears it on successful retry', async () => {
    const store = setup()
    store.messages.data.purgeConversation('conversation-a')
    const denied = { response: { status: 403 }, message: 'Forbidden' }
    api.getConversationMessages.mockRejectedValueOnce(denied)
    await store.fetchMessages('conversation-a')
    expect(store.messages).toMatchObject({ errorUUID: 'conversation-a', errorMessage: 'Forbidden', fetching: false })
    expect(emit).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ variant: 'destructive' }))
    expect(api.getConversationMessages).toHaveBeenCalledOnce()

    api.getConversationMessages.mockResolvedValueOnce(page([reply]))
    await store.fetchMessages('conversation-a')
    expect(store.messages).toMatchObject({ errorUUID: null, errorMessage: '' })
    expect(store.conversationMessages.map(message => message.uuid)).toEqual([reply.uuid])
  })

  it('finishes a requested history page before syncing newer replies on resume', async () => {
    const store = setup()
    const older = { ...oldMessage, uuid: 'older', created_at: '2025-12-01T00:00:00Z' }
    const pending = Promise.withResolvers()
    api.getConversationMessages.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(page([reply, oldMessage]))
    const history = store.fetchNextMessages()
    store.refreshInboxAfterResume()
    store.refreshInboxAfterResume()
    expect(api.getConversationMessages.mock.calls.map(([, params]) => params.page)).toEqual([2])
    pending.resolve(page([older], 2, 2))
    await history
    await vi.waitFor(() => expect(store.conversationMessages.map(message => message.uuid))
      .toEqual([older.uuid, oldMessage.uuid, reply.uuid]))
    expect(api.getConversationMessages.mock.calls.map(([, params]) => params.page)).toEqual([2, 1])
  })

  it('keeps an explicit pagination failure visible and preserves the previous page cursor', async () => {
    const store = setup()
    api.getConversationMessages.mockRejectedValueOnce({ response: { status: 403 }, message: 'Forbidden' })
    await store.fetchNextMessages()
    expect(store.messages.data.getLastFetchedPage('conversation-a')).toBe(1)
    expect(emit).toHaveBeenCalledWith(expect.anything(), { variant: 'destructive', description: 'Forbidden' })
  })

  it('recovers a reply when the list preview is newer than the cached conversation', async () => {
    const store = setup()
    api.getConversationMessages.mockResolvedValueOnce(page([reply, oldMessage]))

    await store.fetchMessages('conversation-a')

    expect(store.conversationMessages.map(message => message.uuid)).toEqual([oldMessage.uuid, reply.uuid])
    await store.fetchMessages('conversation-a')
    expect(api.getConversationMessages).toHaveBeenCalledTimes(1)
  })

  it('refreshes the open conversation on foreground return even with an unchanged list preview', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      const store = setup()
      store.conversations.data[0].last_message_at = oldMessage.created_at
      const pending = Promise.withResolvers()
      api.getConversationMessages.mockReturnValueOnce(pending.promise)

      store.refreshInboxAfterResume()
      store.refreshInboxAfterResume()
      expect(api.getConversationMessages).toHaveBeenCalledTimes(1)
      expect(store.messages.loading).toBe(false)
      pending.resolve(page([reply, oldMessage]))
      await vi.waitFor(() => expect(store.messages.fetchingLatest).toBe(false))

      expect(store.conversationMessages.map(message => message.uuid)).toEqual([oldMessage.uuid, reply.uuid])
    } finally {
      hidden.mockRestore()
    }
  })

  it('loads enough missed pages to meet the cached history and retains older pages', async () => {
    const store = setup()
    const older = { ...oldMessage, uuid: 'earlier-history', id: 10, created_at: '2025-12-30T00:00:00Z' }
    store.messages.data.addMessages('conversation-a', [older], 2, 2)
    api.getConversationMessages
      .mockResolvedValueOnce(page([activity], 1, 3))
      .mockResolvedValueOnce(page([reply, oldMessage], 2, 3))

    await store.fetchMessages('conversation-a')

    expect(api.getConversationMessages.mock.calls.map(([, params]) => params.page)).toEqual([1, 2])
    expect(store.conversationMessages.map(message => message.uuid)).toEqual([older.uuid, oldMessage.uuid, reply.uuid, activity.uuid])
    expect(store.currentConversationHasMoreMessages).toBe(true)
  })

  it('refreshes edits and recalls on previously loaded chat pages without shifting page offsets', async () => {
    const store = setup()
    store.conversation.data.inbox_channel = 'livechat'
    const older = { ...oldMessage, uuid: 'earlier-chat', content: 'Original' }
    const recalled = { ...oldMessage, created_at: reply.created_at, content: 'Removed' }
    store.messages.data.purgeConversation('conversation-a')
    store.messages.data.addMessages('conversation-a', [recalled], 1, 3)
    store.messages.data.addMessages('conversation-a', [older], 2, 3)
    api.getConversationMessages
      .mockResolvedValueOnce(page([activity], 1, 4))
      .mockResolvedValueOnce(page([{ ...recalled, content: '', recalled_at: '2026-01-01T00:03:00Z' }], 2, 4))
      .mockResolvedValueOnce(page([{ ...older, content: 'Corrected', edited_at: '2026-01-01T00:02:00Z' }], 3, 4))
      .mockResolvedValueOnce(page([{ ...older, uuid: 'oldest-chat', created_at: '2025-12-31T23:58:00Z' }], 4, 4))

    await store.fetchMessages('conversation-a')
    expect(store.conversationMessages).toEqual([expect.objectContaining({ uuid: older.uuid, content: 'Corrected' }), activity])
    await store.fetchNextMessages()
    expect(api.getConversationMessages.mock.calls.map(([, params]) => params.page)).toEqual([1, 2, 3, 4])
    expect(store.conversationMessages.map(message => message.uuid)).toEqual(['oldest-chat', older.uuid, activity.uuid])
  })

  it('clears a deleted private note and its files during staff history replay', async () => {
    const store = setup()
    store.conversation.data.inbox_channel = 'livechat'
    const id = 'conversation-a'
    const note = { ...oldMessage, private: true, content: 'private', attachments: [{ uuid: 'file' }] }
    const cache = store.messages.data
    cache.purgeConversation(id)
    cache.addMessages(id, [reply], 1, 2)
    cache.addMessages(id, [{ ...note }], 2, 2)
    const deleted = { ...note, content: 'Deleted', meta: { deleted_at: reply.created_at }, attachments: null }
    api.getConversationMessages
      .mockResolvedValueOnce({ data: { data: { results: [reply], has_more: true } } })
      .mockResolvedValueOnce({ data: { data: { results: [deleted], has_more: false } } })
    await store.fetchMessages(id)
    cache.mergeMessages(id, [note])
    expect(cache.getMessage(id, note.uuid)).toMatchObject({ content: 'Deleted', attachments: [] })
  })

  it('checks ten cached pages once, applies offline changes and retains the older cursor', async () => {
    const store = setup()
    store.conversation.data.inbox_channel = 'livechat'
    const cache = store.messages.data
    const id = 'conversation-a'
    cache.purgeConversation(id)
    const rows = Array.from({ length: 300 }, (_, i) => ({
      ...oldMessage, uuid: 'row-' + i, id: 400 - i, content: 'before'
    }))
    for (let p = 1; p <= 10; p++) cache.addMessages(id, rows.slice((p - 1) * 30, p * 30), p, 11)
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: {
      results: rows.slice(0, 30), has_more: true, page: 1,
      message_changes: [
        { uuid: rows[223].uuid, edited_at: reply.created_at, content: 'corrected' },
        { uuid: rows[299].uuid, recalled_at: reply.created_at }
      ]
    } } })
    await store.fetchMessages(id)
    expect(api.getConversationMessages).toHaveBeenCalledTimes(1)
    expect(api.getConversationMessages.mock.calls[0][1].sync_from_id).toBe(101)
    expect(store.conversationMessages).toHaveLength(299)
    expect(cache.getMessage(id, rows[223].uuid).content).toBe('corrected')
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { page: 11, results: [oldMessage], has_more: false } } })
    await store.fetchNextMessages()
    expect(api.getConversationMessages.mock.calls[1][1].before_id).toBe(101)
    expect(store.currentConversationHasMoreMessages).toBe(false)
  })

  it('publishes a partial sync immediately but retries the missing gap on the next refresh', async () => {
    const store = setup()
    store.conversation.data.inbox_channel = 'livechat'
    const newest = { data: { data: { results: [activity], page: 1, has_more: true, message_changes: [] } } }
    api.getConversationMessages.mockResolvedValueOnce(newest).mockRejectedValueOnce({ response: { status: 403 } })
    await store.fetchMessages('conversation-a')
    expect(store.conversationMessages.map(m => m.id)).toEqual([1, 3])
    expect(store.hasPendingMessages).toBe(true)
    expect(store.messages.fetchingLatest).toBe(false)
    api.getConversationMessages.mockResolvedValueOnce(newest).mockResolvedValueOnce({
      data: { data: { results: [reply, oldMessage], page: 2, has_more: false } }
    })
    await store.fetchMessages('conversation-a')
    expect(store.conversationMessages.map(m => m.id)).toEqual([1, 2, 3])
    expect(store.hasPendingMessages).toBe(false)
    expect(api.getConversationMessages.mock.calls.map(([, p]) => p.before_id)).toEqual([undefined, 3, undefined, 3])
  })

  it('preserves both offset boundaries on a partial legacy refresh, then resumes older pagination', async () => {
    const store = setup()
    const uuid = 'conversation-a'
    const cache = store.messages.data
    const older = { ...oldMessage, uuid: 'older', id: 4, created_at: '2025-12-30T00:00:00Z' }
    cache.addMessages(uuid, [oldMessage], 1, 2)
    api.getConversationMessages
      .mockResolvedValueOnce(page([activity], 1, 3))
      .mockRejectedValueOnce({ response: { status: 403 } })
    await store.fetchMessages(uuid)
    expect(store.conversationMessages.map(m => m.id)).toEqual([1, 3])
    expect(store.hasPendingMessages).toBe(true)
    expect(cache.getHistoryHead(uuid).id).toBe(1)
    expect(cache.getBeforeID(uuid)).toBe(1)
    expect(cache.getLastFetchedPage(uuid)).toBe(1)

    api.getConversationMessages
      .mockResolvedValueOnce(page([activity], 1, 3))
      .mockResolvedValueOnce(page([reply, oldMessage], 2, 3))
      .mockResolvedValueOnce(page([older], 3, 3))
    await store.fetchMessages(uuid)
    expect(store.conversationMessages.map(m => m.id)).toEqual([1, 2, 3])
    expect(store.hasPendingMessages).toBe(false)
    expect(cache.getHistoryHead(uuid).id).toBe(3)
    expect(store.currentConversationHasMoreMessages).toBe(true)
    await store.fetchNextMessages()
    expect(store.conversationMessages.map(m => m.id)).toEqual([4, 1, 2, 3])
    expect(store.currentConversationHasMoreMessages).toBe(false)
    expect(api.getConversationMessages.mock.calls.map(([, p]) => p.page)).toEqual([1, 2, 1, 2, 3])
  })

  it('ignores older edits and keeps a recall ahead of in-flight history or edit responses', async () => {
    const store = setup()
    const message = { ...oldMessage, conversation_uuid: 'conversation-a' }
    store.messages.data.purgeConversation('conversation-a')
    store.messages.data.addMessages('conversation-a', [{ ...message }], 1, 1)
    const edit = { ...message, content: 'Current', edited_at: '2026-01-01T00:01:00.123456Z' }
    store.mergeMessageUpdate(edit)
    store.mergeMessageUpdate({ ...edit, content: 'Older', edited_at: '2026-01-01T00:01:00.123455Z' })
    expect(store.conversationMessages[0].content).toBe('Current')

    const pending = Promise.withResolvers()
    api.getConversationMessages.mockReturnValueOnce(pending.promise)
    const request = store.fetchMessages('conversation-a', false, true)
    store.mergeMessageUpdate({ ...message, recalled_at: '2026-01-01T00:02:00Z' })
    pending.resolve(page([message]))
    await request
    store.mergeMessageUpdate(edit)
    expect(store.conversationMessages).toEqual([])
  })
})

it('keeps the latest selection in control of loading and renders it as soon as both responses arrive', async () => {
  vi.useFakeTimers()
  try {
    const store = setup()
    const firstDetail = Promise.withResolvers()
    const firstMessages = Promise.withResolvers()
    const nextDetail = Promise.withResolvers()
    const nextMessages = Promise.withResolvers()
    api.getConversation.mockReturnValueOnce(firstDetail.promise).mockReturnValueOnce(nextDetail.promise)
    api.getConversationMessages.mockReturnValueOnce(firstMessages.promise).mockReturnValueOnce(nextMessages.promise)

    const first = Promise.all([store.fetchConversation('conversation-b'), store.fetchMessages('conversation-b')])
    await vi.advanceTimersByTimeAsync(350)
    expect(store.conversation.loading).toBe(true)
    expect(store.messages.loading).toBe(true)

    const next = Promise.all([store.fetchConversation('conversation-c'), store.fetchMessages('conversation-c')])
    await vi.advanceTimersByTimeAsync(350)
    firstDetail.resolve({ data: { data: { uuid: 'conversation-b' } } })
    firstMessages.resolve({ data: { data: { results: [], page: 1, total_pages: 1 } } })
    await first
    expect(store.current.uuid).toBe('conversation-a')
    expect(store.conversation.loading).toBe(true)
    expect(store.messages.loading).toBe(true)

    nextDetail.resolve({ data: { data: { uuid: 'conversation-c' } } })
    nextMessages.resolve({ data: { data: { results: [oldMessage], page: 1, total_pages: 1 } } })
    await next
    expect(store.current.uuid).toBe('conversation-c')
    expect(store.conversationMessages).toEqual([oldMessage])
    expect(store.conversation.loading).toBe(false)
    expect(store.messages.loading).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

describe('inbox list navigation', () => {
  const list = (uuid) => ({ data: { data: {
    results: [{ uuid, status: 'Open', assigned_user_id: 7 }], page: 1, total_pages: 1, total: 1
  } } })

  it('renders the list immediately when a slow request finishes', async () => {
    vi.useFakeTimers()
    try {
      const store = useConversationStore()
      const pending = Promise.withResolvers()
      api.getAssignedConversations.mockReturnValueOnce(pending.promise)
      const request = store.fetchConversationsList(true, 'assigned')

      await vi.advanceTimersByTimeAsync(320)
      expect(store.conversations.loading).toBe(true)
      pending.resolve(list('assigned-conversation'))
      await request

      expect(store.conversations.loading).toBe(false)
      expect(store.conversationsList.map(row => row.uuid)).toEqual(['assigned-conversation'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels the old inbox request and keeps its completion from changing the new list', async () => {
    vi.useFakeTimers()
    try {
      const store = useConversationStore()
      const team = Promise.withResolvers()
      const assigned = Promise.withResolvers()
      api.getTeamUnassignedConversations.mockReturnValueOnce(team.promise)
      api.getAssignedConversations.mockReturnValueOnce(assigned.promise)

      const first = store.fetchConversationsList(true, 'team_unassigned', '21')
      await vi.advanceTimersByTimeAsync(320)
      const second = store.fetchConversationsList(true, 'assigned')
      expect(api.getTeamUnassignedConversations.mock.calls[0][2].aborted).toBe(true)
      expect(api.getAssignedConversations.mock.calls[0][1].aborted).toBe(false)
      expect(store.conversations.teamID).toBe(0)

      await vi.advanceTimersByTimeAsync(320)
      team.resolve(list('team-conversation'))
      await first
      expect(store.conversations.data).toEqual([])
      expect(store.conversations.loading).toBe(true)
      expect(store.conversations.fetching).toBe(true)

      assigned.resolve(list('assigned-conversation'))
      await second
      expect(store.conversations.loading).toBe(false)
      expect(store.conversations.data.map(row => row.uuid)).toEqual(['assigned-conversation'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets the initial list finish before a background refresh runs', async () => {
    const store = useConversationStore()
    const pending = Promise.withResolvers()
    api.getAssignedConversations.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(list('new-conversation'))
    const request = store.fetchConversationsList(true, 'assigned')

    store.refreshConversationList()
    expect(api.getAssignedConversations).toHaveBeenCalledTimes(1)
    expect(api.getAssignedConversations.mock.calls[0][1].aborted).toBe(false)

    pending.resolve(list('assigned-conversation'))
    await request
    expect(api.getAssignedConversations).toHaveBeenCalledTimes(2)
    expect(store.conversations.data.map(row => row.uuid)).toContain('new-conversation')
  })

  it('retries a transient first-page failure once without waiting for the inbox poll', async () => {
    vi.useFakeTimers()
    const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      const store = useConversationStore()
      const timeout = { code: 'ECONNABORTED', message: 'timeout' }
      api.getAssignedConversations.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
      await store.fetchConversationsList(true, 'assigned')
      expect(store.conversations.errorMessage).toBe('timeout')
      await vi.advanceTimersByTimeAsync(3000)
      expect(api.getAssignedConversations).toHaveBeenCalledTimes(2)
      expect(store.conversations.errorMessage).toBe('timeout')
      await vi.advanceTimersByTimeAsync(5000)
      expect(api.getAssignedConversations).toHaveBeenCalledTimes(2)
      api.getAssignedConversations.mockResolvedValueOnce(list('recovered'))
      await store.fetchFirstPageConversations()
      expect(store.conversationsList[0].uuid).toBe('recovered')
    } finally {
      visible.mockRestore()
      vi.useRealTimers()
    }
  })

  it('discards a scheduled retry when the operator changes inbox and does not retry a permission error', async () => {
    vi.useFakeTimers()
    const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      const store = useConversationStore()
      api.getAssignedConversations.mockRejectedValueOnce({ code: 'ERR_NETWORK', message: 'offline' })
      await store.fetchConversationsList(true, 'assigned')
      api.getAllConversations.mockRejectedValueOnce({ response: { status: 403 }, message: 'Forbidden' })
      await store.fetchConversationsList(true, 'all')
      await vi.advanceTimersByTimeAsync(5000)
      expect(api.getAssignedConversations).toHaveBeenCalledOnce()
      expect(api.getAllConversations).toHaveBeenCalledOnce()
      expect(store.conversations.errorMessage).toBe('Forbidden')
    } finally {
      visible.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('opening a conversation during a network interruption', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('retries a failed detail read once, then restores the detail when the connection returns', async () => {
    const store = useConversationStore()
    const failure = { code: 'ECONNABORTED', message: 'timeout' }
    const detail = { data: { data: { uuid: 'conversation-a' } } }
    api.getConversation.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure).mockResolvedValueOnce(detail)
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [], page: 1, total_pages: 1 } } })

    const read = store.fetchConversation('conversation-a')
    await vi.advanceTimersByTimeAsync(1500)
    await read
    expect(api.getConversation).toHaveBeenCalledTimes(2)
    expect(store.conversation.errorMessage).toBeTruthy()

    store.refreshInboxAfterResume()
    store.refreshInboxAfterResume()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.getConversation).toHaveBeenCalledTimes(3)
    expect(store.current.uuid).toBe('conversation-a')
    expect(store.conversation.errorMessage).toBe('')
  })

  it('leaves permission errors visible without automatically retrying the detail read', async () => {
    const store = useConversationStore()
    api.getConversation.mockRejectedValueOnce({ response: { status: 403 }, message: 'Forbidden' })
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [], page: 1, total_pages: 1 } } })
    await store.fetchConversation('conversation-a')
    store.refreshInboxAfterResume()
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.getConversation).toHaveBeenCalledTimes(1)
    expect(store.conversation.errorMessage).toBeTruthy()
  })
})

describe('conversation contact display name', () => {
  it('shows a synced email on the existing conversation when the visitor has the default name', () => {
    const store = setup()
    const current = { type: 'visitor', first_name: 'Visitor', last_name: '', email: null }
    store.conversation.data.contact = { ...current }

    expect(store.currentContactName).toBe('Visitor')

    const email = 'customer@example.com'
    store.conversation.data.contact.email = email
    expect(store.currentContactName).toBe(email)
    expect(store.conversation.data.contact.first_name).toBe('Visitor')
  })

  it.each([
    ['visitor', 'Lin', '', 'Lin'],
    ['visitor', 'Visitor', 'Lin', 'Visitor Lin'],
    ['contact', 'Visitor', '', 'Visitor']
  ])('preserves the name of a %s named %s %s', (type, first_name, last_name, expected) => {
    const store = setup()
    const contact = { type, first_name, last_name, email: 'customer@example.com' }
    store.conversation.data.contact = { ...contact }

    expect(store.currentContactName).toBe(expected)
  })
})

describe('conversation assignees', () => {
  const agent = { id: 2194, first_name: 'Agent', last_name: 'One', avatar_url: '/avatar.png', type: 'agent', availability_status: 'online' }

  it('loads list assignees and preserves selected agent labels without an id lookup', async () => {
    const store = useConversationStore()
    const users = useUsersStore()
    api.getAllConversations.mockResolvedValueOnce({ data: { data: {
      results: [{ uuid: 'conversation-a', assigned_user_id: agent.id, assignee: agent }],
      page: 1, total_pages: 1, total: 1
    } } })

    await store.fetchConversationsList(false, 'all')
    await users.ensureUserIDs([agent.id])

    expect(store.conversations.data).toHaveLength(1)
    expect(users.options).toContainEqual(expect.objectContaining({ value: '2194', label: 'Agent One', avatar_url: '/avatar.png' }))
    expect(api.getUsersCompact).not.toHaveBeenCalled()
  })

  it('loads the assignee when opening a conversation directly', async () => {
    const store = useConversationStore()
    const users = useUsersStore()
    api.getConversation.mockResolvedValueOnce({ data: { data: { uuid: 'conversation-a', assigned_user_id: agent.id, assignee: agent } } })

    await store.fetchConversation('conversation-a')
    await users.ensureUserIDs([agent.id])

    expect(users.users).toEqual([agent])
    expect(api.getUsersCompact).not.toHaveBeenCalled()
  })

  it.each(['new_conversation', 'new_message'])('uses assignee details from %s events without an id lookup', async type => {
    const store = setup()
    const users = useUsersStore()
    const client = new WebSocketClient()
    client.socket = {}
    vi.spyOn(store, 'refreshSidebarCounts').mockImplementation(() => {})
    vi.spyOn(store, 'updateConversationMessage').mockResolvedValue()
    const payload = { uuid: 'conversation-a', assigned_user_id: agent.id, assignee: agent }

    client.handleMessage({ target: client.socket, data: JSON.stringify({
      type, data: type === 'new_message' ? { ...reply, conversation: payload } : payload
    }) })
    await users.ensureUserIDs([agent.id])

    expect(users.users).toEqual([agent])
    expect(store.conversations.data[0].assigned_user_id).toBe(agent.id)
    expect(api.getUsersCompact).not.toHaveBeenCalled()
  })

  it('handles unassignment without adding an empty agent or changing another agent', () => {
    const store = setup()
    const users = useUsersStore()
    store.handleConvPush({ uuid: 'conversation-a', assigned_user_id: agent.id, assignee: { ...agent } })
    store.handleConvPush({ uuid: 'conversation-a', assigned_user_id: null, assignee: null })

    expect(store.conversations.data[0].assigned_user_id).toBeNull()
    expect(users.users).toEqual([agent])
    expect(api.getUsersCompact).not.toHaveBeenCalled()
  })
})

describe('conversation changes during navigation', () => {
  it('keeps a successful status change on its original conversation', async () => {
    const store = setup()
    const notifications = useNotificationStore()
    const markRead = vi.spyOn(notifications, 'markAssignmentAsReadForConversation')
    store.conversation.data.status = 'Open'
    let finish
    api.updateConversationStatus.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))

    const pending = store.updateStatus('conversation-a', 'Resolved')
    expect(store.conversation.data.status).toBe('Resolved')
    store.conversation.data = { uuid: 'conversation-b', status: 'Open' }
    finish()
    await pending

    expect(api.updateConversationStatus).toHaveBeenCalledExactlyOnceWith('conversation-a', { status: 'Resolved' })
    expect(store.conversation.data).toEqual({ uuid: 'conversation-b', status: 'Open' })
    expect(markRead).toHaveBeenCalledExactlyOnceWith('conversation-a')
  })

  it('keeps the next conversation unchanged when an earlier status request fails', async () => {
    const store = setup()
    const markRead = vi.spyOn(useNotificationStore(), 'markAssignmentAsReadForConversation')
    store.conversation.data.status = 'Open'
    let fail
    api.updateConversationStatus.mockImplementationOnce(() => new Promise((resolve, reject) => { fail = reject }))

    const pending = store.updateStatus('conversation-a', 'Resolved')
    store.conversation.data = { uuid: 'conversation-b', status: 'Snoozed' }
    fail(new Error('offline'))
    await pending

    expect(store.conversation.data).toEqual({ uuid: 'conversation-b', status: 'Snoozed' })
    expect(markRead).not.toHaveBeenCalled()
  })

  it('restores the previous status after a failure while the conversation stays open', async () => {
    const store = setup()
    store.conversation.data.status = 'Open'
    api.updateConversationStatus.mockRejectedValueOnce(new Error('offline'))

    await store.updateStatus('conversation-a', 'Resolved')

    expect(store.conversation.data.status).toBe('Open')
  })

  it('uses the requested conversation when another conversation is already open', async () => {
    const store = setup()
    store.conversation.data = { uuid: 'conversation-b', status: 'Open' }
    api.updateConversationStatus.mockResolvedValueOnce()

    await store.updateStatus('conversation-a', 'Resolved')

    expect(api.updateConversationStatus).toHaveBeenCalledExactlyOnceWith('conversation-a', { status: 'Resolved' })
    expect(store.conversation.data).toEqual({ uuid: 'conversation-b', status: 'Open' })
  })

  it.each(['user', 'team'])('keeps a pending %s assignment on its original conversation', async type => {
    const store = setup()
    store.conversation.data = { uuid: 'conversation-a', assigned_user_id: 7, assigned_team_id: 3 }
    const original = store.conversation.data
    let finish
    api.updateAssignee.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))

    const pending = store.updateAssignee(type, { assignee_id: 12 })
    store.conversation.data = { uuid: 'conversation-b', assigned_user_id: 8, assigned_team_id: 4 }
    finish()
    await pending

    expect(api.updateAssignee).toHaveBeenCalledExactlyOnceWith('conversation-a', type, { assignee_id: 12 })
    expect(original[`assigned_${type}_id`]).toBe(12)
    if (type === 'team') expect(original.assigned_user_id).toBeNull()
    expect(store.conversation.data).toEqual({ uuid: 'conversation-b', assigned_user_id: 8, assigned_team_id: 4 })
  })

  it.each(['user', 'team'])('keeps a pending %s removal on its original conversation', async type => {
    const store = setup()
    store.conversation.data = { uuid: 'conversation-a', assigned_user_id: 7, assigned_team_id: 3 }
    const original = store.conversation.data
    let finish
    api.removeAssignee.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))

    const pending = store.removeAssignee(type)
    store.conversation.data = { uuid: 'conversation-b', assigned_user_id: 8, assigned_team_id: 4 }
    finish()
    await pending

    expect(api.removeAssignee).toHaveBeenCalledExactlyOnceWith('conversation-a', type)
    expect(original[`assigned_${type}_id`]).toBeNull()
    expect(store.conversation.data).toEqual({ uuid: 'conversation-b', assigned_user_id: 8, assigned_team_id: 4 })
  })
})

describe('outgoing reply confirmation', () => {
  const conversationUUID = 'conversation-a'
  const outgoing = { ...reply, type: 'outgoing', status: 'pending', content: 'Saved reply' }
  const addReply = store => store.addPendingMessage(conversationUUID, 'Draft reply', false, { id: 7 })
  const getReply = store => store.messages.data.getMessage(conversationUUID, outgoing.uuid)
  const statusEvent = status => ({ conversation_uuid: conversationUUID, uuid: outgoing.uuid, status })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('recovers an early status push after the send response supplies the UUID', async () => {
    const store = setup()
    const tempUUID = addReply(store)
    store.mergeMessageUpdate(statusEvent('sent'))
    store.replacePendingMessage(conversationUUID, tempUUID, outgoing)
    api.getConversationMessage.mockResolvedValueOnce({ data: { data: { ...outgoing, status: 'sent' } } })

    await vi.advanceTimersByTimeAsync(1000)

    expect(api.getConversationMessage).toHaveBeenCalledExactlyOnceWith(conversationUUID, outgoing.uuid)
    expect(store.conversationMessages.map(m => m.uuid)).toEqual([oldMessage.uuid, outgoing.uuid])
    expect(getReply(store)).toMatchObject({ status: 'sent', render_key: tempUUID, content: outgoing.content })
  })

  it('keeps WebSocket status and metadata when the echo arrives before the send response', async () => {
    const store = setup()
    const tempUUID = addReply(store)
    await store.updateConversationMessage({ ...outgoing, echo_id: tempUUID })
    store.mergeMessageUpdate({ ...statusEvent('failed'), meta: { provider_failure_reason: 'Provider response' } })
    store.replacePendingMessage(conversationUUID, tempUUID, { ...outgoing, meta: { echo_id: tempUUID } })

    await vi.advanceTimersByTimeAsync(1000)

    expect(api.getConversationMessage).not.toHaveBeenCalled()
    expect(getReply(store)).toMatchObject({
      status: 'failed', render_key: tempUUID, content: outgoing.content,
      meta: { echo_id: tempUUID, provider_failure_reason: 'Provider response' }
    })
  })

  it('recovers the status from the echo alone when the terminal push is missing', async () => {
    const store = setup()
    const tempUUID = addReply(store)
    await store.updateConversationMessage({ ...outgoing, echo_id: tempUUID })
    api.getConversationMessage.mockResolvedValueOnce({ data: { data: { ...outgoing, status: 'sent' } } })

    await vi.advanceTimersByTimeAsync(1000)

    expect(api.getConversationMessage).toHaveBeenCalledExactlyOnceWith(conversationUUID, outgoing.uuid)
    expect(getReply(store)).toMatchObject({ status: 'sent', render_key: tempUUID })
  })

  it('does not overwrite a WebSocket status that arrives during the status lookup', async () => {
    const store = setup()
    store.replacePendingMessage(conversationUUID, addReply(store), outgoing)
    let finish
    api.getConversationMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await vi.advanceTimersByTimeAsync(1000)
    store.mergeMessageUpdate(statusEvent('failed'))

    finish({ data: { data: { ...outgoing, status: 'sent' } } })
    await vi.advanceTimersByTimeAsync(0)

    expect(getReply(store).status).toBe('failed')
  })

  it('checks an explicitly retried reply and discards the previous attempt status', async () => {
    const store = setup()
    store.replacePendingMessage(conversationUUID, addReply(store), outgoing)
    let finishFirstCheck
    api.getConversationMessage
      .mockImplementationOnce(() => new Promise(resolve => { finishFirstCheck = resolve }))
      .mockResolvedValueOnce({ data: { data: { ...outgoing, status: 'sent' } } })

    await vi.advanceTimersByTimeAsync(1000)
    store.mergeMessageUpdate(statusEvent('failed'))
    store.mergeMessageUpdate(statusEvent('pending'))
    finishFirstCheck({ data: { data: { ...outgoing, status: 'failed' } } })
    await vi.advanceTimersByTimeAsync(0)

    expect(getReply(store).status).toBe('pending')
    await vi.advanceTimersByTimeAsync(1000)
    expect(getReply(store).status).toBe('sent')
    expect(api.getConversationMessage).toHaveBeenCalledTimes(2)
  })

  it('shows a persisted reply after its temporary bubble has expired', async () => {
    const store = setup()
    const tempUUID = addReply(store)
    await vi.advanceTimersByTimeAsync(10000)
    expect(store.messages.data.hasMessage(conversationUUID, tempUUID)).toBe(false)

    store.replacePendingMessage(conversationUUID, tempUUID, { ...outgoing, status: 'sent' })

    expect(getReply(store).status).toBe('sent')
  })

  it('ends the status checks without assuming delivery and accepts a later WebSocket update', async () => {
    const store = setup()
    store.replacePendingMessage(conversationUUID, addReply(store), outgoing)
    api.getConversationMessage
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { data: outgoing } })
      .mockResolvedValueOnce({ data: { data: outgoing } })

    await vi.advanceTimersByTimeAsync(30000)

    expect(api.getConversationMessage).toHaveBeenCalledTimes(3)
    expect(getReply(store)).toMatchObject({ status: 'pending', status_check_timed_out: true })
    store.mergeMessageUpdate(statusEvent('pending'))
    await vi.advanceTimersByTimeAsync(30000)
    expect(api.getConversationMessage).toHaveBeenCalledTimes(3)
    expect(getReply(store).status_check_timed_out).toBe(true)
    store.mergeMessageUpdate(statusEvent('sent'))
    expect(getReply(store)).toMatchObject({ status: 'sent', status_check_timed_out: false })
  })
})

describe('conversation read state', () => {
  it('blocks acknowledgements while an earlier reply body is still loading', async () => {
    const store = setup()
    let finish
    api.getConversationMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const incoming = store.updateConversationMessage(reply)
    await store.updateConversationMessage(activity)
    expect(store.conversationMessages.at(-1).uuid).toBe('activity')
    expect(store.hasPendingMessages).toBe(true)
    finish({ data: { data: reply } })
    await incoming
    expect(store.hasPendingMessages).toBe(false)
  })

  it('keeps failed message loads unread until refreshed successfully', async () => {
    const store = setup()
    api.getConversationMessage.mockRejectedValueOnce(new Error('offline'))
    api.getConversationMessages.mockRejectedValueOnce(new Error('offline'))
    await store.updateConversationMessage(reply)
    await store.updateConversationMessage(activity)
    expect(store.hasPendingMessages).toBe(true)
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [oldMessage, reply, activity] } } })
    await store.fetchMessages('conversation-a')
    expect(store.hasPendingMessages).toBe(false)
  })

  it('recovers a missing single-message response from the latest page', async () => {
    const store = setup()
    api.getConversationMessage.mockResolvedValueOnce({ data: { data: null } })
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [oldMessage, reply] } } })
    await store.updateConversationMessage(reply)
    expect(store.hasPendingMessages).toBe(false)
    expect(store.conversationMessages.at(-1).uuid).toBe(reply.uuid)
  })

  it('stops blocking acknowledgements when a refresh shows the message no longer exists', async () => {
    const store = setup()
    api.getConversationMessage.mockRejectedValueOnce(new Error('not found'))
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [oldMessage] } } })
    await store.updateConversationMessage(reply)
    expect(store.hasPendingMessages).toBe(false)
  })

  it('clears the list badge only when the read reaches the last message', () => {
    const store = setup()
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: oldMessage.created_at, read_version: 1 })
    expect(store.conversations.data[0].unread_message_count).toBe(2)
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 2 })
    expect(store.conversations.data[0].unread_message_count).toBe(0)
  })

  it('keeps an acknowledged cached reply read when its broadcasts arrive late', async () => {
    const store = setup()
    store.messages.data.addMessage('conversation-a', reply)
    api.updateAssigneeLastSeen.mockResolvedValueOnce({ data: { data: {
      conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 1
    } } })
    await store.updateAssigneeLastSeen('conversation-a', reply.uuid)
    const client = new WebSocketClient()
    client.socket = {}

    for (const message of [oldMessage, reply, reply]) {
      client.handleMessage({ target: client.socket, data: JSON.stringify({
        type: 'new_message', data: { ...message, conversation_uuid: 'conversation-a' }
      }) })
    }

    expect(store.conversations.data[0].unread_message_count).toBe(0)
    expect(api.getConversationMessage).not.toHaveBeenCalled()
  })

  it('keeps the latest cutoff when read events arrive out of order', () => {
    const store = setup()
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 2 })
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: oldMessage.created_at, read_version: 1 })
    store.incrementUnread('conversation-a', reply.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(0)
    store.incrementUnread('conversation-a', activity.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(1)
  })

  it.each([7, '7'])('keeps the sender unread count stable for replies and private notes (sender: %s)', senderID => {
    const store = setup()
    const client = new WebSocketClient()
    client.socket = {}
    vi.spyOn(store, 'updateConversationMessage').mockResolvedValue()
    for (const privateNote of [false, true]) {
      client.handleMessage({ target: client.socket, data: JSON.stringify({
        type: 'new_message', data: {
          ...reply, type: 'outgoing', sender_type: 'agent', sender_id: senderID,
          private: privateNote, conversation_uuid: 'conversation-a'
        }
      }) })
      expect(store.conversations.data[0].unread_message_count).toBe(2)
    }
    expect(store.updateConversationMessage).toHaveBeenCalledTimes(2)
  })

  it.each([
    { sender_type: 'agent', sender_id: 8 },
    { sender_type: 'contact', sender_id: 7 },
    { sender_type: 'agent', sender_id: 0 },
    { sender_type: 'agent' }
  ])('keeps unread updates for messages that cannot be identified as the sender own message (%j)', sender => {
    const store = setup()
    const client = new WebSocketClient()
    client.socket = {}
    vi.spyOn(store, 'updateConversationMessage').mockResolvedValue()
    client.handleMessage({ target: client.socket, data: JSON.stringify({
      type: 'new_message', data: { ...reply, ...sender, conversation_uuid: 'conversation-a' }
    }) })
    expect(store.conversations.data[0].unread_message_count).toBe(3)
  })

  it('preserves a read event received before the conversation enters the list', () => {
    const store = setup()
    const [row] = store.conversations.data
    store.conversations.data = []
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 1 })
    store.conversations.data = [{ ...row, unread_message_count: 0 }]
    store.incrementUnread('conversation-a', reply.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(0)
  })

  it('increments unread messages in conversations without a saved cutoff', () => {
    const store = setup()
    store.incrementUnread('conversation-a', reply.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(3)
    store.incrementUnread('missing-conversation', reply.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(3)
  })

  it('keeps mark unread after an older read event and accepts a fresh reread', async () => {
    const store = setup()
    const read = { conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 10 }
    const unread = { ...read, last_seen_at: oldMessage.created_at, read_version: 11, is_unread: true }
    store.applyConversationRead(read)
    api.markConversationAsUnread.mockResolvedValueOnce({ data: { data: unread } })

    await store.markAsUnread('conversation-a')
    expect(store.conversations.data[0].unread_message_count).toBe(1)
    store.applyConversationRead(read)
    store.applyConversationRead({ ...read, last_seen_at: oldMessage.created_at, read_version: 9 })
    expect(store.conversations.data[0].unread_message_count).toBe(1)

    store.applyConversationRead({ ...read, read_version: 12 })
    expect(store.conversations.data[0].unread_message_count).toBe(0)
    store.applyConversationRead(unread)
    expect(store.conversations.data[0].unread_message_count).toBe(0)
  })

  it('ignores a delayed mark unread response after a newer read event', async () => {
    const store = setup()
    let finishUnread
    api.markConversationAsUnread.mockImplementationOnce(() => new Promise(resolve => { finishUnread = resolve }))
    const pending = store.markAsUnread('conversation-a')
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 3 })
    finishUnread({ data: { data: {
      conversation_uuid: 'conversation-a', last_seen_at: oldMessage.created_at, read_version: 2, is_unread: true
    } } })
    await pending
    expect(store.conversations.data[0].unread_message_count).toBe(0)
  })

  it('applies mark unread from another tab and resets the cutoff', () => {
    const store = setup()
    store.applyConversationRead({ conversation_uuid: 'conversation-a', last_seen_at: reply.created_at, read_version: 1 })
    const client = new WebSocketClient()
    client.socket = {}
    client.handleMessage({ target: client.socket, data: JSON.stringify({ type: 'conversation_read', data: {
      conversation_uuid: 'conversation-a', last_seen_at: oldMessage.created_at, read_version: 2, is_unread: true
    } }) })
    expect(store.conversations.data[0].unread_message_count).toBe(1)
    store.incrementUnread('conversation-a', activity.created_at)
    expect(store.conversations.data[0].unread_message_count).toBe(2)
  })

  it.each([false, true])('retains an arriving reply while the first page loads (page includes reply: %s)', async includesReply => {
    const store = setup()
    store.messages.data.purgeConversation('conversation-a')
    let finishPage
    api.getConversationMessages.mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve }))
    api.getConversationMessage.mockResolvedValueOnce({ data: { data: reply } })
    const firstPage = store.fetchMessages('conversation-a')

    await store.updateConversationMessage(reply)
    expect(store.conversationMessages.map(message => message.uuid)).toEqual([reply.uuid])
    expect(store.hasPendingMessages).toBe(false)
    expect(store.messages.fetching).toBe(true)
    expect(store.messages.data.getLastFetchedPage('conversation-a')).toBe(0)

    finishPage({ data: { data: { results: includesReply ? [oldMessage, reply] : [oldMessage], page: 1, total_pages: 2 } } })
    await firstPage
    expect(store.conversationMessages.map(message => message.uuid)).toEqual([oldMessage.uuid, reply.uuid])
    expect(store.messages.data.getLastFetchedPage('conversation-a')).toBe(1)
    expect(store.currentConversationHasMoreMessages).toBe(true)
  })

  it('loads history when only a live reply has been cached', async () => {
    const store = setup()
    store.messages.data.purgeConversation('conversation-a')
    api.getConversationMessage.mockResolvedValueOnce({ data: { data: reply } })
    await store.updateConversationMessage(reply)
    api.getConversationMessages.mockResolvedValueOnce({ data: { data: { results: [oldMessage], page: 1, total_pages: 1 } } })
    await store.fetchMessages('conversation-a')
    expect(api.getConversationMessages).toHaveBeenCalledWith('conversation-a', { page: 1, page_size: 30, cursor: true })
    expect(store.conversationMessages.map(message => message.uuid)).toEqual([oldMessage.uuid, reply.uuid])
  })
})
