// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, watch } from 'vue'
import { useDraftManager } from './useDraftManager'
import { MACRO_CONTEXT } from '@main/constants/conversation'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents'

const api = vi.hoisted(() => ({ saveDraft: vi.fn(), deleteDraft: vi.fn() }))
const emit = vi.fn()
let store, user, app, editor, uuid, type, files

vi.mock('@main/api', () => ({ default: api }))
vi.mock('@main/stores/conversation', () => ({ useConversationStore: () => store }))
vi.mock('@main/stores/user', () => ({ useUserStore: () => user }))
vi.mock('@main/composables/useEmitter', () => ({ useEmitter: () => ({ emit }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key }) }))

const tick = async (ms = 0) => {
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
}

async function mount () {
  app = createApp({
    setup () {
      files = ref([])
      editor = useDraftManager(uuid, type, files)
      watch(editor.loadedAttachments, attachments => { files.value = [...attachments] })
      return () => h('div')
    }
  })
  app.mount(document.createElement('div'))
  await tick()
}

async function edit (text) {
  editor.htmlContent.value = text
  await tick(500)
}

function deferWrite () {
  let resolve, reject
  api.saveDraft.mockImplementationOnce(() => new Promise((done, fail) => {
    resolve = done
    reject = fail
  }))
  return { succeed: () => resolve(), fail: () => reject(new Error('offline')) }
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  api.saveDraft.mockResolvedValue({})
  api.deleteDraft.mockResolvedValue({})
  const drafts = new Map()
  const macros = reactive({ [MACRO_CONTEXT.REPLY]: {} })
  store = {
    macros, drafts, draftsReady: Promise.resolve(),
    getMacro: key => macros[key],
    getDraft: (id, kind) => drafts.get([id, kind].join(':')),
    setDraft: (id, kind, draft) => drafts.set([id, kind].join(':'), draft),
    removeDraft: (id, kind) => drafts.delete([id, kind].join(':'))
  }
  user = reactive({ userID: 42 })
  uuid = ref('a')
  type = ref('reply')
  await mount()
})

afterEach(() => {
  app?.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('reply draft synchronization', () => {
  it('limits automatic retries, warns once and resends unchanged content when the network returns', async () => {
    api.saveDraft.mockRejectedValue(new Error('offline'))
    await edit('<p>unsent</p>')
    expect(store.getDraft('a', 'reply').content).toBe('<p>unsent</p>')
    await tick(60000)
    expect(api.saveDraft).toHaveBeenCalledTimes(4)
    expect(emit).toHaveBeenCalledExactlyOnceWith(EMITTER_EVENTS.SHOW_TOAST, {
      variant: 'destructive', description: 'replyBox.draftSyncFailed'
    })
    api.saveDraft.mockResolvedValue({})
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(30000)
    expect(api.saveDraft).toHaveBeenCalledTimes(5)
    expect(api.saveDraft).toHaveBeenLastCalledWith('a', 'reply', { content: '<p>unsent</p>', meta: {} })
    window.dispatchEvent(new Event('online'))
    await tick()
    expect(api.saveDraft).toHaveBeenCalledTimes(5)
  })

  it('serializes writes and coalesces intermediate edits behind a slow save', async () => {
    const initial = deferWrite()
    await edit('one')
    await edit('two')
    await edit('three')
    expect(api.saveDraft).toHaveBeenCalledOnce()
    initial.fail()
    await tick(30000)
    expect(api.saveDraft.mock.calls.map(([, , draft]) => draft.content)).toEqual(['one', 'three'])
    expect(emit).not.toHaveBeenCalled()
  })

  it('orders the final delete after an outstanding save and never retries an older edit', async () => {
    const initial = deferWrite()
    await edit('first')
    await edit('sent')
    editor.clearDraft()
    await tick(500)
    expect(api.deleteDraft).not.toHaveBeenCalled()
    initial.succeed()
    await tick(30000)
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(api.deleteDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply')
    expect(store.getDraft('a', 'reply')).toBeUndefined()
    expect(editor.htmlContent.value).toBe('')
  })

  it('settles a sent reply after switching mode without clearing a newer private note', async () => {
    await edit('original')
    const finish = editor.beginDraftSend('a', 'reply')
    type.value = 'private_note'
    await tick()
    await edit('another draft')
    expect(finish()).toBe(false)
    await tick(1000)
    expect(editor.htmlContent.value).toBe('another draft')
    expect(store.getDraft('a', 'private_note').content).toBe('another draft')
    expect(store.getDraft('a', 'reply')).toBeUndefined()
    expect(api.deleteDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply')
  })

  it('a late send response cannot delete newer text or changed macro actions', async () => {
    const macro = { id: 1, actions: [{ type: 'status', value: ['open'], display_value: ['Open'] }] }
    store.macros[MACRO_CONTEXT.REPLY] = macro
    await edit('original')
    const first = editor.beginDraftSend('a', 'reply')
    store.macros[MACRO_CONTEXT.REPLY].actions[0].value = ['closed']
    expect(first()).toBe(false)
    const second = editor.beginDraftSend('a', 'reply')
    await edit('new reply')
    expect(second()).toBe(false)
    expect(editor.htmlContent.value).toBe('new reply')
    expect(store.getDraft('a', 'reply').meta.macro_actions[0].value).toEqual(['closed'])
    expect(api.deleteDraft).not.toHaveBeenCalled()
  })

  it('keeps only unsent attachments after a partially accepted WhatsApp reply', async () => {
    files.value = [1, 2].map(id => ({
      id, uuid: 'file-' + id, size: 20, filename: id + '.png', content_type: 'image/png'
    }))
    await edit('caption')
    const finish = editor.beginDraftSend('a', 'reply')
    expect(finish(new Set([1]))).toBe(true)
    await tick(1000)
    expect(editor.htmlContent.value).toBe('')
    expect(files.value.map(file => file.id)).toEqual([2])
    expect(store.getDraft('a', 'reply').meta.attachments.map(file => file.id)).toEqual([2])
    expect(api.deleteDraft).not.toHaveBeenCalled()
  })

  it('clears the original draft after a successful send without restoring it from a queued save', async () => {
    editor.htmlContent.value = 'original'
    const finish = editor.beginDraftSend('a', 'reply')
    expect(finish()).toBe(true)
    await tick(2000)
    expect(editor.htmlContent.value).toBe('')
    expect(api.saveDraft).not.toHaveBeenCalled()
    expect(api.deleteDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply')
  })

  it('retries a failed delete on foreground without restoring sent content', async () => {
    await edit('sent')
    api.deleteDraft.mockRejectedValueOnce(new Error('offline'))
    editor.clearDraft()
    await tick()
    expect(store.getDraft('a', 'reply')).toBeUndefined()
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(30000)
    expect(api.deleteDraft).toHaveBeenCalledTimes(2)
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(editor.htmlContent.value).toBe('')
  })

  it('supersedes a failed delete with text entered before the debounce expires', async () => {
    api.deleteDraft.mockRejectedValueOnce(new Error('offline'))
    editor.clearDraft()
    await tick()
    editor.htmlContent.value = 'new reply'
    window.dispatchEvent(new Event('online'))
    await tick(30000)
    expect(api.deleteDraft).toHaveBeenCalledOnce()
    expect(api.saveDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply', { content: 'new reply', meta: {} })
  })

  it('keeps failed saves separate across conversations, private notes and replies', async () => {
    api.saveDraft.mockRejectedValueOnce(new Error('offline'))
    await edit('first')
    type.value = 'private_note'
    await tick()
    await edit('note')
    uuid.value = 'b'
    type.value = 'reply'
    await tick()
    await edit('second')
    await tick(2000)
    expect(api.saveDraft.mock.calls.map(([id, kind, draft]) => [id, kind, draft.content])).toEqual([
      ['a', 'reply', 'first'], ['a', 'private_note', 'note'], ['b', 'reply', 'second'], ['a', 'reply', 'first']
    ])
    expect(editor.htmlContent.value).toBe('second')
  })

  it('flushes edits on unmount, pauses retries and resumes the same queue on remount', async () => {
    api.saveDraft.mockRejectedValueOnce(new Error('offline'))
    editor.htmlContent.value = 'leaving'
    await nextTick()
    app.unmount()
    window.dispatchEvent(new Event('online'))
    await tick(30000)
    expect(api.saveDraft).toHaveBeenCalledOnce()
    await mount()
    expect(editor.htmlContent.value).toBe('leaving')
    expect(api.saveDraft).toHaveBeenCalledTimes(2)
    await tick(30000)
    expect(api.saveDraft).toHaveBeenCalledTimes(2)
  })

  it('saves the old editor to its original conversation when route change and unmount coincide', async () => {
    editor.htmlContent.value = 'before navigating away'
    uuid.value = null
    app.unmount()
    app = null
    await tick(5000)
    expect(api.saveDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply', {
      content: 'before navigating away', meta: {}
    })
    expect(api.deleteDraft).not.toHaveBeenCalled()
  })

  it('waits for the current agent before allowing edits or saving an empty editor', async () => {
    user.userID = null
    await tick()
    expect(editor.isLoading.value).toBe(true)
    store.setDraft('a', 'reply', { content: 'saved draft', meta: {} })
    user.userID = 21
    await tick(500)
    expect(editor.isLoading.value).toBe(false)
    expect(editor.htmlContent.value).toBe('saved draft')
    expect(api.saveDraft).not.toHaveBeenCalled()
    expect(api.deleteDraft).not.toHaveBeenCalled()
  })

  it('prevents a late failure from an unmounted editor from undoing a successful send', async () => {
    const initial = deferWrite()
    await edit('sent')
    app.unmount()
    await mount()
    editor.clearDraft()
    await tick()
    expect(api.deleteDraft).not.toHaveBeenCalled()
    initial.fail()
    await tick(30000)
    expect(api.deleteDraft).toHaveBeenCalledExactlyOnceWith('a', 'reply')
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(emit).not.toHaveBeenCalled()
  })

  it('discards queued, debounced and in-flight work on account change', async () => {
    const initial = deferWrite()
    await edit('private')
    await edit('queued')
    editor.htmlContent.value = 'pending'
    await nextTick()
    user.userID = 99
    initial.fail()
    window.dispatchEvent(new Event('online'))
    await tick(30000)
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(api.deleteDraft).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    expect(editor.htmlContent.value).toBe('')
    expect(store.getDraft('a', 'reply')).toBeUndefined()
    await edit('new account')
    expect(api.saveDraft).toHaveBeenLastCalledWith('a', 'reply', { content: 'new account', meta: {} })
  })

  it('does not reload or retry an earlier account’s draft after remounting', async () => {
    api.saveDraft.mockRejectedValueOnce(new Error('offline'))
    await edit('private')
    app.unmount()
    user.userID = 99
    await mount()
    window.dispatchEvent(new Event('online'))
    await tick(30000)
    expect(editor.htmlContent.value).toBe('')
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(api.deleteDraft).not.toHaveBeenCalled()
  })
})
