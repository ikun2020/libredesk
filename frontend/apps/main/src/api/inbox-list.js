import api from './index'
import { CONVERSATION_DEFAULT_STATUSES, CONVERSATION_LIST_TYPE } from '@main/constants/conversation'

export const CONV_LIST_PAGE_SIZE = 25
export const sortFieldMap = {
  oldest: { field: 'last_message_at', order: 'asc' },
  newest: { field: 'last_message_at', order: 'desc' },
  started_first: { field: 'created_at', order: 'asc' },
  started_last: { field: 'created_at', order: 'desc' },
  waiting_longest: { field: 'waiting_since', order: 'asc' },
  next_sla_target: { field: 'next_sla_deadline_at', order: 'asc' },
  priority_first: { field: 'priority_id', order: 'desc' }
}

export const inboxStatusFilter = value => ({
  model: 'conversation_statuses', field: 'name', operator: 'equals', value
})

export function listRequestParams (sortField, page, filters) {
  const sort = sortFieldMap[sortField]
  const params = { page, page_size: CONV_LIST_PAGE_SIZE, order_by: 'conversations.' + sort.field, order: sort.order }
  if (filters) params.filters = filters.length ? JSON.stringify(filters) : []
  return params
}

const inboxMethods = {
  [CONVERSATION_LIST_TYPE.ASSIGNED]: 'getAssignedConversations',
  [CONVERSATION_LIST_TYPE.ALL]: 'getAllConversations',
  [CONVERSATION_LIST_TYPE.UNASSIGNED]: 'getUnassignedConversations',
  [CONVERSATION_LIST_TYPE.MENTIONED]: 'getMentionedConversations'
}
let initialRequest

export function discardInitialInbox () {
  initialRequest?.controller.abort()
  initialRequest = undefined
}

export function startInitialInbox (path) {
  discardInitialInbox()
  const type = /^\/inboxes\/(assigned|all|unassigned|mentioned)\/?$/.exec(path)?.[1]
  if (!type) return
  let status, sort
  try {
    status = localStorage.getItem('conversationListStatus') || CONVERSATION_DEFAULT_STATUSES.OPEN
    sort = localStorage.getItem('conversationListSortField')
  } catch { return }
  if (!Object.hasOwn(sortFieldMap, sort)) sort = 'newest'
  const params = listRequestParams(sort, 1, [inboxStatusFilter(status)])
  const controller = new AbortController()
  const request = api[inboxMethods[type]](params, controller.signal)
  // The route can take longer than the API's timeout to load. The consuming
  // store still receives the original result/error and performs its normal recovery.
  request.catch(() => {})
  initialRequest = { type, params: JSON.stringify(params), controller, request, expires: Date.now() + 10_000 }
}

export function requestInboxList (type, params, signal) {
  const initial = initialRequest
  if (initial && initial.type === type && initial.params === JSON.stringify(params) && Date.now() < initial.expires) {
    initialRequest = undefined
    const abort = () => initial.controller.abort()
    if (signal.aborted) abort()
    signal.addEventListener('abort', abort, { once: true })
    return initial.request.finally(() => signal.removeEventListener('abort', abort))
  }
  discardInitialInbox()
  return api[inboxMethods[type]](params, signal)
}
