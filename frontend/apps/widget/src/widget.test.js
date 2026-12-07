// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const source = readFileSync(resolve(import.meta.dirname, '../../../../static/widget.js'), 'utf8')
let widget

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  window.history.replaceState({}, '', '/pricing')
  delete window.__libredeskWidgetLoaded
  window.eval(source)
  vi.spyOn(window.Libredesk.prototype, 'init').mockImplementation(() => {})
  widget = new window.Libredesk({ baseURL: window.location.origin, inboxID: 'test' })
  vi.spyOn(widget, 'renderPreviews').mockImplementation(() => { widget.previewHost = {} })
  vi.spyOn(widget, 'postToIframe').mockImplementation(() => {})
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

afterEach(() => {
  widget.stopPageTracking()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('campaign navigation', () => {
  const deliver = (url, pageGeneration = widget.campaignPageGeneration) => {
    const contentWindow = {}
    widget.iframe = { contentWindow }
    widget.handleMessage({
      source: contentWindow,
      origin: window.location.origin,
      data: { type: 'SHOW_CAMPAIGN', delivery: { id: 'pricing-message' }, url, pageGeneration }
    })
  }

  test('drops a delayed response after navigation before the next timer tick', () => {
    const requestedURL = window.location.href
    window.history.pushState({}, '', '/checkout')

    deliver(requestedURL)

    expect(widget.campaignData).toBeNull()
    expect(widget.renderPreviews).not.toHaveBeenCalled()
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_EVENT', event: 'dropped', id: 'pricing-message' })
  })

  test('shows responses for the current page', () => {
    deliver(window.location.href)

    expect(widget.campaignData).toEqual({ id: 'pricing-message' })
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_EVENT', event: 'displayed', id: 'pricing-message' })
  })

  test.each(['pushState', 'replaceState'])('rejects earlier visits after returning to the same URL with %s', method => {
    widget.startPageTracking()
    const requestedURL = window.location.href
    const requestedGeneration = widget.campaignPageGeneration
    for (let visit = 0; visit < 2; visit++) {
      window.history[method]({}, '', '/checkout')
      window.history[method]({}, '', '/pricing')
    }
    widget.renderPreviews.mockClear()

    deliver(requestedURL, requestedGeneration)

    expect(widget.campaignData).toBeNull()
    expect(widget.renderPreviews).not.toHaveBeenCalled()
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_EVENT', event: 'dropped', id: 'pricing-message' })

    deliver(window.location.href)

    expect(widget.campaignData).toEqual({ id: 'pricing-message' })
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_EVENT', event: 'displayed', id: 'pricing-message' })
  })

  test.each([false, true])('preserves an immediate event with page tracking enabled: %s', pageTracking => {
    if (pageTracking) widget.startPageTracking()
    widget.campaignDelay = 3
    widget.startCampaignTracking()
    widget.trackEvent('old-page')
    vi.advanceTimersByTime(60000)
    widget.postToIframe.mockClear()

    window.history.pushState({}, '', '/checkout')
    widget.trackEvent('checkout-viewed')
    vi.advanceTimersByTime(3000)

    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_CONTEXT', pageGeneration: widget.campaignPageGeneration, context: {
      url: window.location.href, mobile: widget.isMobile, active_seconds: 3, event: 'checkout-viewed'
    } })
  })

  test('clears old page events and visible messages on navigation', () => {
    widget.startPageTracking()
    widget.startCampaignTracking()
    widget.trackEvent('pricing-viewed')
    widget.campaignData = { id: 'pricing-message' }

    window.history.pushState({}, '', '/checkout')
    vi.advanceTimersByTime(2000)

    expect(widget.campaignData).toBeNull()
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_CONTEXT', pageGeneration: widget.campaignPageGeneration, context: {
      url: window.location.href, mobile: widget.isMobile, active_seconds: 2, event: ''
    } })
  })
})

describe('opening proactive messages', () => {
  beforeEach(() => {
    widget.renderPreviews.mockRestore()
    widget.widgetSettings = { launcher: { position: 'right', spacing: { side: 20, bottom: 20 } } }
    widget.createElements()
    widget.setupEventListeners()
    widget.widgetLoaded = true
    widget.previewData = {
      identity: 'visitor',
      previews: [],
      theme: { background: 'Canvas', foreground: 'CanvasText' },
      labels: { open: 'Open', dismiss: 'Dismiss' }
    }
    widget.campaignData = {
      id: 'pricing-message',
      snapshot: { sender: 'Support', message: 'Need help choosing a plan?' }
    }
    widget.renderPreviews()
  })

  afterEach(() => {
    window.removeEventListener('message', widget._boundHandleMessage)
    widget.clearPreviews()
    widget.iframe.remove()
    widget.widgetButtonWrapper.remove()
  })

  test.each(['launcher', 'bubble'])('opens the visible message through the %s once', entry => {
    const button = entry === 'launcher' ? widget.toggleButton : widget.previewHost.shadowRoot.querySelector('.open')

    button.click()

    expect(widget.postToIframe.mock.calls.map(([message]) => message)).toEqual([
      { type: 'CAMPAIGN_EVENT', event: 'opened', id: 'pricing-message' },
      { type: 'WIDGET_OPENED' }
    ])
    expect(widget.campaignData).toBeNull()
    expect(widget.previewHost).toBeNull()
    expect(widget.iframe.style.display).toBe('block')
    expect(widget.toggleButton.getAttribute('aria-expanded')).toBe('true')

    widget.showChat()
    widget.hideChat()
    widget.toggleButton.click()

    expect(widget.postToIframe.mock.calls.filter(([message]) => message.event === 'opened')).toHaveLength(1)
  })

  test('keeps normal navigation after the message is dismissed', () => {
    widget.previewHost.shadowRoot.querySelector('.close').click()
    widget.postToIframe.mockClear()

    widget.toggleButton.click()

    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_OPENED' })
  })

  test('keeps unread replies ahead of a proactive message', () => {
    widget.updateUnreadCount(1 /* count */)

    expect(widget.previewHost).toBeNull()

    widget.toggleButton.click()

    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_OPENED' })
  })

  test.each(['before', 'after'])('opens a reply when its unread count arrives %s its preview', order => {
    if (order === 'before') widget.updateUnreadCount(1 /* count */)
    widget.handleMessage({
      source: widget.iframe.contentWindow,
      origin: window.location.origin,
      data: {
        type: 'REPLY_PREVIEWS',
        ...widget.previewData,
        previews: [{ key: 'support-reply', conversation: 'support-thread', name: 'Support', text: 'Your answer' }]
      }
    })
    if (order === 'after') widget.updateUnreadCount(1 /* count */)
    widget.postToIframe.mockClear()

    widget.previewHost.shadowRoot.querySelector('.open').click()

    expect(widget.postToIframe.mock.calls.map(([message]) => message)).toEqual([
      { type: 'OPEN_CONVERSATION', uuid: 'support-thread' },
      { type: 'WIDGET_OPENED' }
    ])
  })

  test('restores the proactive bubble when the unread count clears', () => {
    widget.updateUnreadCount(1 /* count */)
    expect(widget.previewHost).toBeNull()

    widget.updateUnreadCount(0 /* count */)

    expect(widget.previewHost.shadowRoot.querySelector('.text').textContent).toBe('Need help choosing a plan?')

    widget.previewHost.shadowRoot.querySelector('.open').click()

    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'CAMPAIGN_EVENT', event: 'opened', id: 'pricing-message' })
  })

  test('does not open a proactive message without a visible bubble', () => {
    widget.hideLauncher = true
    widget.renderPreviews()

    widget.showChat()

    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_OPENED' })
  })
})

describe('page-sized image viewer', () => {
  const send = (type, { source = widget.iframe.contentWindow, origin = window.location.origin, id = 'image-id' } = {}) => {
    widget.handleMessage({ source, origin, data: { type, id } })
  }

  beforeEach(() => {
    vi.stubGlobal('requestIdleCallback', undefined)
    widget.renderPreviews.mockRestore()
    widget.widgetSettings = { launcher: { position: 'right', spacing: { side: 20, bottom: 20 } } }
    widget.createElements()
    widget.widgetLoaded = true
  })

  afterEach(() => {
    widget.destroy()
    vi.unstubAllGlobals()
  })

  test('waits for an idle request from the visible chat before warming an empty viewer', () => {
    expect(new URL(widget.iframe.src).searchParams.get('image_viewer_warmup')).toBe('1')
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    widget.showChat()
    widget.postToIframe.mockClear()
    send('PREPARE_WIDGET_IMAGE_VIEWER', { source: window })
    send('PREPARE_WIDGET_IMAGE_VIEWER', { origin: 'https://other.example' })
    vi.advanceTimersByTime(200)
    expect(widget.imageViewer).toBeNull()

    send('PREPARE_WIDGET_IMAGE_VIEWER')
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    expect(widget.imageViewer).toBeNull()
    vi.advanceTimersByTime(200)
    const { frame, viewerId } = widget.imageViewer
    expect(new URL(frame.src).searchParams.get('viewer_id')).toBe(viewerId)
    expect(frame.style.visibility).toBe('hidden')
    expect(frame.style.pointerEvents).toBe('none')
    expect(frame.referrerPolicy).toBe('no-referrer')

    send('WIDGET_IMAGE_VIEWER_READY', { source: frame.contentWindow, id: viewerId })
    send('WIDGET_IMAGE_VIEWER_SHOWN', { source: frame.contentWindow, id: viewerId })
    vi.advanceTimersByTime(5000)
    expect(widget.imageViewer.frame).toBe(frame)
    expect(frame.style.visibility).toBe('hidden')
    expect(widget.postToIframe).not.toHaveBeenCalled()
  })

  test('targets the warmed frame only after a click and prepares a fresh frame after it closes', () => {
    widget.showChat()
    widget.postToIframe.mockClear()
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    vi.advanceTimersByTime(200)
    const { frame, viewerId } = widget.imageViewer
    const source = frame.contentWindow
    send('WIDGET_IMAGE_VIEWER_READY', { source, id: viewerId })

    send('OPEN_WIDGET_IMAGE_VIEWER')
    expect(widget.imageViewer.frame).toBe(frame)
    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith({
      type: 'WIDGET_IMAGE_VIEWER_TARGET', id: 'image-id', viewerId, index: Array.from(window.frames).indexOf(source)
    })

    send('WIDGET_IMAGE_VIEWER_SHOWN', { source })
    expect(frame.style.visibility).toBe('hidden')
    send('WIDGET_IMAGE_VIEWER_SHOWN', { source, id: viewerId })
    expect(frame.style.visibility).toBe('visible')
    expect(widget.postToIframe).toHaveBeenLastCalledWith({ type: 'WIDGET_IMAGE_VIEWER_SHOWN', id: 'image-id' })

    send('CLOSE_WIDGET_IMAGE_VIEWER', { source, id: viewerId })
    expect(frame.isConnected).toBe(false)
    expect(widget.postToIframe).toHaveBeenLastCalledWith({ type: 'WIDGET_IMAGE_VIEWER_CLOSED', id: 'image-id' })
    expect(widget.imageViewer).toBeNull()
    vi.advanceTimersByTime(200)
    expect(widget.imageViewer.viewerId).not.toBe(viewerId)
    expect(widget.imageViewer.id).toBeNull()
  })

  test('gives a warmed frame a fresh deadline when clicked before READY', () => {
    widget.showChat()
    widget.postToIframe.mockClear()
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    vi.advanceTimersByTime(5000)
    const { frame, viewerId } = widget.imageViewer

    send('OPEN_WIDGET_IMAGE_VIEWER')
    vi.advanceTimersByTime(500)
    expect(widget.imageViewer.frame).toBe(frame)
    expect(widget.postToIframe).not.toHaveBeenCalled()

    send('WIDGET_IMAGE_VIEWER_READY', { source: frame.contentWindow, id: viewerId })
    expect(widget.postToIframe).toHaveBeenCalledWith(expect.objectContaining({
      type: 'WIDGET_IMAGE_VIEWER_TARGET', id: 'image-id', viewerId
    }))
  })

  test('opens immediately when the click beats idle and cancels the idle task on hide', () => {
    vi.stubGlobal('requestIdleCallback', vi.fn())
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    widget.showChat()

    send('PREPARE_WIDGET_IMAGE_VIEWER')
    send('OPEN_WIDGET_IMAGE_VIEWER')
    const { frame } = widget.imageViewer
    expect(new URL(frame.src).searchParams.get('viewer_id')).toBe('image-id')
    expect(window.cancelIdleCallback).toHaveBeenCalledTimes(1)
    window.requestIdleCallback.mock.calls[0][0]()
    expect(widget.imageViewer.frame).toBe(frame)

    widget.hideChat()
    widget.showChat()
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    widget.hideChat()
    expect(window.cancelIdleCallback).toHaveBeenCalledTimes(2)
    window.requestIdleCallback.mock.calls[1][0]()
    expect(widget.imageViewer).toBeNull()
  })

  test('drops warmed state on logout without posting a close for a nonexistent request', () => {
    widget.showChat()
    widget.postToIframe.mockClear()
    send('PREPARE_WIDGET_IMAGE_VIEWER')
    vi.advanceTimersByTime(200)
    const { frame } = widget.imageViewer

    widget.logout()
    expect(widget.imageViewer).toBeNull()
    expect(frame.isConnected).toBe(false)
    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'CLEAR_SESSION' }))
  })

  test.each([false, true])('opens a separate overlay while keeping the desktop chat layout (expanded: %s)', expanded => {
    widget.showChat()
    if (expanded) widget.expandWidget()
    widget.setLanguage('zh-CN')
    const chat = widget.iframe
    const chatStyles = chat.style.cssText
    const launcherStyles = widget.widgetButtonWrapper.style.cssText
    const bodyStyle = document.body.style.cssText

    send('OPEN_WIDGET_IMAGE_VIEWER')
    const overlay = widget.imageViewer.frame
    const source = overlay.contentWindow
    expect(overlay).not.toBe(chat)
    expect(overlay.parentNode).toBe(chat.parentNode)
    expect(overlay.style.position).toBe('fixed')
    expect(overlay.style.inset).toBe('0px')
    expect(overlay.style.zIndex).toBe('2147483647')
    expect(overlay.style.visibility).toBe('hidden')
    expect(overlay.style.pointerEvents).toBe('none')
    expect(overlay.getAttribute('aria-hidden')).toBe('true')
    const url = new URL(overlay.src)
    expect(url.pathname).toBe('/widget')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      inbox_id: 'test',
      parent_origin: window.location.origin,
      lang: 'zh-CN',
      view: 'image',
      viewer_id: 'image-id',
      source_frame: String(Array.from(window.frames).indexOf(chat.contentWindow))
    })

    send('WIDGET_IMAGE_VIEWER_READY', { source })
    expect(widget.postToIframe).toHaveBeenCalledWith({
      type: 'WIDGET_IMAGE_VIEWER_TARGET', id: 'image-id', index: Array.from(window.frames).indexOf(source)
    })
    expect(overlay.style.visibility).toBe('hidden')

    send('WIDGET_IMAGE_VIEWER_SHOWN', { source })
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'WIDGET_IMAGE_VIEWER_SHOWN', id: 'image-id' })
    expect(overlay.style.visibility).toBe('visible')
    expect(overlay.style.pointerEvents).toBe('auto')
    expect(overlay.hasAttribute('aria-hidden')).toBe(false)
    expect(chat.style.cssText).toBe(chatStyles)
    expect(widget.widgetButtonWrapper.style.cssText).toBe(launcherStyles)
    vi.advanceTimersByTime(5000)
    expect(overlay.isConnected).toBe(true)

    send('CLOSE_WIDGET_IMAGE_VIEWER', { source })
    expect(widget.imageViewer).toBeNull()
    expect(overlay.isConnected).toBe(false)
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'WIDGET_IMAGE_VIEWER_CLOSED', id: 'image-id' })
    expect(widget.iframe).toBe(chat)
    expect(chat.style.cssText).toBe(chatStyles)
    expect(widget.widgetButtonWrapper.style.cssText).toBe(launcherStyles)
    expect(widget.isChatVisible).toBe(true)
    expect(document.body.style.cssText).toBe(bodyStyle)
  })

  test('checks the window, origin, request id, and handshake order', () => {
    send('OPEN_WIDGET_IMAGE_VIEWER')
    expect(widget.imageViewer).toBeNull()
    widget.showChat()
    send('OPEN_WIDGET_IMAGE_VIEWER', { source: window })
    send('OPEN_WIDGET_IMAGE_VIEWER', { source: null })
    send('OPEN_WIDGET_IMAGE_VIEWER', { origin: 'https://other.example' })
    send('OPEN_WIDGET_IMAGE_VIEWER', { id: '/invalid' })
    expect(widget.imageViewer).toBeNull()

    send('OPEN_WIDGET_IMAGE_VIEWER')
    const overlay = widget.imageViewer.frame
    const source = overlay.contentWindow
    widget.postToIframe.mockClear()

    send('WIDGET_IMAGE_VIEWER_SHOWN', { source })
    send('WIDGET_IMAGE_VIEWER_READY')
    send('WIDGET_IMAGE_VIEWER_READY', { source, origin: 'https://other.example' })
    send('WIDGET_IMAGE_VIEWER_READY', { source, id: 'other-id' })
    send('CLOSE_WIDGET_IMAGE_VIEWER', { source: window })
    send('CLOSE_WIDGET_IMAGE_VIEWER', { id: 'other-id' })
    expect(widget.postToIframe).not.toHaveBeenCalled()
    expect(overlay.style.visibility).toBe('hidden')
    expect(overlay.isConnected).toBe(true)

    send('OPEN_WIDGET_IMAGE_VIEWER', { id: 'next-image' })
    expect(overlay.isConnected).toBe(false)
    expect(widget.postToIframe).toHaveBeenCalledExactlyOnceWith({ type: 'WIDGET_IMAGE_VIEWER_CLOSED', id: 'image-id' })
    send('WIDGET_IMAGE_VIEWER_SHOWN', { source, id: 'next-image' })
    expect(widget.imageViewer.frame.style.visibility).toBe('hidden')

    send('CLOSE_WIDGET_IMAGE_VIEWER', { id: 'next-image' })
    expect(widget.imageViewer).toBeNull()
  })

  test('keeps the native mobile layout and clears the overlay when the chat closes', () => {
    vi.stubGlobal('innerWidth', 375)
    widget.showChat()
    const chatStyles = widget.iframe.style.cssText

    send('OPEN_WIDGET_IMAGE_VIEWER')
    const overlay = widget.imageViewer.frame
    expect(widget.iframe.style.cssText).toBe(chatStyles)

    widget.hideChat()
    expect(widget.imageViewer).toBeNull()
    expect(overlay.isConnected).toBe(false)
    expect(widget.widgetButtonWrapper.style.display).toBe('')

    vi.stubGlobal('innerWidth', 1024)
    vi.advanceTimersByTime(widget.CLOSE_MS)
    widget.showChat()
    expect(widget.iframe.style.width).toBe(widget.IFRAME_WIDTH)
    expect(widget.iframe.style.zIndex).toBe('9999')
    expect(widget.imageViewer).toBeNull()
  })

  test.each([
    ['the viewer is still loading at the timeout', () => vi.advanceTimersByTime(5000)],
    ['the chat frame reloads', () => send('VUE_APP_READY')],
    ['the widget is destroyed', () => widget.destroy()]
  ])('clears a pending overlay when %s', (_, close) => {
    widget.showChat()
    send('OPEN_WIDGET_IMAGE_VIEWER')
    const overlay = widget.imageViewer.frame

    close()

    expect(widget.imageViewer).toBeNull()
    expect(overlay.isConnected).toBe(false)
    expect(widget.postToIframe).toHaveBeenCalledWith({ type: 'WIDGET_IMAGE_VIEWER_CLOSED', id: 'image-id' })
  })
})
