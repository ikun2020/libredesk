package conversation

import (
	"testing"
	"time"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/zerodha/logf"
)

func TestDismissContactReplyPreviewPreservesLaterRepliesAndReadState(t *testing.T) {
	db := testutil.NewDB(t, "dismiss_reply_preview")
	lo := logf.New(logf.Opts{})
	manager := &Manager{db: db, lo: &lo, i18n: testutil.NewI18n(t), inboxStore: messageEditTestInbox{}}
	if err := dbutil.ScanSQLFile("queries.sql", &manager.q, db, efs); err != nil {
		t.Fatal(err)
	}
	var agent, contact, inbox int
	if err := db.Get(&agent, `INSERT INTO users (type, first_name) VALUES ('agent', 'Agent') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	if err := db.Get(&contact, `INSERT INTO users (type, first_name) VALUES ('contact', 'Customer') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	if err := db.Get(&inbox, `INSERT INTO inboxes (name, channel) VALUES ('Support', 'livechat') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	seen := time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)
	createConversation := func() models.Conversation {
		t.Helper()
		var conversation models.Conversation
		if err := db.Get(&conversation, `INSERT INTO conversations (contact_id, inbox_id, status_id, contact_last_seen_at, meta)
			VALUES ($1, $2, (SELECT id FROM conversation_statuses LIMIT 1), $3, '{"user_agent":"OPNANA"}')
			RETURNING id, uuid, contact_id, inbox_id`, contact, inbox, seen); err != nil {
			t.Fatal(err)
		}
		return conversation
	}
	insertReply := func(conversation models.Conversation, createdAt time.Time, private bool) models.Message {
		t.Helper()
		var message models.Message
		if err := db.Get(&message, `INSERT INTO conversation_messages
			(conversation_id, type, status, sender_id, sender_type, content, text_content, content_type, private, created_at)
			VALUES ($1, 'outgoing', 'sent', $2, 'agent', 'Hello', 'Hello', 'text', $3, $4) RETURNING id, uuid`,
			conversation.ID, agent, private, createdAt); err != nil {
			t.Fatal(err)
		}
		return message
	}
	conversation := createConversation()
	other := createConversation()
	stamp := seen.Add(time.Second)
	first := insertReply(conversation, stamp, false)
	second := insertReply(conversation, stamp, false)
	private := insertReply(conversation, stamp, true)
	foreign := insertReply(other, stamp, false)
	continuity := insertReply(conversation, stamp.Add(time.Second), false)
	if _, err := db.Exec(`UPDATE conversation_messages SET meta = '{"continuity_email":true}' WHERE id = $1`, continuity.ID); err != nil {
		t.Fatal(err)
	}

	wrongContact := conversation
	wrongContact.ContactID = agent
	if err := manager.DismissContactReplyPreview(wrongContact, first.UUID); err == nil {
		t.Fatal("dismissal accepted a conversation owned by a different contact")
	}
	for _, message := range []models.Message{private, foreign, continuity} {
		if err := manager.DismissContactReplyPreview(conversation, message.UUID); err == nil {
			t.Fatalf("dismissal accepted a private or foreign reply: %s", message.UUID)
		}
	}
	check := func(dismissed int, notificationCount int, wanted ...string) {
		t.Helper()
		items, err := manager.GetContactChatConversations(contact, inbox)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, item := range items {
			if item.UUID != conversation.UUID {
				continue
			}
			found = true
			if item.UnreadMessageCount != 3 || !item.ContactLastSeenAt.Equal(seen) ||
				item.NotificationUnreadMessageCount == nil || *item.NotificationUnreadMessageCount != notificationCount ||
				item.ReplyPreviewDismissedMessageID != int64(dismissed) || item.ReplyPreviewDismissedThrough == nil ||
				!item.ReplyPreviewDismissedThrough.Equal(stamp) {
				t.Fatalf("unexpected contact conversation: %+v", item)
			}
		}
		if !found {
			t.Fatal("contact conversation missing from inbox")
		}
		previews, err := manager.GetContactUnreadPreviewMessages(contact, inbox, 3)
		if err != nil || len(previews) != len(wanted) {
			t.Fatalf("unexpected preview count: %v, %v", previews, err)
		}
		for i, want := range wanted {
			if previews[i].UUID != want {
				t.Fatalf("preview %d = %s, want %s", i, previews[i].UUID, want)
			}
		}
	}
	if err := manager.DismissContactReplyPreview(conversation, first.UUID); err != nil {
		t.Fatal(err)
	}
	check(first.ID, 1, foreign.UUID, second.UUID)
	if err := manager.DismissContactReplyPreview(conversation, second.UUID); err != nil {
		t.Fatal(err)
	}
	if err := manager.DismissContactReplyPreview(conversation, first.UUID); err != nil {
		t.Fatal(err)
	}
	check(second.ID, 0, foreign.UUID)

	if _, err := db.Exec("UPDATE users SET deleted_at = NOW() WHERE id = $1", contact); err != nil {
		t.Fatal(err)
	}
	if messages, err := manager.GetContactUnreadPreviewMessages(contact, inbox, 3); err != nil || len(messages) != 0 {
		t.Fatalf("deleted contact received previews: %v, %v", messages, err)
	}
}
