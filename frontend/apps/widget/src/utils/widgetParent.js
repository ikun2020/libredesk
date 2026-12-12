function getParentOrigin(origin) {
  if (window.parent === window || !/^https?:\/\//.test(origin ?? '')) return ''
  try {
    return new URL(origin).origin === origin ? origin : ''
  } catch {
    return ''
  }
}

export function widgetParent(params = new URLSearchParams(window.location.search)) {
  const parentOrigin = getParentOrigin(params.get('parent_origin'))
  const appOrigin = parentOrigin.startsWith('https://') && params.get('image_viewer') !== '1' &&
    ['lite', 'support-sync'].includes(params.get('integration')) &&
    /^OP(?:WIN|AND|MAC)\/\d/.test(navigator.userAgent) ? parentOrigin : ''
  return { parentOrigin, appOrigin }
}
