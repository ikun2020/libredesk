// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import api from '@widget/api/index.js'
import { useChatStore } from '@widget/store/chat.js'
import { useWidgetStore } from '@widget/store/widget.js'
import ChatMessages from './ChatMessages.vue'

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
    messages: { en: { conversation: { messageEdited: 'Edited' } } }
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
    expect(bubble.textContent).toContain('Edited')
  } finally {
    app.unmount()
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
