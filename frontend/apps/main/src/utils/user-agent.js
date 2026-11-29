export function formatUserAgent(ua) {
  if (!ua) return ''

  const browser = ua.match(/(Chrome|Firefox|Safari|Edge|Opera|MSIE|Trident)[/\s](\d+)/i)
  // Android UAs often advertise Linux before the Android version.
  const os = /\bAndroid\b/i.test(ua)
    ? 'Android'
    : ua.match(/(Windows|Mac OS X|Linux|iOS|iPhone|iPad)/i)?.[1]
  const parts = []
  if (browser) parts.push(`${browser[1]} ${browser[2]}`)
  if (os) parts.push(os)
  return parts.length > 0 ? parts.join(' / ') : ua.substring(0, 60)
}
