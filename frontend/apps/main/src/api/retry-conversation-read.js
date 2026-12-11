import { isTransientHTTPError } from '@shared-ui/utils/http.js'

// Only used for reads of the open conversation. Navigation, going offline, or
// backgrounding the app during the backoff should not start another request.
export async function retryConversationRead (request, isCurrent) {
  const canRetry = () => isCurrent() && !document.hidden && navigator.onLine !== false
  try {
    return await request()
  } catch (error) {
    if (!isTransientHTTPError(error) || !canRetry()) throw error
    await new Promise(resolve => setTimeout(resolve, 1000))
    if (!canRetry()) throw error
    return request()
  }
}
