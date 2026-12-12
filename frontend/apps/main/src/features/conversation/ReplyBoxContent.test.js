// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'

const editorFocus = vi.fn()
const { searchMacros, getMacro, getQuickSendArticles } = vi.hoisted(() => ({
  searchMacros: vi.fn(),
  getMacro: vi.fn(),
  getQuickSendArticles: vi.fn()
}))
let sendFromEditor
const conversationStore = reactive({
  current: { uuid: 'conversation-1', inbox_channel: 'livechat' },
  getMacro: () => ({ actions: [] })
})

vi.mock('@main/stores/conversation', () => ({
  useConversationStore: () => conversationStore
}))
vi.mock('@main/stores/macro', () => ({
  useMacroStore: () => ({ setCurrentView: vi.fn() })
}))
vi.mock('@main/composables/useEmitter', () => ({
  useEmitter: () => ({ emit: vi.fn() })
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock('@main/api', () => ({ default: { searchMacros, getMacro, getQuickSendArticles } }))
vi.mock('@main/components/editor/ConversationEditor.vue', () => ({
  default: {
    props: ['sendOnEnter', 'insertContent', 'htmlContent', 'disabled'],
    emits: ['send'],
    setup(editorProps, { expose, emit }) {
      expose({
        focus: editorFocus,
        getText: () => editorProps.htmlContent.replace(/<[^>]*>/g, ''),
        extractMentions: () => [{ id: 1, type: 'agent' }]
      })
      sendFromEditor = () => emit('send')
      return () => h('div', {
        contenteditable: true,
        'data-disabled': editorProps.disabled,
        'data-send-on-enter': editorProps.sendOnEnter,
        'data-insert-content': editorProps.insertContent
      })
    }
  }
}))
vi.mock('@/features/conversation/ReplyBoxMenuBar.vue', () => ({
  default: { render() { return h('div', this.$slots['before-send']?.()) } }
}))
vi.mock('@/features/conversation/MacroActionsPreview.vue', () => ({
  default: { render: () => null }
}))
vi.mock('@/features/conversation/message/attachment/ReplyBoxAttachmentPreview.vue', () => ({
  default: { render: () => null }
}))

import ReplyBoxContent from './ReplyBoxContent.vue'

let app
let host
let instance
let props
const onSend = vi.fn()

const settle = async () => {
  await nextTick()
  await nextTick()
}

const mount = async ({ touch = false, isDraftLoading = false, htmlContent = '', messageType = 'reply' } = {}) => {
  vi.stubGlobal('matchMedia', vi.fn((query) => ({
    matches: touch && query.includes('(pointer: coarse)'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })))
  props = reactive({
    isSending: false,
    uploadingFiles: [],
    htmlContent,
    textContent: '',
    mentions: [],
    canSendReply: true,
    canSendPrivateNote: true,
    isDraftLoading,
    messageType
  })
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () => h(ReplyBoxContent, {
      ...props,
      onSend,
      'onUpdate:htmlContent': (value) => { props.htmlContent = value },
      'onUpdate:textContent': (value) => { props.textContent = value },
      'onUpdate:mentions': (value) => { props.mentions = value },
      ref: (value) => { instance = value }
    })
  })
  app.config.globalProperties.$t = (key) => key
  app.mount(host)
  await settle()
}

beforeEach(() => {
  editorFocus.mockClear()
  onSend.mockClear()
  searchMacros.mockReset()
  getMacro.mockReset()
  getQuickSendArticles.mockReset()
  getQuickSendArticles.mockResolvedValue({ data: { data: [] } })
  conversationStore.current.uuid = 'conversation-1'
  conversationStore.current.inbox_channel = 'livechat'
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.unstubAllGlobals()
})

describe('reply editor focus', () => {
  it('recognizes focus in the text editor only', async () => {
    await mount()
    const editor = host.querySelector('[contenteditable]')
    expect(instance.hasEditorFocus()).toBe(false)
    editor.focus()
    expect(instance.hasEditorFocus()).toBe(true)
    editor.blur()
    expect(instance.hasEditorFocus()).toBe(false)
  })

  it('allows explicit focus on a touch device without automatically focusing on mount', async () => {
    await mount({ touch: true })
    expect(editorFocus).not.toHaveBeenCalled()

    instance.focus()
    expect(editorFocus).toHaveBeenCalledOnce()
  })

  it('does not steal focus when a touch device loads a draft or changes reply mode or conversation', async () => {
    await mount({ touch: true, isDraftLoading: true })
    props.isDraftLoading = false
    await settle()
    props.messageType = 'private_note'
    await settle()
    conversationStore.current.uuid = 'conversation-2'
    await settle()

    expect(editorFocus).not.toHaveBeenCalled()
  })

  it('preserves desktop autofocus after a draft loads and the reply mode changes', async () => {
    await mount({ isDraftLoading: true })
    expect(editorFocus).not.toHaveBeenCalled()

    props.isDraftLoading = false
    await settle()
    expect(editorFocus).toHaveBeenCalledTimes(1)

    props.messageType = 'private_note'
    await settle()
    expect(editorFocus).toHaveBeenCalledTimes(2)
  })

  it('preserves desktop focus in another input when the conversation changes', async () => {
    await mount()
    expect(editorFocus).toHaveBeenCalledOnce()
    const input = document.createElement('input')
    host.append(input)
    input.focus()

    conversationStore.current.uuid = 'conversation-2'
    await settle()
    expect(editorFocus).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(input)
  })
})

describe('reply editor sending', () => {
  it('restores a private note draft that was already loaded before mounting the editor', async () => {
    await mount({ htmlContent: '<p>Draft note</p>', messageType: 'private_note' })
    expect(props.textContent).toBe('Draft note')
    expect(props.mentions).toEqual([{ id: 1, type: 'agent' }])
    sendFromEditor()
    await settle()
    expect(onSend).toHaveBeenCalledOnce()
  })

  it.each([false, true])('enables Enter sending only on desktop (touch: %s)', async (touch) => {
    await mount({ touch })
    expect(host.querySelector('[contenteditable]').getAttribute('data-send-on-enter')).toBe(String(!touch))
  })

  it('blocks empty, uploading and in-flight replies from the keyboard, then sends valid content', async () => {
    await mount()
    sendFromEditor()
    await settle()
    expect(onSend).not.toHaveBeenCalled()

    props.htmlContent = '<p>Reply</p>'
    props.textContent = 'Reply'
    props.uploadingFiles = [{ name: 'attachment.png' }]
    await settle()
    sendFromEditor()
    await settle()
    expect(onSend).not.toHaveBeenCalled()

    props.uploadingFiles = []
    props.isSending = true
    await settle()
    expect(host.querySelector('[contenteditable]').dataset.disabled).toBe('true')
    expect(host.querySelector('.reply-box-body').hasAttribute('inert')).toBe(true)
    sendFromEditor()
    await settle()
    expect(onSend).not.toHaveBeenCalled()

    props.isSending = false
    await settle()
    expect(host.querySelector('[contenteditable]').dataset.disabled).toBe('false')
    expect(host.querySelector('.reply-box-body').hasAttribute('inert')).toBe(false)
    sendFromEditor()
    await settle()
    expect(onSend).toHaveBeenCalledOnce()
  })
})

describe('clear message', () => {
  const clearButton = () => Array.from(host.querySelectorAll('button')).find(
    button => button.textContent.trim() === 'replyBox.clearMessage'
  )

  it('clears the current body and its mentions while preserving attachments', async () => {
    await mount()
    expect(clearButton().disabled).toBe(true)
    props.htmlContent = '<p>Draft message</p>'
    props.textContent = 'Draft message'
    props.mentions = [{ id: 'agent-1', type: 'agent' }]
    props.uploadedFiles = [{ uuid: 'file-1', filename: 'attachment.png' }]
    await settle()
    clearButton().click()
    await settle()

    expect(props.htmlContent).toBe('')
    expect(props.textContent).toBe('')
    expect(props.mentions).toEqual([])
    expect(props.uploadedFiles.map(file => file.uuid)).toEqual(['file-1'])
    expect(clearButton().disabled).toBe(true)
    expect(editorFocus).toHaveBeenCalledTimes(2)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('enables clearing an image-only body when the draft is ready', async () => {
    await mount({ isDraftLoading: true })
    props.htmlContent = '<img class="inline-image" src="/uploads/test.png">'
    await settle()
    expect(clearButton().disabled).toBe(true)

    props.isDraftLoading = false
    await settle()
    expect(clearButton().disabled).toBe(false)
    clearButton().click()
    await settle()
    expect(props.htmlContent).toBe('')
  })
})

describe('quick send', () => {
  const quickSendTrigger = () => Array.from(host.querySelectorAll('button')).find(
    (button) => button.textContent.trim() === 'replyBox.quickSend'
  )
  const openQuickSend = () => {
    const trigger = quickSendTrigger()
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    return trigger
  }

  beforeEach(() => {
    searchMacros.mockResolvedValue({ data: { data: [{ id: 1, name: 'Payment follow-up' }] } })
  })

  it('lists reply macros and inserts only the selected body without sending', async () => {
    getMacro.mockResolvedValue({ data: { data: {
      message_content: '<p>Thanks for your payment.</p>',
      visible_when: ['replying'],
      actions: [{ type: 'set_status', value: ['Closed'] }]
    } } })
    await mount()
    const trigger = openQuickSend()
    expect(trigger.nextElementSibling.getAttribute('aria-label')).toBe('globals.terms.collapse')

    await vi.waitFor(() => {
      expect(document.querySelector('[role="menuitem"]')?.textContent.trim()).toBe('Payment follow-up')
      expect(document.querySelector('[role="menu"]')?.dataset.side).toBe('top')
    })
    expect(searchMacros).toHaveBeenCalledWith({ view: 'replying', message_only: true, names_only: true },
      expect.objectContaining({ timeout: 6000 }))
    document.querySelector('[role="menuitem"]').click()

    await vi.waitFor(() => {
      expect(host.querySelector('[contenteditable]').getAttribute('data-insert-content'))
        .toBe('<p>Thanks for your payment.</p>')
    })
    expect(getMacro).toHaveBeenCalledWith(1)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('shows quick replies in their saved order', async () => {
    searchMacros.mockResolvedValue({ data: { data: [
      { id: 3, name: 'Pricing', usage_count: 0 },
      { id: 1, name: 'Account help', usage_count: 5 }
    ] } })
    await mount()
    openQuickSend()

    await vi.waitFor(() => {
      const labels = Array.from(document.querySelectorAll('[role="menuitem"]'),
        (item) => item.textContent.trim())
      expect(labels).toEqual(['Pricing', 'Account help'])
    })
  })

  it('inserts a selected article as a title link in the reply draft', async () => {
    const href = 'https://support.example.test/hc/docs/zh-CN/articles/install'
    getQuickSendArticles.mockResolvedValue({ data: { data: [
      { id: 2, title: '安装 <Windows> 客户端', href }
    ] } })
    await mount({ htmlContent: '<p>请阅读以下说明：</p>' })
    openQuickSend()

    const articleItem = () => Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((item) => item.textContent.trim() === '安装 <Windows> 客户端')
    await vi.waitFor(() => expect(articleItem()).toBeDefined())
    expect(getQuickSendArticles).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ timeout: 6000 }))
    articleItem().click()
    await settle()

    const inserted = host.querySelector('[contenteditable]').getAttribute('data-insert-content')
    const fragment = new DOMParser().parseFromString(inserted, 'text/html')
    expect(fragment.querySelector('a')?.href).toBe(href)
    expect(fragment.querySelector('a')?.textContent).toBe('安装 <Windows> 客户端')
    expect(props.htmlContent).toBe('<p>请阅读以下说明：</p>')
    expect(onSend).not.toHaveBeenCalled()
    expect(getMacro).not.toHaveBeenCalled()
  })

  it('keeps macros available while the article list is pending and after it fails', async () => {
    let failArticles
    getQuickSendArticles.mockImplementation(() => new Promise((_resolve, reject) => {
      failArticles = reject
    }))
    await mount()
    openQuickSend()

    await vi.waitFor(() => {
      expect(document.querySelector('[role="menuitem"]')?.textContent.trim()).toBe('Payment follow-up')
    })

    failArticles(new Error('unavailable'))
    await settle()
    expect(document.querySelector('[role="menuitem"]')?.textContent.trim()).toBe('Payment follow-up')
    expect(document.querySelector('[role="menu"]').textContent).toContain('replyBox.quickSendLoadFailed')
    getQuickSendArticles.mockResolvedValue({ data: { data: [{ id: 4, title: 'Recovered article' }] } })
    const retry = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent.trim() === 'globals.terms.tryAgain'
    )
    retry.click()
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]').textContent).toContain('Recovered article'))
    expect(searchMacros).toHaveBeenCalledTimes(1)
    expect(getQuickSendArticles).toHaveBeenCalledTimes(2)
  })

  it('shares hover and open requests and reopens from the current conversation’s memory', async () => {
    let finish
    getQuickSendArticles.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    await mount()
    expect(searchMacros).not.toHaveBeenCalled()
    quickSendTrigger().dispatchEvent(new Event('pointerenter'))
    openQuickSend()
    expect(searchMacros).toHaveBeenCalledTimes(1)
    expect(getQuickSendArticles).toHaveBeenCalledTimes(1)
    finish({ data: { data: [{ id: 1, title: 'Original article', href: 'https://example.test/article' }] } })
    const article = () => Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (item) => item.textContent.trim() === 'Original article'
    )
    await vi.waitFor(() => expect(article()).toBeDefined())
    article().click()
    await vi.waitFor(() => expect(quickSendTrigger().getAttribute('aria-expanded')).toBe('false'))
    openQuickSend()
    await vi.waitFor(() => expect(article()).toBeDefined())
    expect(searchMacros).toHaveBeenCalledTimes(1)
    expect(getQuickSendArticles).toHaveBeenCalledTimes(1)
  })

  it('prepares a visible touch editor after a short dwell so its first tap uses ready options', async () => {
    vi.useFakeTimers()
    try {
      await mount({ touch: true, isDraftLoading: true })
      await vi.advanceTimersByTimeAsync(600)
      expect(searchMacros).not.toHaveBeenCalled()
      props.isDraftLoading = false
      await settle()
      await vi.advanceTimersByTimeAsync(499)
      expect(searchMacros).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(searchMacros).toHaveBeenCalledTimes(1)
      expect(getQuickSendArticles).toHaveBeenCalledTimes(1)
      openQuickSend()
      await settle()
      expect(document.querySelector('[role="menuitem"]')?.textContent).toContain('Payment follow-up')
      expect(document.querySelector('[role="menu"]').textContent).not.toContain('globals.terms.loading')
      expect(searchMacros).toHaveBeenCalledTimes(1)
      expect(getQuickSendArticles).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('defers automatic warmup while hidden or offline and cancels it when leaving the conversation', async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    try {
      await mount({ touch: true })
      await vi.advanceTimersByTimeAsync(300)
      visibility.mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(600)
      expect(searchMacros).not.toHaveBeenCalled()
      online.mockReturnValue(false)
      window.dispatchEvent(new Event('offline'))
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(600)
      expect(searchMacros).not.toHaveBeenCalled()
      online.mockReturnValue(true)
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(300)
      conversationStore.current.uuid = 'conversation-2'
      await settle()
      await vi.advanceTimersByTimeAsync(499)
      expect(searchMacros).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(getQuickSendArticles.mock.calls.map(([uuid]) => uuid)).toEqual(['conversation-2'])
    } finally {
      visibility.mockRestore()
      online.mockRestore()
      vi.useRealTimers()
    }
  })

  it('cancels warmup on conversation change and never displays the previous conversation’s articles', async () => {
    let completeOld
    getQuickSendArticles.mockImplementationOnce(() => new Promise(resolve => { completeOld = resolve }))
    await mount()
    quickSendTrigger().dispatchEvent(new Event('pointerenter'))
    const oldRequest = getQuickSendArticles.mock.calls[0][1]
    conversationStore.current.uuid = 'conversation-2'
    await settle()
    expect(oldRequest.signal.aborted).toBe(true)
    openQuickSend()
    completeOld({ data: { data: [{ id: 99, title: 'Wrong conversation' }] } })
    await vi.waitFor(() => expect(document.querySelector('[role="menuitem"]')?.textContent).toContain('Payment follow-up'))
    expect(document.querySelector('[role="menu"]').textContent).not.toContain('Wrong conversation')
    expect(getQuickSendArticles.mock.calls[1][0]).toBe('conversation-2')
  })

  it('discards a quick reply that finishes loading after changing conversations', async () => {
    let finishLoading
    getMacro.mockImplementation(() => new Promise((resolve) => { finishLoading = resolve }))
    await mount()
    openQuickSend()
    await vi.waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull())
    document.querySelector('[role="menuitem"]').click()

    conversationStore.current.uuid = 'conversation-2'
    await settle()
    finishLoading({ data: { data: { message_content: '<p>Old reply</p>', visible_when: ['replying'] } } })
    await settle()

    expect(host.querySelector('[contenteditable]').hasAttribute('data-insert-content')).toBe(false)
  })
})
