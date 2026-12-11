let translate

export function setHTTPErrorTranslator (translator) {
  translate = translator
}

function message (key, fallback, params) {
  const text = translate?.(key, params)
  return text && text !== key ? text : fallback
}

function isCanceled (error) {
  return error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError' || error?.name === 'AbortError'
}

function isTimeout (error) {
  return error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT'
}

export function isTransientHTTPError (error) {
  if (isCanceled(error)) return false
  if (error?.response) return [408, 502, 503, 504].includes(error.response.status)
  return isTimeout(error) || error?.code === 'ERR_NETWORK' || Boolean(error?.request)
}

export function handleHTTPError (error) {
  const resp = {
    status: 'error',
    message: '',
    error_type: 'GeneralException',
    data: null,
    status_code: error?.response?.status ?? null
  }
  if (isCanceled(error)) return { ...resp, canceled: true }

  if (error?.response) {
    const { data, status } = error.response
    resp.message = data?.message || message('http.requestFailed', `Request failed (HTTP ${status}).`, { status })
    if (data?.error_type) return { ...resp, ...data, message: resp.message, status_code: status }
  } else if (isTransientHTTPError(error)) {
    if (globalThis.navigator?.onLine === false) {
      resp.message = message('http.offline', 'Your device is offline.')
    } else if (isTimeout(error)) {
      resp.message = message('http.timeout', 'The server took too long to respond.')
    } else {
      resp.message = message('http.noResponse', 'No response received from the server.')
    }
  } else {
    resp.message = error?.message || message('http.setupFailed', 'Could not start the request.')
  }
  return resp
}
