import { afterEach, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import zh from '../../../i18n/zh-CN.json'
import { handleHTTPError, isTransientHTTPError, setHTTPErrorTranslator } from './http.js'

afterEach(() => {
  setHTTPErrorTranslator(undefined)
  vi.unstubAllGlobals()
})

it('distinguishes timeout, offline and missing response in the selected UI language', () => {
  const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zh } })
  setHTTPErrorTranslator(i18n.global.t)
  expect(handleHTTPError({ code: 'ECONNABORTED' }).message).toBe('等待服务器响应超时。')
  expect(handleHTTPError({ code: 'ERR_NETWORK' }).message).toBe('未收到服务器响应。')
  expect(handleHTTPError({ request: {} }).message).toBe('未收到服务器响应。')
  vi.stubGlobal('navigator', { onLine: false })
  expect(handleHTTPError({ code: 'ERR_NETWORK' }).message).toBe('当前设备已离线。')
})

it.each(['', null, '<html>Bad gateway</html>'])('preserves HTTP status on empty or proxy responses', data => {
  const error = { request: {}, response: { status: 502, data } }
  expect(handleHTTPError(error)).toMatchObject({ status_code: 502, message: 'Request failed (HTTP 502).' })
})

it('keeps server error details and distinguishes them from transport errors', () => {
  const data = { message: 'Permission denied', error_type: 'PermissionException', data: { action: 'send' } }
  const error = { code: 'ERR_NETWORK', request: {}, response: { status: 403, data } }
  expect(handleHTTPError(error)).toMatchObject({ ...data, status_code: 403 })
  expect(isTransientHTTPError(error)).toBe(false)
  expect(isTransientHTTPError(new Error('invalid URL'))).toBe(false)
})

it.each([408, 502, 503, 504])('treats HTTP %i as transient', status => {
  expect(isTransientHTTPError({ response: { status } })).toBe(true)
})

it.each([{ code: 'ERR_CANCELED' }, { name: 'CanceledError' }, { name: 'AbortError' }])('keeps cancellation silent', cause => {
  const error = { request: {}, ...cause }
  expect(handleHTTPError(error)).toMatchObject({ canceled: true, message: '' })
  expect(isTransientHTTPError(error)).toBe(false)
})
