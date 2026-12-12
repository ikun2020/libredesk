import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useInboxStore } from './inbox'

const { getInboxes, emit } = vi.hoisted(() => ({ getInboxes: vi.fn(), emit: vi.fn() }))
vi.mock('@main/api', () => ({ default: { getInboxes } }))
vi.mock('@main/composables/useEmitter', () => ({ useEmitter: () => ({ emit }) }))
vi.mock('@shared-ui/utils/http.js', () => ({ handleHTTPError: error => error }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('shares overlapping reads and caches an empty inbox list', async () => {
  const store = useInboxStore()
  getInboxes.mockResolvedValue({ data: { data: [] } })
  await Promise.all([store.fetchInboxes(), store.fetchInboxes()])
  await store.fetchInboxes()
  expect(getInboxes).toHaveBeenCalledOnce()
})

it('keeps the newest forced refresh and retries initial failures', async () => {
  const store = useInboxStore()
  getInboxes.mockRejectedValueOnce(new Error('offline'))
  await store.fetchInboxes()
  expect(emit).toHaveBeenCalledOnce()
  const stale = Promise.withResolvers()
  getInboxes.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ data: { data: [{ id: 2 }] } })
  const pending = store.fetchInboxes()
  await store.fetchInboxes(true)
  stale.resolve({ data: { data: [{ id: 1 }] } })
  await pending
  expect(store.inboxes).toEqual([{ id: 2 }])
  expect(getInboxes).toHaveBeenCalledTimes(3)
})
