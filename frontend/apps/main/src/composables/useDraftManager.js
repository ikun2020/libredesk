import { onUnmounted, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { useConversationStore } from '@main/stores/conversation'
import { useUserStore } from '@main/stores/user'
import { useEmitter } from '@main/composables/useEmitter'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents.js'
import { MACRO_CONTEXT } from '@main/constants/conversation'
import { getTextFromHTML } from '@shared-ui/utils/string.js'
import api from '@main/api'

const hasKeys = (obj, keys) => Boolean(obj) && keys.every(key => key in obj)

const validateMacroActions = (actions) => {
  if (!Array.isArray(actions)) return []
  return actions.filter(action =>
    hasKeys(action, ['type', 'value', 'display_value']) &&
    Array.isArray(action.value) &&
    Array.isArray(action.display_value)
  )
}

const validateAttachments = (attachments) => {
  if (!Array.isArray(attachments)) return []
  return attachments.filter(attachment =>
    hasKeys(attachment, ['id', 'size', 'uuid', 'filename', 'content_type'])
  )
}

const isDraftEmpty = (draft) => {
  const content = draft?.content || ''
  const hasText = getTextFromHTML(content).length > 0
  const hasInlineImage = /<img\b/i.test(content)
  const hasAttachments = draft?.meta?.attachments?.length > 0
  const hasMacroActions = draft?.meta?.macro_actions?.length > 0
  return !hasText && !hasInlineImage && !hasAttachments && !hasMacroActions
}

const draftKey = (uuid, type) => `${uuid}::${type}`

const metaSignature = (meta) =>
  JSON.stringify({
    macro_id: meta?.macro_id || 0,
    macro_actions: meta?.macro_actions || [],
    attachments: (meta?.attachments || []).map(a => a.uuid)
  })

const sameDraft = (a, b) => {
  if (isDraftEmpty(a) && isDraftEmpty(b)) return true
  return (a?.content || '') === (b?.content || '') && metaSignature(a?.meta) === metaSignature(b?.meta)
}

// The optimistic store is shared by successive reply boxes. Keep their writes in
// the same order, including a delete that supersedes a slow or failed save.
const draftQueues = new WeakMap()
const retryDelays = [2000, 5000, 10000]

function getDraftQueue (store, userStore) {
  const account = userStore.userID
  const existing = draftQueues.get(store)
  if (existing?.account === account) return existing
  // A different agent may have signed in while the composer was unmounted.
  if (existing && existing.cachedDrafts === store.drafts) store.drafts.clear()

  const pending = new Map()
  let chain = Promise.resolve()
  let warned = false
  const active = () => userStore.userID === account && draftQueues.get(store) === queue
  const schedule = (job) => {
    if (job.queued || !active()) return
    clearTimeout(job.timer)
    job.queued = true
    const current = () => active() && pending.get(job.key) === job
    chain = chain.then(async () => {
      if (!current()) return
      try {
        if (job.draft) await api.saveDraft(job.uuid, job.type, job.draft)
        else await api.deleteDraft(job.uuid, job.type)
      } catch {
        if (!current()) return
        job.queued = false
        if (!queue.notify) return
        if (!warned) queue.notify()
        warned = true
        if (job.attempt < retryDelays.length) {
          job.timer = setTimeout(() => schedule(job), retryDelays[job.attempt++])
        }
        return
      }
      if (!current()) return
      pending.delete(job.key)
      if (!pending.size) warned = false
    })
  }
  const queue = {
    account,
    active,
    notify: null,
    write (uuid, type, draft) {
      const key = draftKey(uuid, type)
      const previous = pending.get(key)
      if (previous && sameDraft(previous.draft, draft)) return
      clearTimeout(previous?.timer)
      const job = { key, uuid, type, draft, attempt: 0 }
      pending.set(key, job)
      schedule(job)
    },
    retry () {
      pending.forEach(schedule)
    },
    pause () {
      pending.forEach(job => clearTimeout(job.timer))
      queue.cachedDrafts = store.drafts
      queue.notify = null
    }
  }
  draftQueues.set(store, queue)
  return queue
}

export function useDraftManager (conversationUUID, messageType, uploadedFiles = null) {
  const conversationStore = useConversationStore()
  const userStore = useUserStore()
  const emitter = useEmitter()
  const { t } = useI18n()
  const notify = () => emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
    variant: 'destructive',
    description: t('replyBox.draftSyncFailed')
  })
  let queue, debounceTimer
  let disposed = false
  const htmlContent = ref('')
  const textContent = ref('')
  const isLoading = ref(false)
  const loadedAttachments = ref([])
  const loadedMacroActions = ref([])
  const loadedMacroID = ref(0)

  // The route can change before teardown. Only flush into the draft that owns the editor.
  let loaded = null

  const buildDraft = () => {
    const meta = {}
    const macro = conversationStore.getMacro(MACRO_CONTEXT.REPLY)
    const macroActions = macro?.actions || []
    if (macro?.id > 0) meta.macro_id = macro.id
    if (macroActions.length > 0) meta.macro_actions = JSON.parse(JSON.stringify(macroActions))
    if (uploadedFiles?.value?.length > 0) {
      meta.attachments = uploadedFiles.value.map(file => ({
        id: file.id,
        url: file.url,
        size: file.size,
        uuid: file.uuid,
        filename: file.filename,
        content_type: file.content_type,
        disposition: file.disposition
      }))
    }
    return { content: htmlContent.value, meta }
  }

  const applyDraft = (draft) => {
    htmlContent.value = draft?.content || ''
    textContent.value = ''
    loadedAttachments.value = validateAttachments(draft?.meta?.attachments)
    loadedMacroActions.value = validateMacroActions(draft?.meta?.macro_actions)
    loadedMacroID.value = Number(draft?.meta?.macro_id) > 0 ? Number(draft.meta.macro_id) : 0
  }

  const load = async (uuid, type, owner) => {
    isLoading.value = true
    loaded = null
    // Prefetch may still be in flight on a fresh page load; reading the store now would apply an empty draft.
    const before = htmlContent.value
    await conversationStore.draftsReady
    if (disposed || !owner.active()) return
    // If the user typed while drafts were still loading, keep their input instead of clobbering it.
    if (htmlContent.value === before) {
      applyDraft(conversationStore.getDraft(uuid, type))
    }
    loaded = { uuid, type }
    isLoading.value = false
  }

  // Optimistic edits stay available when the user switches conversations.
  const save = (uuid, type) => {
    if (!queue?.active()) return
    const draft = buildDraft()
    if (sameDraft(draft, conversationStore.getDraft(uuid, type))) return
    if (isDraftEmpty(draft)) {
      conversationStore.removeDraft(uuid, type)
      queue.write(uuid, type, null)
    } else {
      conversationStore.setDraft(uuid, type, draft)
      queue.write(uuid, type, draft)
    }
  }

  const flush = () => {
    clearTimeout(debounceTimer)
    if (loaded) save(loaded.uuid, loaded.type)
  }

  const clearDraft = (uuid = conversationUUID.value, type = messageType.value) => {
    if (!uuid || !queue?.active()) return
    conversationStore.removeDraft(uuid, type)
    queue.write(uuid, type, null)
    if (uuid === loaded?.uuid && type === loaded.type) {
      clearTimeout(debounceTimer)
      applyDraft(null)
    }
  }

  // Keep the original draft until delivery. Responses can outlive the composer,
  // a mode switch or even a sign-in. Only settle the exact draft that was sent.
  const beginDraftSend = (uuid, type) => {
    const owner = queue
    if (!owner?.active() || loaded?.uuid !== uuid || loaded.type !== type) return
    const sent = buildDraft()
    const stored = conversationStore.getDraft(uuid, type)
    return (acceptedFiles = null) => {
      if (!owner.active()) return false
      const editing = !disposed && loaded?.uuid === uuid && loaded.type === type
      const latest = editing ? buildDraft() : conversationStore.getDraft(uuid, type)
      if ((editing || latest !== stored) && !sameDraft(sent, latest)) return false
      if (acceptedFiles) {
        // WhatsApp accepted the caption and only some of the files.
        const meta = { ...sent.meta, attachments: sent.meta.attachments.filter(file => !acceptedFiles.has(file.id)) }
        const remaining = { content: '', meta }
        conversationStore.setDraft(uuid, type, remaining)
        owner.write(uuid, type, remaining)
        if (editing) applyDraft(remaining)
      } else {
        clearDraft(uuid, type)
      }
      return editing
    }
  }

  watch(() => userStore.userID, account => {
    if (queue) {
      queue.pause()
      if (draftQueues.get(conversationStore) === queue) {
        draftQueues.delete(conversationStore)
        conversationStore.drafts.clear()
      }
      clearTimeout(debounceTimer)
      loaded = null
      isLoading.value = false
      applyDraft(null)
    }
    queue = account ? getDraftQueue(conversationStore, userStore) : null
    if (queue) {
      queue.cachedDrafts = null
      queue.notify = notify
      queue.retry()
    }
  }, { immediate: true, flush: 'sync' })

  const watchSources = [
    htmlContent,
    textContent,
    () => conversationStore.macros[MACRO_CONTEXT.REPLY]
  ]
  if (uploadedFiles) watchSources.push(uploadedFiles)

  watch(
    watchSources,
    () => {
      if (!loaded || loaded.uuid !== conversationUUID.value || loaded.type !== messageType.value) return
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(flush, 500)
    },
    { deep: true }
  )

  // Serialize switches: a rapid A->B->A must not interleave save and load.
  let chain = Promise.resolve()
  watch(
    [conversationUUID, messageType, () => userStore.userID],
    ([uuid, type]) => {
      const owner = queue
      if (!owner) {
        isLoading.value = !!uuid
        return
      }
      chain = chain.then(async () => {
        if (disposed || !owner.active()) return
        flush()
        if (uuid) await load(uuid, type, owner)
        else {
          loaded = null
          applyDraft(null)
        }
      }).catch(() => {})
    },
    { immediate: true }
  )

  const resume = () => {
    flush()
    queue?.retry()
  }
  useEventListener(window, 'online', resume)
  useEventListener(document, 'visibilitychange', () => {
    if (document.hidden) flush()
    else resume()
  })
  onUnmounted(() => {
    disposed = true
    flush()
    if (queue?.notify === notify) queue.pause()
  })

  return {
    htmlContent,
    textContent,
    isLoading,
    beginDraftSend,
    clearDraft,
    loadedAttachments,
    loadedMacroActions,
    loadedMacroID
  }
}
