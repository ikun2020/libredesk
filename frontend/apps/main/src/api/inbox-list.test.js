// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import api from './index'
import { discardInitialInbox, startInitialInbox, requestInboxList } from './inbox-list'

vi.mock('./index', () => ({
  default: { getAssignedConversations: vi.fn(), getAllConversations: vi.fn() }
}))

afterEach(() => {
  discardInitialInbox()
  localStorage.clear()
  vi.resetAllMocks()
  vi.useRealTimers()
})

it('reuses the exact authorized request once, including a custom status and sort', async () => {
  const pending = Promise.withResolvers()
  api.getAssignedConversations.mockReturnValueOnce(pending.promise)
  localStorage.setItem('conversationListStatus', 'Needs review')
  localStorage.setItem('conversationListSortField', 'waiting_longest')
  startInitialInbox('/inboxes/assigned')
  const [params] = api.getAssignedConversations.mock.calls[0]
  expect(params).toEqual({
    page: 1, page_size: 25, order_by: 'conversations.waiting_since', order: 'asc',
    filters: JSON.stringify([{ model: 'conversation_statuses', field: 'name', operator: 'equals', value: 'Needs review' }])
  })
  const signal = new AbortController().signal
  const first = requestInboxList('assigned', params, signal)
  pending.resolve('first')
  await expect(first).resolves.toBe('first')
  expect(api.getAssignedConversations).toHaveBeenCalledTimes(1)
  api.getAssignedConversations.mockResolvedValueOnce('new')
  await expect(requestInboxList('assigned', params, signal)).resolves.toBe('new')
})

it.each(['different inbox', 'changed filters', 'expired', 'navigated away'])('discards a preload when %s', async cause => {
  vi.useFakeTimers()
  api.getAssignedConversations.mockResolvedValue('cached')
  api.getAllConversations.mockResolvedValue('live')
  startInitialInbox('/inboxes/assigned/')
  const [params, early] = api.getAssignedConversations.mock.calls[0]
  api.getAssignedConversations.mockResolvedValue('live')
  if (cause === 'expired') vi.advanceTimersByTime(10_001)
  if (cause === 'navigated away') discardInitialInbox()
  const type = cause === 'different inbox' ? 'all' : 'assigned'
  const current = cause === 'changed filters' ? { ...params, filters: '[]' } : params
  await expect(requestInboxList(type, current, new AbortController().signal)).resolves.toBe('live')
  expect(early.aborted).toBe(true)
})

it('does not start on a login, deep link, team or view route and honors normal store cancellation', async () => {
  for (const path of ['/', '/reset-password', '/inboxes/teams/2', '/inboxes/views/1', '/inboxes/all/conversation/one']) {
    startInitialInbox(path)
  }
  expect(api.getAllConversations).not.toHaveBeenCalled()
  expect(api.getAssignedConversations).not.toHaveBeenCalled()
  const pending = Promise.withResolvers()
  api.getAllConversations.mockReturnValueOnce(pending.promise)
  startInitialInbox('/inboxes/all')
  const [params, early] = api.getAllConversations.mock.calls[0]
  const current = new AbortController()
  const request = requestInboxList('all', params, current.signal)
  current.abort()
  expect(early.aborted).toBe(true)
  pending.reject(new Error('aborted'))
  await expect(request).rejects.toThrow('aborted')
})
