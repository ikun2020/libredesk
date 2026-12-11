<template>
  <div class="app-viewport">
    <div class="app-shell flex h-dvh w-full gap-1 bg-canvas p-1 text-foreground">
      <SidebarProvider v-if="!isMobile" style="--sidebar-width: 3rem" class="w-auto z-50">
        <ShadcnSidebar collapsible="none" class="overflow-hidden rounded-xl">
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupContent>
                <SidebarMenu>
                  <PrimaryNavItems variant="rail" />
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <Tooltip>
                  <TooltipTrigger as-child>
                    <NotificationBell />
                  </TooltipTrigger>
                  <TooltipContent side="right">
                    <p>{{ t('globals.terms.notification', 2) }}</p>
                  </TooltipContent>
                </Tooltip>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarNavUser />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </ShadcnSidebar>
      </SidebarProvider>

      <!-- Main sidebar that collapses -->
      <div class="flex-1 min-w-0">
        <Sidebar
          :userTeams="userStore.teams"
          :userViews="viewStore.views"
          :sharedViews="sharedViewStore.sharedViewList"
          @create-view="createView"
          @edit-view="editView"
          @delete-view="deleteView"
          @create-conversation="openCreateConversation()"
        >
          <div
            class="flex h-full min-h-0 flex-col overflow-hidden rounded-xl"
            :class="
              route.path.startsWith('/inboxes') && route.name !== 'search'
                ? 'bg-canvas'
                : 'border border-border bg-card'
            "
          >
            <ConnectionBanner />

            <!-- Show admin banner only in admin routes -->
            <AdminBanner v-if="route.path.startsWith('/admin')" />

            <!-- Common header for all pages -->
            <PageHeader />

            <!-- Main content -->
            <RouterView class="min-h-0 flex-1" />
          </div>
          <ViewForm v-if="view" v-model:openDialog="openCreateViewForm" v-model:view="view" />
        </Sidebar>
      </div>
    </div>
  </div>

  <!-- Command box -->
  <Command v-if="commandRequested" />

  <!-- Create conversation dialog -->
  <CreateConversation
    v-if="openCreateConversationDialog"
    ref="createConversationRef"
    v-model="openCreateConversationDialog"
    :initial-contact="createConversationContact"
    :start-minimized="createConversationMinimized"
  />

  <KeyboardShortcutsDialog v-model:open="showShortcuts" />
  <ViewportDiagnostics />
</template>

<script setup>
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useEventListener, useStorage } from '@vueuse/core'
import { RouterView } from 'vue-router'
import { useUserStore } from './stores/user'
import { useAppSettingsStore } from './stores/appSettings'
import { initWS } from './websocket.js'
import { EMITTER_EVENTS } from './constants/emitterEvents.js'
import { useEmitter } from './composables/useEmitter'
import { handleHTTPError } from '@shared-ui/utils/http.js'
import { useConversationStore } from './stores/conversation'
import { CONVERSATION_LIST_TYPE } from './constants/conversation'
import { useInboxStore } from './stores/inbox'
import { useUsersStore } from './stores/users'
import { useTeamStore } from './stores/team'
import { useSlaStore } from './stores/sla'
import { useSharedViewStore } from './stores/sharedView'
import { useTagStore } from './stores/tag'
import { useCustomAttributeStore } from './stores/customAttributes'
import { useIdleDetection } from './composables/useIdleDetection'
import { useSessionRenewal } from './composables/useSessionRenewal'
import { useNotificationStore } from './stores/notification'
import { useAiPromptStore } from '@main/stores/aiPrompt'
import { useViewStore } from './stores/view'
import { useKeyboardShortcutsDialog } from './composables/useKeyboardShortcutsDialog'
import KeyboardShortcutsDialog from './components/KeyboardShortcutsDialog.vue'
import ViewportDiagnostics from './components/ViewportDiagnostics.vue'
import { initAudioContext } from '@shared-ui/composables/useNotificationSound'
import PageHeader from './components/layout/PageHeader.vue'
import AdminBanner from '@/components/banner/AdminBanner.vue'
import ConnectionBanner from '@/components/banner/ConnectionBanner.vue'
import { toast as sooner } from 'vue-sonner'
import Sidebar from '@main/components/sidebar/Sidebar.vue'
import { useCommandPalette } from '@/features/command/useCommandPalette'
import { useGlobalShortcuts } from '@/features/command/useGlobalShortcuts'
import { hasNewConversationDraft } from '@/features/conversation/useNewConversationDraft.js'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarGroupContent,
  SidebarMenuItem,
  SidebarProvider
} from '@shared-ui/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared-ui/components/ui/tooltip'
import SidebarNavUser from '@main/components/sidebar/SidebarNavUser.vue'
import NotificationBell from '@main/components/sidebar/NotificationBell.vue'
import PrimaryNavItems from '@main/components/sidebar/PrimaryNavItems.vue'
import { useIsMobile } from '@shared-ui/composables'
import { useVisualViewportHeight } from '@main/composables/useVisualViewportHeight'
import api from '@main/api'
import { usePushNotifications } from '@/composables/usePushNotifications'

const CreateConversation = defineAsyncComponent(() => import('@/features/conversation/CreateConversation.vue'))
const ViewForm = defineAsyncComponent(() => import('@/features/view/ViewForm.vue'))
const Command = defineAsyncComponent(() => import('@/features/command/CommandBox.vue'))

useGlobalShortcuts()
const { open: paletteOpen } = useCommandPalette()
const commandRequested = ref(paletteOpen.value)
// Keep the palette mounted after its first use so its follow-up dialogs retain focus.
watch(paletteOpen, open => { if (open) commandRequested.value = true })

const route = useRoute()
const emitter = useEmitter()
const isMobile = useIsMobile()
useVisualViewportHeight()

// Remember last inbox path so navigating back from admin/contacts/reports restores it
const lastInboxPath = useStorage('lastInboxPath', '')
const userStore = useUserStore()
const settingsStore = useAppSettingsStore()
const conversationStore = useConversationStore()
watch(
  () => route.path,
  (path) => {
    if (path.startsWith('/inboxes') && path !== '/inboxes/search') {
      lastInboxPath.value = path
    }
  },
  { immediate: true }
)

// Opening a conversation inside an inbox does not change the inbox path used here.
watch(
  () => route.path.replace(/\/conversation\/.*$/, ''),
  (inboxPath) => {
    if (inboxPath.startsWith('/inboxes') && inboxPath !== '/inboxes/search') {
      conversationStore.fetchSidebarCounts()
    }
  }
)
const usersStore = useUsersStore()
const teamStore = useTeamStore()
const inboxStore = useInboxStore()
const slaStore = useSlaStore()
const sharedViewStore = useSharedViewStore()
const tagStore = useTagStore()
const customAttributeStore = useCustomAttributeStore()
const viewStore = useViewStore()
const { open: showShortcuts } = useKeyboardShortcutsDialog()
const view = ref(null)
const openCreateViewForm = ref(false)
const hasSavedDraft = hasNewConversationDraft(window.localStorage)
const openCreateConversationDialog = ref(hasSavedDraft)
const createConversationContact = ref(null)
const createConversationMinimized = ref(hasSavedDraft)
const createConversationRef = ref(null)
const { t } = useI18n()
const notificationStore = useNotificationStore()
const aiPromptStore = useAiPromptStore()
const pushNotifications = usePushNotifications()

// Update browser tab title with unread notification count.
// Watch both unreadCount and route so the prefix is preserved after navigation.
watch([() => notificationStore.unreadCount, () => route.fullPath], ([count]) => {
  const base = document.title.replace(/^\(\d+\)\s*/, '')
  document.title = count > 0 ? `(${count}) ${base}` : base
})

const refreshNotificationsOnResume = () => {
  if (!document.hidden && navigator.onLine !== false) notificationStore.refreshAfterResume()
}
useEventListener(document, 'visibilitychange', refreshNotificationsOnResume)
useEventListener(window, 'focus', refreshNotificationsOnResume)

initWS()
useIdleDetection()
useSessionRenewal()

// Unlock audio on first user interaction (browser autoplay policy)
const unlockAudio = () => {
  initAudioContext()
  document.removeEventListener('click', unlockAudio)
  document.removeEventListener('touchstart', unlockAudio)
}
document.addEventListener('click', unlockAudio)
document.addEventListener('touchstart', unlockAudio)

onMounted(() => {
  emitter.on(EMITTER_EVENTS.SHOW_TOAST, showToast)
  emitter.on(EMITTER_EVENTS.REFRESH_LIST, refreshViews)
  emitter.on(EMITTER_EVENTS.OPEN_CREATE_CONVERSATION, openCreateConversation)
  emitter.on(EMITTER_EVENTS.OPEN_VIEW_FORM, createView)
  if (!Object.keys(settingsStore.settings).length) void settingsStore.fetchSettings('general')
})

const openCreateConversation = ({ contact = null } = {}) => {
  createConversationContact.value = contact
  createConversationMinimized.value = false
  createConversationRef.value?.restore()
  openCreateConversationDialog.value = true
}

let profileRequest
const loadProfile = () => {
  if (!userStore.userID && !profileRequest && !document.hidden && navigator.onLine !== false) {
    profileRequest = userStore.getCurrentUser().finally(() => { profileRequest = null })
  }
}
loadProfile()
useEventListener(window, 'online', loadProfile)
useEventListener(window, 'focus', loadProfile)
useEventListener(document, 'visibilitychange', loadProfile)

const refreshPushSubscription = async () => {
  const { data } = await api.getNotificationPreferences()
  await pushNotifications.refresh(data.data.vapid_public_key, data.data.push_endpoints)
}

// Reserve the initial connection slots for the active inbox. A slow optional
// request should neither block the others nor fill every connection.
let initializedForUser
let unmounted = false
onUnmounted(() => {
  unmounted = true
  emitter.off(EMITTER_EVENTS.SHOW_TOAST, showToast)
  emitter.off(EMITTER_EVENTS.REFRESH_LIST, refreshViews)
  emitter.off(EMITTER_EVENTS.OPEN_CREATE_CONVERSATION, openCreateConversation)
  emitter.off(EMITTER_EVENTS.OPEN_VIEW_FORM, createView)
  document.removeEventListener('click', unlockAudio)
  document.removeEventListener('touchstart', unlockAudio)
})
watch(() => {
  const isInboxList = ['inbox', 'team-inbox', 'view-inbox'].includes(route.name)
  return (!isInboxList || conversationStore.conversations.initialized) && userStore.userID
}, (userID) => {
  if (!userID || userID === initializedForUser) return
  initializedForUser = userID
  const pending = [
    conversationStore.fetchStatuses, conversationStore.fetchAllDrafts, refreshPushSubscription,
    viewStore.fetchViews, sharedViewStore.loadSharedViews, usersStore.fetchUsers, teamStore.fetchTeams,
    inboxStore.fetchInboxes, conversationStore.fetchPriorities,
    slaStore.fetchSlas, tagStore.fetchTags, customAttributeStore.fetchCustomAttributes, aiPromptStore.fetchPrompts
  ]
  const warmStores = async () => {
    while (pending.length && !unmounted && userStore.userID === userID) {
      const load = pending.shift()
      try { await load() } catch { /* Other optional data can still load. */ }
    }
  }
  for (let i = 0; i < 3; i++) void warmStores()
}, { immediate: true, flush: 'post' })

const createView = () => {
  view.value = {}
  openCreateViewForm.value = true
}

const editView = (v) => {
  view.value = { ...v }
  openCreateViewForm.value = true
}

const deleteView = async (view) => {
  try {
    await api.deleteView(view.id)
    emitter.emit(EMITTER_EVENTS.REFRESH_LIST, { model: 'view' })
    emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
      description: t('globals.messages.deletedSuccessfully')
    })
  } catch (err) {
    emitter.emit(EMITTER_EVENTS.SHOW_TOAST, {
      variant: 'destructive',
      description: handleHTTPError(err).message
    })
  }
}

const networkErrorKeys = ['http.offline', 'http.timeout', 'http.noResponse']
const showToast = ({ description, variant }) => {
  if (!description) return
  if (variant === 'destructive') {
    // Several independent startup requests can report the same connectivity failure.
    const id = networkErrorKeys.find(key => t(key) === description)
    sooner.error(description, id ? { id } : undefined)
  } else if (variant === 'warning') {
    sooner.warning(description)
  } else if (variant === 'info') {
    sooner.info(description)
  } else {
    sooner.success(description)
  }
}

const refreshViews = async (data) => {
  openCreateViewForm.value = false
  // TODO: move model to constants.
  if (data?.model === 'view') {
    await viewStore.fetchViews()
    if (data.id) conversationStore.fetchViewCount(data.id)
    else conversationStore.fetchSidebarCounts({ force: true })
    const openID = route.params.viewID
    // If the open view was edited its filters may have changed, refetch.
    if (openID && viewStore.views.some((v) => String(v.id) === String(openID))) {
      // Reset list and fetch conversations.
      conversationStore.resetConversations()
      conversationStore.fetchConversationsList(true, CONVERSATION_LIST_TYPE.VIEW, 0, [], openID)
    }
  }
}
</script>

<style scoped>
@media (pointer: coarse) {
  .app-viewport {
    /* Include keyboard panning in normal flow so body overflow cannot clip
       the shifted shell. Relative positioning alone leaves its parent short. */
    padding-top: var(--visual-viewport-page-top, 0px);
  }

  .app-shell {
    height: var(--visual-viewport-height, 100dvh);
  }
}

:deep(.group\/sidebar-wrapper) {
  min-height: auto !important;
  height: 100%;
}
</style>
