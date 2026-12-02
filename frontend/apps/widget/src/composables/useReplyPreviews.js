import { watch, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useWidgetStore } from '@widget/store/widget.js'
import { useChatStore } from '@widget/store/chat.js'
import { useUserStore } from '@widget/store/user.js'
import { compareMessageEditTimes } from '@shared-ui/utils/message-edits.js'
import { getTextFromHTML } from '@shared-ui/utils/string.js'

const parentOrigin = () => new URLSearchParams(window.location.search).get('parent_origin')

function isAfterDismissal(conversation, message) {
  const through = conversation.reply_preview_dismissed_through
  if (!through) return true
  const order = compareMessageEditTimes(message.created_at, through)
  return order > 0 || (order === 0 && message.id > conversation.reply_preview_dismissed_message_id)
}

export function useReplyPreviews() {
  const widget = useWidgetStore()
  const chat = useChatStore()
  const user = useUserStore()
  const { t, locale } = useI18n()
  watch(
    () => [chat.getConversations, user.userID, widget.isDark, widget.isOpen, locale.value],
    async () => {
      await nextTick()
      const element = document.querySelector('.libredesk-widget-app')
      if (!element) return
      const style = getComputedStyle(element)
      const previews = chat.getConversations
        .filter((conversation) => conversation.unread_message_count > 0)
        .flatMap((conversation) =>
          (conversation.unread_messages?.length
            ? conversation.unread_messages
            : conversation.notification_unread_message_count === undefined ? [conversation.last_message] : []
          ).map((message) => ({ conversation, message }))
        )
        .filter(({ conversation, message }) =>
          ['agent', 'ai_assistant'].includes(message?.author?.type) && isAfterDismissal(conversation, message)
        )
        .sort((a, b) => compareMessageEditTimes(b.message.created_at, a.message.created_at) || (b.message.id || 0) - (a.message.id || 0))
        .slice(0, 3)
        .map(({ conversation, message }) => {
          const author = message.author || {}
          return {
            conversation: conversation.uuid,
            key: message.uuid || `${conversation.uuid}:${message.created_at}`,
            createdAt: message.created_at,
            messageId: message.id,
            name:
              [author.first_name, author.last_name].filter(Boolean).join(' ') ||
              widget.config.brand_name,
            avatar: author.avatar_url || '',
            text:
              getTextFromHTML(message.text_content || message.content || '').slice(0, 240) ||
              t('globals.terms.attachment'),
            image:
              message.attachments?.find((attachment) =>
                attachment.content_type?.startsWith('image/')
              )?.thumbnail_url || ''
          }
        })
      const target = parentOrigin()
      if (!target || target === 'null') return
      window.parent.postMessage(
        {
          type: 'REPLY_PREVIEWS',
          identity: String(user.userID || 'visitor'),
          previews,
          notificationCount: previews.length,
          labels: {
            openChat: t('globals.messages.openChat'),
            closeChat: t('globals.messages.closeChat'),
            dismiss: t('globals.terms.dismiss'),
            dismissAll: t('widget.dismissPreviews'),
            open: t('globals.messages.openConversation')
          },
          theme: {
            background: style.backgroundColor,
            foreground: style.color,
            muted: `hsl(${style.getPropertyValue('--muted-foreground')})`,
            border: `hsl(${style.getPropertyValue('--border')})`
          }
        },
        target
      )
    },
    { deep: true, immediate: true }
  )
}
