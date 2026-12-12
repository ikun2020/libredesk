// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'

const api = vi.hoisted(() => ({
  initChatConversation: vi.fn(),
  sendChatMessage: vi.fn(),
  uploadMedia: vi.fn()
}))
const saveSession = vi.hoisted(() => vi.fn())
const saveSupportSyncSession = vi.hoisted(() => vi.fn())
const widget = reactive({ config: {}, isOpen: true })
const user = reactive({ userSessionToken: '', isVisitor: true, userID: null })
const chat = reactive({ currentConversation: {}, drafts: {} })
const proactive = reactive({ pending: null, replyPayload: vi.fn(), replied: vi.fn() })

vi.mock('@widget/api/index.js', async (importOriginal) => ({
  ...(await importOriginal()), default: api, saveSession, saveSupportSyncSession
}))
vi.mock('@widget/store/widget.js', () => ({ useWidgetStore: () => widget }))
vi.mock('@widget/store/chat.js', () => ({ useChatStore: () => chat }))
vi.mock('@widget/store/user.js', () => ({ useUserStore: () => user }))
vi.mock('@widget/store/proactive.js', () => ({ useProactiveStore: () => proactive }))
vi.mock('@widget/websocket.js', () => ({ sendWidgetTyping: vi.fn() }))
vi.mock('@shared-ui/utils/http.js', () => ({ handleHTTPError: (error) => error }))

import MessageInput from './MessageInput.vue'

let app
let host
let instance
const onError = vi.fn()
const settle = async () => {
  await nextTick()
  await nextTick()
  await nextTick()
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const response = () => ({
  data: {
    data: {
      conversation: { uuid: 'created-conversation' },
      messages: [{ uuid: 'first-file', content: '', attachments: [{ name: 'receipt.txt' }] }],
      session_token: 'new-session',
      user: { user_id: 42, is_visitor: true }
    }
  }
})
const file = () => new File(['receipt'], 'receipt.txt', { type: 'text/plain' })
const image = (name = 'clipboard.png') => new File(['clipboard image'], name, { type: 'image/png' })
const sendButton = () => host.querySelector('[aria-label="globals.messages.send"]')
const send = async () => {
  sendButton().click()
  await settle()
}
const select = async (files) => {
  const input = host.querySelector('input[type="file"]')
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
}
const transfer = async (type, data, { alreadyHandled = false } = {}) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data })
  if (alreadyHandled) event.preventDefault()
  host.querySelector('textarea').dispatchEvent(event)
  await settle()
  return event
}
const paste = (data, options) => transfer('paste', data, options)
const previewImage = () => host.querySelector('img[src^="blob:"]')
const mount = async () => {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({
    render: () =>
      h(MessageInput, {
        ref: (value) => {
          instance = value
        },
        onError
      })
  })
  app.config.globalProperties.$t = (key) => key
  app.mount(host)
  await settle()
}

beforeEach(() => {
  vi.clearAllMocks()
  class PreviewURL extends URL {
    static createObjectURL = vi.fn(() => 'blob:attachment-preview')
    static revokeObjectURL = vi.fn()
  }
  vi.stubGlobal('URL', PreviewURL)
  for (const mock of Object.values(api)) mock.mockReset()
  api.initChatConversation.mockResolvedValue(response())
  api.sendChatMessage.mockResolvedValue({ data: { data: { uuid: 'text-message' } } })
  widget.config = { features: { file_upload: true }, visitors: { quick_replies: ['Hello'] } }
  user.userSessionToken = ''
  user.isVisitor = true
  user.userID = null
  chat.currentConversation = {}
  chat.drafts = {}
  Object.assign(chat, {
    addConversationToList: vi.fn(),
    setCurrentConversation: vi.fn((conversation) => {
      chat.currentConversation = conversation
    }),
    replaceMessages: vi.fn(),
    addPendingMessage: vi.fn(() => 'pending-file'),
    replaceMessage: vi.fn(),
    updateConversationListLastMessage: vi.fn(),
    removeMessage: vi.fn()
  })
  proactive.pending = null
  proactive.replyPayload.mockReturnValue({})
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  vi.unstubAllGlobals()
})

it.each([false, true])('settles a pending reply only for the sending account and conversation (reset=%s)', async reset => {
  const pending = deferred()
  api.sendChatMessage.mockReturnValue(pending.promise)
  chat.currentConversation = { uuid: 'original' }
  chat.drafts = { original: 'Sending' }
  await mount()
  host.querySelector('[aria-label="globals.messages.send"]').click()
  await settle()
  expect(api.sendChatMessage).toHaveBeenCalledExactlyOnceWith('original', { message: 'Sending' })
  if (reset) chat.drafts = {}
  chat.currentConversation = { uuid: 'other' }
  const sent = { uuid: 'sent-to-original' }
  pending.resolve({ data: { data: sent } })
  await settle()
  if (reset) {
    expect(chat.replaceMessage).not.toHaveBeenCalled()
    expect(chat.updateConversationListLastMessage).not.toHaveBeenCalled()
  } else {
    expect(chat.replaceMessage).toHaveBeenCalledExactlyOnceWith('original', 'pending-file', sent)
    expect(chat.updateConversationListLastMessage).toHaveBeenCalledExactlyOnceWith('original', sent)
  }
})

it('keeps the signed session private when the first message is an attachment', async () => {
  const result = response()
  result.data.data.identity_provider = 'support-sync'
  result.data.data.user.is_visitor = false
  api.initChatConversation.mockResolvedValue(result)
  await mount()
  await select([file()])
  expect(saveSupportSyncSession).toHaveBeenCalledExactlyOnceWith('new-session', { user_id: 42, is_visitor: false }, user)
  expect(saveSession).not.toHaveBeenCalled()
  expect(chat.currentConversation.uuid).toBe('created-conversation')
})

it('retains the first attachment when refresh has already opened the same verified account', async () => {
  const request = deferred()
  api.initChatConversation.mockReturnValue(request.promise)
  await mount()
  await select([file()])
  user.userSessionToken = 'refreshed-session'
  user.userID = 42
  const result = response()
  result.data.data.identity_provider = 'support-sync'
  result.data.data.user.is_visitor = false
  request.resolve(result)
  await settle()
  expect(saveSupportSyncSession).not.toHaveBeenCalled()
  expect(chat.currentConversation.uuid).toBe('created-conversation')
})

describe('composer focus', () => {
  it('keeps the visible prompt out of the editable value and labels the textarea', async () => {
    await mount()
    const textarea = host.querySelector('textarea')
    expect(textarea.value).toBe('')
    expect(textarea.placeholder).toBe('\u200b')
    expect(textarea.getAttribute('aria-label')).toBe('globals.terms.typeMessage')
    const prompt = textarea.nextElementSibling
    expect(prompt.textContent.trim()).toBe('globals.terms.typeMessage')
    expect(prompt.getAttribute('aria-hidden')).toBe('true')
  })

  it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
    'leaves Enter to the IME during composition (%o) and sends the confirmed text on the next Enter',
    async ime => {
      chat.currentConversation = { uuid: 'original' }
      chat.drafts = { original: '你好' }
      await mount()
      const textarea = host.querySelector('textarea')
      const enter = (options = {}) => textarea.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true, ...options
      }))
      expect(enter(ime)).toBe(true)
      await settle()
      expect(api.sendChatMessage).not.toHaveBeenCalled()
      expect(textarea.value).toBe('你好')
      textarea.value = '你好，请问'
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
      expect(enter({ shiftKey: true })).toBe(true)
      expect(enter()).toBe(false)
      await settle()
      expect(api.sendChatMessage).toHaveBeenCalledExactlyOnceWith('original', { message: '你好，请问' })
      expect(textarea.value).toBe('')
    }
  )

  const press = (target, button = 0) =>
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button }))

  it.each(['text padding', 'border', 'toolbar space', 'outer padding'])(
    'focuses immediately and keeps the caret on repeated clicks on %s',
    async (area) => {
      chat.drafts.new = 'Keep this selection'
      await mount()
      const textarea = host.querySelector('textarea')
      const padding = textarea.parentElement
      const container = padding.parentElement
      const targets = {
        'text padding': padding,
        border: container,
        'toolbar space': container.lastElementChild,
        'outer padding': container.parentElement
      }
      const target = targets[area]
      const outside = document.createElement('button')
      host.append(outside)
      outside.focus()
      const focus = vi.spyOn(textarea, 'focus')

      expect(press(target)).toBe(true)
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(document.activeElement).toBe(textarea)
      expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })

      textarea.setSelectionRange(5, 9)
      expect(press(target)).toBe(false)
      expect(press(target, 2)).toBe(true)
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await settle()

      expect(focus).toHaveBeenCalledTimes(1)
      expect(textarea.selectionStart).toBe(5)
      expect(textarea.selectionEnd).toBe(9)
    }
  )

  it('leaves native textarea selection and toolbar button focus alone', async () => {
    chat.drafts.new = 'Keep this selection'
    await mount()
    const textarea = host.querySelector('textarea')
    textarea.setSelectionRange(5, 9)
    const focus = vi.spyOn(textarea, 'focus')
    expect(press(textarea)).toBe(true)
    textarea.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(focus).not.toHaveBeenCalled()
    expect(textarea.selectionStart).toBe(5)
    expect(textarea.selectionEnd).toBe(9)

    const attach = host.querySelector('[aria-label="globals.messages.attachFile"]')
    expect(press(attach)).toBe(true)
    attach.focus()
    attach.click()
    await settle()
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(attach)
  })
})

describe('suggested reply focus', () => {
  it.each([
    { focused: true, failed: false },
    { focused: false, failed: false },
    { focused: false, failed: true }
  ])('keeps composer state while sending (focused=$focused, failed=$failed)', async ({ focused, failed }) => {
    const pending = deferred()
    api.sendChatMessage.mockReturnValue(pending.promise)
    chat.currentConversation = { uuid: 'original' }
    chat.drafts.original = 'Unsent draft'
    await mount()

    const textarea = host.querySelector('textarea')
    if (!focused) textarea.blur()
    const activeElement = document.activeElement
    const focus = vi.spyOn(textarea, 'focus')
    const sending = instance.sendSuggestedReply('Resolved')
    await settle()

    expect(api.sendChatMessage).toHaveBeenCalledExactlyOnceWith('original', { message: 'Resolved' })
    expect(textarea.disabled).toBe(false)
    expect(sendButton().disabled).toBe(true)
    expect(document.activeElement).toBe(activeElement)
    expect(textarea.value).toBe('Unsent draft')

    if (failed) pending.reject(new Error('Send rejected'))
    else pending.resolve({ data: { data: { uuid: 'feedback' } } })
    await sending
    await settle()

    expect(document.activeElement).toBe(activeElement)
    expect(focus).not.toHaveBeenCalled()
    expect(textarea.value).toBe('Unsent draft')
    expect(sendButton().disabled).toBe(false)
  })
})

describe('first-message attachments', () => {
  it('starts a conversation with the file and retains the unsent text draft', async () => {
    chat.drafts.new = 'Keep this text until I send it'
    await mount()
    expect(host.querySelector('[aria-label="globals.messages.attachFile"]')).not.toBeNull()
    const attachment = file()
    await select([attachment])

    expect(api.initChatConversation).toHaveBeenCalledExactlyOnceWith({ message: '' }, [attachment])
    expect(api.uploadMedia).not.toHaveBeenCalled()
    expect(saveSession).toHaveBeenCalledWith(
      'new-session',
      { user_id: 42, is_visitor: true },
      user,
      true
    )
    expect(chat.replaceMessages).toHaveBeenCalledWith(response().data.data.messages, response().data.data)
    expect(chat.currentConversation.uuid).toBe('created-conversation')
    expect(host.querySelector('textarea').value).toBe('Keep this text until I send it')
    expect(chat.drafts.new).toBeUndefined()

    host.querySelector('[aria-label="globals.messages.send"]').click()
    await settle()
    expect(api.sendChatMessage).toHaveBeenCalledWith('created-conversation', {
      message: 'Keep this text until I send it'
    })
    expect(api.initChatConversation).toHaveBeenCalledTimes(1)
  })

  it('blocks Enter, suggested replies, and a second file while the initial upload is pending', async () => {
    const pending = deferred()
    api.initChatConversation.mockReturnValue(pending.promise)
    chat.drafts.new = 'Unsent draft'
    await mount()
    await select([file()])

    const textarea = host.querySelector('textarea')
    expect(textarea.disabled).toBe(true)
    expect(host.querySelector('input[type="file"]').disabled).toBe(true)
    expect(
      host.querySelector('[aria-label="globals.messages.attachFile"]').getAttribute('aria-busy')
    ).toBe('true')
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    instance.sendQuickReply('Do not replace draft')
    await select([file()])
    expect(chat.drafts.new).toBe('Unsent draft')
    expect(api.initChatConversation).toHaveBeenCalledTimes(1)
    expect(api.sendChatMessage).not.toHaveBeenCalled()

    pending.resolve(response())
    await settle()
    expect(textarea.disabled).toBe(false)
  })

  it('keeps the draft and permits retrying the same file after a failed initial upload', async () => {
    api.initChatConversation.mockRejectedValueOnce(new Error('Upload rejected'))
    chat.drafts.new = 'Please keep this'
    await mount()
    const attachment = file()
    await select([attachment])
    expect(onError).toHaveBeenCalledWith('Upload rejected')
    expect(chat.addConversationToList).not.toHaveBeenCalled()
    expect(chat.drafts.new).toBe('Please keep this')
    expect(host.querySelector('input[type="file"]').disabled).toBe(false)

    await select([attachment])
    expect(api.initChatConversation).toHaveBeenCalledTimes(2)
    expect(chat.currentConversation.uuid).toBe('created-conversation')
    expect(onError).toHaveBeenLastCalledWith('')
  })

  it('does nothing for cancelled selection or when uploads are disabled', async () => {
    await mount()
    await select([])
    widget.config.features.file_upload = false
    await settle()
    expect(host.querySelector('[aria-label="globals.messages.attachFile"]')).toBeNull()
    await select([file()])
    expect(api.initChatConversation).not.toHaveBeenCalled()
    expect(api.uploadMedia).not.toHaveBeenCalled()
  })

  it('includes campaign context and moves its draft to the created conversation', async () => {
    proactive.pending = { id: 'campaign-delivery' }
    proactive.replyPayload.mockReturnValue({
      delivery_id: 'campaign-delivery',
      browser_key: 'browser-key'
    })
    chat.drafts['campaign-delivery'] = 'Campaign reply draft'
    user.userSessionToken = 'existing-session'
    await mount()
    await select([file()])
    expect(api.initChatConversation.mock.calls[0][0]).toEqual({
      message: '',
      delivery_id: 'campaign-delivery',
      browser_key: 'browser-key'
    })
    expect(saveSession).not.toHaveBeenCalled()
    expect(proactive.replied).toHaveBeenCalledOnce()
    expect(chat.drafts['created-conversation']).toBe('Campaign reply draft')
    expect(chat.drafts['campaign-delivery']).toBeUndefined()
  })

  it('does not replace a different conversation opened during the initial upload', async () => {
    const pending = deferred()
    api.initChatConversation.mockReturnValue(pending.promise)
    await mount()
    await select([file()])
    chat.currentConversation = { uuid: 'other-conversation' }
    pending.resolve(response())
    await settle()
    expect(chat.addConversationToList).toHaveBeenCalledOnce()
    expect(chat.currentConversation.uuid).toBe('other-conversation')
    expect(chat.replaceMessages).not.toHaveBeenCalled()
  })

  it.each(['anonymous reset', 'signed-in logout', 'identity switch'])(
    'discards the initial upload response after %s',
    async (reset) => {
      const pending = deferred()
      api.initChatConversation.mockReturnValue(pending.promise)
      user.userSessionToken = reset === 'anonymous reset' ? '' : 'old-session'
      chat.drafts.new = 'Private draft'
      await mount()
      await select([file()])

      chat.drafts = {}
      chat.currentConversation = {}
      user.userSessionToken = reset === 'identity switch' ? 'another-session' : ''
      pending.resolve(response())
      await settle()

      expect(saveSession).not.toHaveBeenCalled()
      expect(chat.addConversationToList).not.toHaveBeenCalled()
      expect(chat.setCurrentConversation).not.toHaveBeenCalled()
      expect(chat.replaceMessages).not.toHaveBeenCalled()
      expect(proactive.replied).not.toHaveBeenCalled()
      expect(chat.drafts).toEqual({})
      expect(host.querySelector('textarea').disabled).toBe(false)
    }
  )

  it.each([false, true])(
    'settles an existing upload in its original conversation (failure=%s)',
    async (fails) => {
      const pending = deferred()
      api.uploadMedia.mockReturnValue(pending.promise)
      chat.currentConversation = { uuid: 'original-conversation' }
      await mount()
      const attachment = file()
      await select([attachment])
      chat.currentConversation = { uuid: 'other-conversation' }
      if (fails) pending.reject(new Error('Upload failed'))
      else pending.resolve({ data: { data: { uuid: 'uploaded-file' } } })
      await settle()
      expect(api.initChatConversation).not.toHaveBeenCalled()
      expect(api.uploadMedia).toHaveBeenCalledExactlyOnceWith('original-conversation', [attachment])
      if (fails)
        expect(chat.removeMessage).toHaveBeenCalledWith('original-conversation', 'pending-file')
      else
        expect(chat.replaceMessage).toHaveBeenCalledWith('original-conversation', 'pending-file', {
          uuid: 'uploaded-file'
        })
      expect(chat.currentConversation.uuid).toBe('other-conversation')
    }
  )
})

describe('clipboard images', () => {
  const imageItem = (attachment) => ({
    kind: 'file',
    type: 'image/png',
    getAsFile: () => attachment
  })

  it('previews one image from clipboard files also listed as items and sends only after clicking', async () => {
    await mount()
    const attachment = image()
    const other = image('second.png')
    const event = await paste({
      files: [attachment, other],
      items: [imageItem(attachment), imageItem(other)]
    })

    expect(event.defaultPrevented).toBe(true)
    expect(previewImage()).not.toBeNull()
    expect(URL.createObjectURL).toHaveBeenCalledExactlyOnceWith(attachment)
    expect(sendButton().disabled).toBe(false)
    host.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle()
    expect(api.initChatConversation).not.toHaveBeenCalled()
    expect(api.uploadMedia).not.toHaveBeenCalled()
    await send()

    expect(api.initChatConversation).toHaveBeenCalledExactlyOnceWith({ message: '' }, [attachment])
    expect(previewImage()).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:attachment-preview')
  })

  it('accepts a WebView image exposed only through clipboard items and lets visitors remove it', async () => {
    await mount()
    const attachment = image()
    const event = await paste({ files: [], items: [imageItem(attachment)] })

    expect(event.defaultPrevented).toBe(true)
    expect(previewImage()).not.toBeNull()
    host.querySelector('[aria-label="globals.terms.remove"]').click()
    await settle()

    expect(previewImage()).toBeNull()
    expect(sendButton().disabled).toBe(true)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:attachment-preview')
    expect(api.initChatConversation).not.toHaveBeenCalled()
    expect(api.uploadMedia).not.toHaveBeenCalled()
  })

  it('uses one send if a WebView forwards a second clipboard event for the same image', async () => {
    chat.currentConversation = { uuid: 'active-conversation' }
    chat.drafts['active-conversation'] = 'Screenshot of the problem'
    api.uploadMedia.mockResolvedValue({ data: { data: { uuid: 'message-with-image' } } })
    await mount()
    await paste({ files: [image()] })
    await paste({ files: [], items: [imageItem(image())] })

    expect(previewImage()).not.toBeNull()
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(api.uploadMedia).not.toHaveBeenCalled()
    await send()

    expect(api.uploadMedia).toHaveBeenCalledExactlyOnceWith(
      'active-conversation',
      [expect.objectContaining({ type: 'image/png' })],
      'Screenshot of the problem'
    )
    expect(api.sendChatMessage).not.toHaveBeenCalled()
  })

  it('previews a dropped image before sending it', async () => {
    await mount()
    const attachment = image('dropped.png')
    const event = await transfer('drop', { files: [attachment] })

    expect(event.defaultPrevented).toBe(true)
    expect(previewImage()).not.toBeNull()
    expect(api.initChatConversation).not.toHaveBeenCalled()
    await send()

    expect(api.initChatConversation).toHaveBeenCalledExactlyOnceWith({ message: '' }, [attachment])
  })

  it('leaves text paste and events already handled by the host alone', async () => {
    await mount()
    const text = await paste({ files: [], items: [{ kind: 'string', type: 'text/plain' }] })
    expect(text.defaultPrevented).toBe(false)

    await paste({ files: [image()] }, { alreadyHandled: true })
    expect(previewImage()).toBeNull()
    expect(sendButton().disabled).toBe(true)
    expect(api.initChatConversation).not.toHaveBeenCalled()
    expect(api.uploadMedia).not.toHaveBeenCalled()
  })

  it('honors the inbox setting that disables file uploads', async () => {
    widget.config.features.file_upload = false
    await mount()

    const event = await paste({ files: [image()] })

    expect(event.defaultPrevented).toBe(false)
    expect(previewImage()).toBeNull()
    expect(sendButton().disabled).toBe(true)
    expect(api.initChatConversation).not.toHaveBeenCalled()
    expect(api.uploadMedia).not.toHaveBeenCalled()
  })

  it('retains the image and message when replying fails so Send can retry both', async () => {
    chat.currentConversation = { uuid: 'active-conversation' }
    chat.drafts['active-conversation'] = 'Please check this screenshot'
    api.uploadMedia
      .mockRejectedValueOnce(new Error('Upload rejected'))
      .mockResolvedValueOnce({ data: { data: { uuid: 'sent-with-attachment' } } })
    await mount()
    const attachment = image()
    await paste({ files: [attachment] })
    await send()

    expect(onError).toHaveBeenCalledWith('Upload rejected')
    expect(previewImage()).not.toBeNull()
    expect(host.querySelector('textarea').value).toBe('Please check this screenshot')
    expect(chat.removeMessage).toHaveBeenCalledWith('active-conversation', 'pending-file')

    await send()

    expect(api.uploadMedia).toHaveBeenCalledTimes(2)
    expect(api.uploadMedia).toHaveBeenLastCalledWith('active-conversation', [attachment], 'Please check this screenshot')
    expect(previewImage()).toBeNull()
    expect(host.querySelector('textarea').value).toBe('')
  })

  it('clears a staged image on an identity reset without sending it', async () => {
    await mount()
    await paste({ files: [image()] })
    expect(previewImage()).not.toBeNull()

    chat.drafts = {}
    await settle()

    expect(previewImage()).toBeNull()
    expect(sendButton().disabled).toBe(true)
    expect(api.initChatConversation).not.toHaveBeenCalled()
  })
})
