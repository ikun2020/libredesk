export const imagePreviewCacheKey = Symbol('widget image preview cache')

const CACHE_TTL_MS = 2 * 60 * 60 * 1000
const MAX_ENTRIES = 16
const MAX_BYTES = 16 * 1024 * 1024
export const MAX_PREVIEW_BYTES = 4 * 1024 * 1024
const PREVIEW_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function isCacheablePreviewBlob(blob) {
  return blob instanceof Blob && PREVIEW_TYPES.has(blob.type) &&
    blob.size > 0 && blob.size <= MAX_PREVIEW_BYTES
}

export function cacheablePreviewURL(preview, original) {
  if (typeof preview !== 'string' || !preview) return ''
  try {
    const url = new URL(preview, window.location.href)
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== window.location.origin ||
        url.username || url.password || url.href === new URL(original, window.location.href).href) return ''
    return url.href
  } catch {
    return ''
  }
}

function previewExpiry(url, now) {
  const params = new URL(url).searchParams
  const expiresAt = now + CACHE_TTL_MS
  if (!params.has('sig')) return expiresAt
  const signatureExpiry = Number(params.get('exp')) * 1000
  return Number.isFinite(signatureExpiry) ? Math.min(expiresAt, signatureExpiry) : now
}

export function createImagePreviewCache() {
  const entries = new Map()
  let bytes = 0
  let timer
  let generation = 0

  function remove(url) {
    const entry = entries.get(url)
    if (!entry) return
    entries.delete(url)
    bytes -= entry.blob.size
  }

  function purgeExpired() {
    clearTimeout(timer)
    const now = Date.now()
    let nextExpiry = Infinity
    for (const [url, entry] of entries) {
      if (entry.expiresAt <= now) remove(url)
      else nextExpiry = Math.min(nextExpiry, entry.expiresAt)
    }
    timer = nextExpiry === Infinity ? undefined : setTimeout(purgeExpired, nextExpiry - now)
  }

  return {
    get generation() { return generation },
    get(url) {
      const entry = entries.get(url)
      if (!entry) return null
      if (entry.expiresAt > Date.now()) return entry.blob
      remove(url)
      return null
    },
    add(url, blob) {
      if (!url || !isCacheablePreviewBlob(blob)) return
      const now = Date.now()
      const expiresAt = previewExpiry(url, now)
      if (expiresAt <= now) return
      purgeExpired()
      if (entries.has(url)) return
      while (entries.size >= MAX_ENTRIES || bytes + blob.size > MAX_BYTES) {
        remove(entries.keys().next().value)
      }
      entries.set(url, { blob, expiresAt })
      bytes += blob.size
      purgeExpired()
    },
    remove,
    clear() {
      generation++
      entries.clear()
      bytes = 0
      clearTimeout(timer)
      timer = undefined
    }
  }
}
