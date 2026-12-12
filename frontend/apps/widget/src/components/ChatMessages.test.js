// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import api, * as widgetApi from '@widget/api/index.js'
import { useChatStore } from '@widget/store/chat.js'
import { useHelpStore } from '@widget/store/help.js'
import { useWidgetStore } from '@widget/store/widget.js'
import ChatMessages from './ChatMessages.vue'

it('shares a single clock across long histories, live arrivals and rerenders', async () => {
  vi.useFakeTimers()
  const interval = vi.spyOn(window, 'setInterval')
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  useWidgetStore(pinia).updateConfig({ notice_banner: { enabled: false } })
  chat.setCurrentConversation({ uuid: 'conversation' })
  const created = new Date(Date.now() - 2000).toISOString()
  const message = id => ({
    id, uuid: 'msg-' + id, author: { id, type: 'agent' }, created_at: created,
    content: 'Message ' + id, content_type: 'text'
  })
  chat.replaceMessages(Array.from({ length: 80 }, (_, index) => message(index + 1)))
  const app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  const host = document.createElement('div')
  app.mount(host)
  try {
    const first = host.querySelector('[data-message-uuid="msg-1"]')
    expect(first.textContent).toContain('widget.justNow')
    chat.addMessageToConversation('conversation', message(81))
    await nextTick()
    expect(host.querySelectorAll('[data-message-uuid]')).toHaveLength(81)
    expect(host.querySelector('[data-message-uuid="msg-1"]')).toBe(first)
    await vi.advanceTimersByTimeAsync(60000)
    expect(first.textContent).toContain('1m')
    expect(interval.mock.calls.filter(([, delay]) => delay === 60000)).toHaveLength(1)
  } finally {
    app.unmount()
    interval.mockRestore()
    vi.useRealTimers()
  }
})

it('opens help articles inside the widget even if the parent App intercepts anchors in capture', async () => {
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  const help = useHelpStore(pinia)
  useWidgetStore(pinia).updateConfig({ notice_banner: { enabled: false } })
  const base = 'https://help.example'
  const href = `${base}/zh-CN/articles/download`
  const oldHref = `${window.location.origin}/hc/support/en/articles/reconnect`
  const external = 'https://other.example/zh-CN/articles/download'
  const otherCenter = `${window.location.origin}/hc/other/en/articles/reconnect`
  chat.setCurrentConversation({ uuid: 'conversation' })
  const message = {
    content_type: 'html', created_at: '2026-11-17T10:00:00Z',
    content: `<a href="${href}"><strong>下载客户端</strong></a><a href="${oldHref}">Reconnect</a>
      <a href="${external}">External</a><a href="${otherCenter}">Other help center</a>`
  }
  chat.replaceMessages([
    { ...message, id: 1, uuid: 'agent-link', author: { type: 'agent' } },
    { ...message, id: 2, uuid: 'visitor-link', author: { type: 'contact' },
      content: `<a href="${href}">Visitor link</a>` }
  ])
  const onOpenHelpArticle = vi.fn()
  const app = createApp(ChatMessages, { onOpenHelpArticle })
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  const host = document.body.appendChild(document.createElement('div'))
  const openInSystemBrowser = vi.fn()
  const captureAnchorClick = (event) => {
    const link = event.target.closest('a[href]')
    if (!link) return
    event.preventDefault()
    event.stopImmediatePropagation()
    openInSystemBrowser(link.href)
  }
  document.addEventListener('click', captureAnchorClick, true)
  app.mount(host)
  try {
    // The messages can mount before the help API responds.
    help.data = { slug: 'support', url: base }
    await nextTick()
    const [article, oldArticle] = host.querySelectorAll('.widget-help-article')
    const [outside, different, visitor] = host.querySelectorAll('a[href]')
    article.querySelector('strong').click()
    oldArticle.click()
    expect(onOpenHelpArticle).toHaveBeenNthCalledWith(1, {
      locale: 'zh-CN', slug: 'download', title: '下载客户端', baseUrl: base
    }, article)
    expect(onOpenHelpArticle).toHaveBeenNthCalledWith(2, {
      locale: 'en', slug: 'reconnect', title: 'Reconnect', baseUrl: base
    }, oldArticle)
    expect(openInSystemBrowser).not.toHaveBeenCalled()

    outside.click()
    different.click()
    visitor.click()
    expect(openInSystemBrowser.mock.calls).toEqual([[external], [otherCenter], [href]])
    expect(onOpenHelpArticle).toHaveBeenCalledTimes(2)
  } finally {
    document.removeEventListener('click', captureAnchorClick, true)
    app.unmount()
    host.remove()
  }
})

it('prepares the empty viewer only when an open conversation contains an image', async () => {
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  const widget = useWidgetStore(pinia)
  const lastSeen = vi.spyOn(chat, 'updateCurrentConversationLastSeen').mockResolvedValue()
  const notifyParent = vi.spyOn(widgetApi, 'postToParent').mockImplementation(() => {})
  const path = window.location.href
  window.history.replaceState(null, '', '/widget?image_viewer_warmup=1')
  widget.updateConfig({ notice_banner: { enabled: false } })
  chat.setCurrentConversation({ uuid: 'conversation' })
  const message = {
    uuid: 'message', id: 1, author: { id: 1, type: 'agent' },
    content_type: 'text', content: '', created_at: '2026-11-17T10:00:00Z'
  }
  chat.replaceMessages([message])
  const app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  app.mount(document.createElement('div'))
  try {
    await nextTick()
    expect(notifyParent).not.toHaveBeenCalled()
    widget.setOpen(true)
    await nextTick()
    expect(notifyParent).not.toHaveBeenCalled()
    chat.replaceMessages([{
      ...message, attachments: [{ uuid: 'image', content_type: 'image/png', url: '/uploads/private?sig=example' }]
    }])
    await nextTick()
    expect(notifyParent).toHaveBeenCalledExactlyOnceWith({ type: 'PREPARE_WIDGET_IMAGE_VIEWER' })
  } finally {
    app.unmount()
    window.history.replaceState(null, '', path)
    notifyParent.mockRestore()
    lastSeen.mockRestore()
  }
})

it('keeps textarea focus when pressing an AI reply button and still emits the selection', () => {
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  useWidgetStore(pinia).updateConfig({ notice_banner: { enabled: false } })
  chat.setCurrentConversation({ uuid: 'conversation' })
  chat.replaceMessages([{
    uuid: 'feedback',
    author: { id: 1, type: 'ai_assistant' },
    content_type: 'text',
    content: 'Did that help?',
    created_at: '2026-11-17T10:00:00Z',
    meta: { suggested_replies: ['Resolved', 'Still need help'] }
  }])

  const onSuggestedReply = vi.fn()
  const host = document.body.appendChild(document.createElement('div'))
  const textarea = document.body.appendChild(document.createElement('textarea'))
  const app = createApp(ChatMessages, { onSuggestedReply })
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  app.mount(host)
  try {
    const replies = Array.from(host.querySelectorAll('button'))
    const resolved = replies.find(button => button.textContent.trim() === 'Resolved')
    const needHelp = replies.find(button => button.textContent.trim() === 'Still need help')
    const press = button => {
      const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
      button.dispatchEvent(event)
      return event.defaultPrevented
    }

    textarea.focus()
    expect(press(resolved)).toBe(true)
    resolved.click()
    expect(document.activeElement).toBe(textarea)

    textarea.blur()
    expect(press(needHelp)).toBe(false)
    needHelp.focus()
    needHelp.click()
    expect(onSuggestedReply.mock.calls).toEqual([['Resolved'], ['Still need help']])
  } finally {
    app.unmount()
    host.remove()
    textarea.remove()
  }
})

it('updates a displayed HTML reply in place when it is edited', async () => {
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  useWidgetStore(pinia).updateConfig({ notice_banner: { enabled: false } })
  chat.setCurrentConversation({ uuid: 'conversation' })
  chat.replaceMessages([{
    uuid: 'message',
    author: { id: 1, type: 'agent', first_name: 'Agent' },
    status: 'sent',
    content: '<p>Original reply</p>',
    content_type: 'html',
    created_at: '2026-11-17T10:00:00Z',
    attachments: []
  }])

  const host = document.createElement('div')
  const app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: { conversation: { messageEdited: 'Edited' }, globals: { terms: { copy: 'Copy' } } } }
  }))
  app.mount(host)
  try {
    const message = () => host.querySelector('[data-message-uuid="message"]')
    const bubble = message()
    expect(bubble.querySelector('p').textContent).toBe('Original reply')

    chat.applyMessageUpdate({
      conversation_uuid: 'conversation',
      uuid: 'message',
      content: '<p>Corrected reply</p>',
      text_content: 'Corrected reply',
      content_type: 'html',
      updated_at: '2026-11-17T10:01:00Z',
      edited_at: '2026-11-17T10:01:00Z'
    })
    await nextTick()

    expect(message()).toBe(bubble)
    expect(bubble.querySelector('p').textContent).toBe('Corrected reply')
    expect(bubble.querySelector('[data-reply-text]').textContent).toBe('Corrected reply')
    expect(bubble.textContent).toContain('Edited')
  } finally {
    app.unmount()
  }
})

it('follows keyboard resizes and replies only while the reader stays at the bottom', async () => {
  const observers = []
  vi.stubGlobal('ResizeObserver', class {
    constructor (callback) {
      this.callback = callback
      this.targets = new Set()
      observers.push(this)
    }
    observe (el) { this.targets.add(el) }
    unobserve (el) { this.targets.delete(el) }
    disconnect () { this.targets.clear() }
  })
  vi.useFakeTimers()
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  const widget = useWidgetStore(pinia)
  const message = id => ({
    uuid: 'msg-' + id, id, author: { id: 1, type: 'agent' },
    content_type: 'text', content: 'Reply ' + id, created_at: '2026-11-17T10:00:00Z'
  })
  vi.spyOn(chat, 'updateCurrentConversationLastSeen').mockResolvedValue()
  widget.updateConfig({ notice_banner: { enabled: false } })
  widget.setOpen(true)
  chat.setCurrentConversation({ uuid: 'conversation' })
  chat.replaceMessages([message(1)])
  const host = document.createElement('div')
  const app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  try {
    app.mount(host)
    const scroller = host.querySelector('.overflow-y-auto')
    const content = scroller.firstElementChild
    let top = 0
    Object.defineProperties(scroller, {
      clientHeight: { value: 600, writable: true },
      scrollHeight: { get: () => 1260 + 40 * content.querySelectorAll('[data-message-uuid]').length },
      scrollTop: {
        get: () => top,
        set: value => { top = Math.max(0, Math.min(value, scroller.scrollHeight - scroller.clientHeight)) }
      }
    })
    const resize = async target => {
      await nextTick()
      const height = target === scroller ? scroller.clientHeight : scroller.scrollHeight
      for (const observer of observers) {
        if (observer.targets.has(target)) observer.callback([{ target, contentRect: { width: 380, height } }])
      }
    }
    await resize(content)
    expect(scroller.scrollTop).toBe(700)

    // Opening the keyboard shrinks only the viewport, not the message content.
    scroller.clientHeight = 350
    await resize(scroller)
    expect(scroller.scrollTop).toBe(950)

    // Even a small upward scroll during the keyboard animation should interrupt following.
    scroller.scrollTop -= 40
    scroller.dispatchEvent(new Event('scroll'))
    scroller.clientHeight = 310
    await resize(scroller)
    expect(scroller.scrollTop).toBe(910)
    await vi.advanceTimersByTimeAsync(50)
    chat.addMessageToConversation('conversation', message(2))
    await resize(content)
    expect(scroller.scrollTop).toBe(910)

    scroller.clientHeight = 350
    await resize(scroller)
    expect(scroller.scrollTop).toBe(910)
    scroller.scrollTop = scroller.scrollHeight
    scroller.dispatchEvent(new Event('scroll'))
    chat.addMessageToConversation('conversation', message(3))
    await resize(content)
    expect(scroller.scrollTop).toBe(1030)

    scroller.clientHeight = 600
    await resize(scroller)
    expect(scroller.scrollTop).toBe(780)
  } finally {
    app.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('loads older messages when scrolled up and holds the visible row as an older image loads', async () => {
  const pinia = createPinia()
  const chat = useChatStore(pinia)
  const widget = useWidgetStore(pinia)
  const lastSeen = vi.spyOn(chat, 'updateCurrentConversationLastSeen').mockResolvedValue()
  const current = {
    uuid: 'current', id: 2, author: { id: 1, type: 'agent' },
    content_type: 'text', content: 'Current', created_at: '2026-11-17T10:01:00Z'
  }
  const loadPage = vi.spyOn(api, 'getOlderChatMessages').mockResolvedValue({
    data: { data: { messages: [{
      ...current, uuid: 'older', id: 1, created_at: '2026-11-17T10:00:00Z'
    }], has_more_messages: false } }
  })
  widget.updateConfig({ notice_banner: { enabled: false } })
  widget.setOpen(true)
  chat.setCurrentConversation({ uuid: 'conversation' })
  chat.replaceMessages([current], { has_more_messages: true, next_before_id: 2 })

  const host = document.createElement('div')
  const app = createApp(ChatMessages)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  app.mount(host)
  try {
    const row = host.querySelector('[data-message-uuid="current"]')
    const scroller = row.parentElement.parentElement.parentElement
    const olderRow = () => host.querySelector('[data-message-uuid="older"]')
    let olderHeight = 240
    let scrollTop = 0
    Object.defineProperties(scroller, {
      clientHeight: { value: 120 },
      scrollHeight: { get: () => 400 + (olderRow() ? olderHeight : 0) },
      scrollTop: {
        get: () => scrollTop,
        set: (top) => { scrollTop = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight)) }
      }
    })
    row.getBoundingClientRect = () => {
      const top = 28 + (olderRow() ? olderHeight : 0) - scroller.scrollTop
      return { top, bottom: top + 80 }
    }
    await nextTick()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(loadPage).not.toHaveBeenCalled()
    lastSeen.mockClear()

    scroller.scrollTop = 10
    scroller.dispatchEvent(new Event('scroll'))
    await vi.waitFor(() => expect(scroller.scrollTop).toBe(250))
    expect(loadPage).toHaveBeenCalledExactlyOnceWith('conversation', 2)
    expect(row.getBoundingClientRect().top).toBe(18)
    expect(lastSeen).not.toHaveBeenCalled()

    const image = document.createElement('img')
    olderRow().append(image)
    olderHeight += 45
    image.dispatchEvent(new Event('load'))
    expect(scroller.scrollTop).toBe(295)
    expect(row.getBoundingClientRect().top).toBe(18)
  } finally {
    app.unmount()
    vi.restoreAllMocks()
  }
})
