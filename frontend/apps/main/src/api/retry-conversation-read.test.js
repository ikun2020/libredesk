// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { retryConversationRead } from './retry-conversation-read'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each(['leave conversation', 'go offline', 'hide page'])('skips a pending retry on %s', async change => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  let current = true
  const error = { code: 'ERR_NETWORK' }
  const request = vi.fn().mockRejectedValue(error)
  const result = expect(retryConversationRead(request, () => current)).rejects.toBe(error)
  await vi.advanceTimersByTimeAsync(1)
  if (change === 'hide page') hidden.mockReturnValue(true)
  if (change === 'go offline') online.mockReturnValue(false)
  if (change === 'leave conversation') current = false
  await vi.runAllTimersAsync()
  await result
  expect(request).toHaveBeenCalledTimes(1)
})
