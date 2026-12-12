import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import { handleHTTPError } from '@shared-ui/utils/http.js'
import { useEmitter } from '@main/composables/useEmitter'
import { EMITTER_EVENTS } from '@main/constants/emitterEvents'
import api from '@main/api'

export const useInboxStore = defineStore('inbox', () => {
  const inboxes = ref([])
  const emitter = useEmitter()
  const options = computed(() => inboxes.value.map(inb => ({
    label: inb.name,
    value: String(inb.id)
  })))
  const emailOptions = computed(() => inboxes.value
    .filter(inb => inb.channel === 'email')
    .map(inb => ({ label: inb.name, value: String(inb.id) }))
  )
  const whatsappOptions = computed(() => inboxes.value
    .filter(inb => inb.channel === 'whatsapp')
    .map(inb => ({ label: inb.name, value: String(inb.id) }))
  )
  const livechatOptions = computed(() => inboxes.value
    .filter(inb => inb.channel === 'livechat')
    .map(inb => ({ label: inb.name, value: String(inb.id) }))
  )
  let loading
  let loaded = false
  const fetchInboxes = (force = false) => {
    if (!force && loading) return loading
    if (!force && (loaded || inboxes.value.length)) return Promise.resolve()
    // The list placeholder, sidebar and warmup can request this concurrently.
    const request = api.getInboxes().then(response => {
      // A forced refresh after an admin edit supersedes any earlier request.
      if (loading !== request) return
      inboxes.value = response?.data?.data || []
      loaded = true
    }).catch(error => {
      if (loading !== request) return
      emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
        variant: 'destructive',
        description: handleHTTPError(error).message
      })
    }).finally(() => { if (loading === request) loading = null })
    loading = request
    return request
  }
  return {
    inboxes,
    options,
    emailOptions,
    whatsappOptions,
    livechatOptions,
    fetchInboxes,
  }
})
