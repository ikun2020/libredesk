package conversation

import (
	"fmt"
	"testing"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/zerodha/logf"
)

func TestWidgetMessagePage(t *testing.T) {
	db := testutil.NewDB(t, "widget_message_page")
	lo := logf.New(logf.Opts{})
	m := &Manager{db: db, lo: &lo, i18n: testutil.NewI18n(t)}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}
	var contactID, inboxID int
	if err := db.Get(&contactID, `INSERT INTO users (type, email, first_name) VALUES ('contact', 'history@example.test', 'Customer') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	if err := db.Get(&inboxID, `INSERT INTO inboxes (name, channel) VALUES ('Support', 'livechat') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	createConversation := func() models.Conversation {
		t.Helper()
		var c models.Conversation
		if err := db.QueryRow(`INSERT INTO conversations (contact_id, inbox_id, status_id)
			VALUES ($1, $2, (SELECT id FROM conversation_statuses LIMIT 1)) RETURNING id, uuid`, contactID, inboxID).Scan(&c.ID, &c.UUID); err != nil {
			t.Fatal(err)
		}
		return c
	}
	conv := createConversation()
	other := createConversation()
	if _, err := db.Exec(`INSERT INTO conversation_messages (conversation_id, type, status, sender_id, sender_type, content, text_content, content_type, created_at)
		SELECT $1, 'incoming', 'received', $2, 'contact', 'reply ' || n, 'reply ' || n, 'text', '2026-11-01 10:00:00Z'::timestamptz
		FROM generate_series(1, 71) AS n`, conv.ID, contactID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status, content, text_content, content_type, private, meta, created_at) VALUES
		($1, $2, 'agent', 'outgoing', 'sent', 'backdated reply', 'backdated reply', 'text', false, '{}', '2026-10-01 10:00:00Z'),
		($1, $2, 'agent', 'outgoing', 'sent', 'private note', 'private note', 'text', true, '{}', '2026-11-02 10:00:00Z'),
		($1, $2, 'agent', 'activity', 'sent', 'activity', 'activity', 'text', false, '{}', '2026-11-02 10:00:00Z'),
		($1, $2, 'agent', 'outgoing', 'sent', 'recalled reply', 'recalled reply', 'text', false, '{"recalled_at":"2026-11-02T10:01:00Z"}', '2026-11-02 10:00:00Z'),
		($1, $2, 'agent', 'outgoing', 'sent', 'continuity email', 'continuity email', 'text', false, '{"continuity_email":true}', '2026-11-02 10:00:00Z'),
		($3, $2, 'contact', 'incoming', 'received', 'other conversation', 'other conversation', 'text', false, '{}', '2026-11-02 10:00:00Z')`, conv.ID, contactID, other.ID); err != nil {
		t.Fatal(err)
	}
	getPage := func(uuid string, beforeID int) WidgetMessagePage {
		t.Helper()
		page, err := m.GetWidgetMessagePage(uuid, beforeID)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	checkPage := func(page WidgetMessagePage, first, last int, hasMore bool, backdated bool) {
		t.Helper()
		n := first - last + 1
		if backdated {
			n++
		}
		if len(page.Messages) != n || page.HasMoreMessages != hasMore {
			t.Fatalf("got %d messages and has more %v, want %d and %v", len(page.Messages), page.HasMoreMessages, n, hasMore)
		}
		for i := range first - last + 1 {
			msg := page.Messages[i]
			if msg.TextContent != fmt.Sprintf("reply %d", first-i) || msg.Author.Email.Valid {
				t.Fatalf("unexpected message in page at index %d: %#v", i, msg)
			}
		}
		if backdated && page.Messages[n-1].TextContent != "backdated reply" {
			t.Fatalf("backdated message sorted by ID instead of creation time: %#v", page.Messages[n-1])
		}
		wantCursor := 0
		if hasMore {
			wantCursor = page.Messages[n-1].ID
		}
		if page.NextBeforeID != wantCursor {
			t.Fatalf("cursor = %d, want %d", page.NextBeforeID, wantCursor)
		}
	}

	first := getPage(conv.UUID, 0)
	checkPage(first, 71, 42, true, false)
	// The single-message query also reads the author whose last name is NULL.
	message, err := m.GetMessage(first.Messages[0].UUID)
	if err != nil {
		t.Fatal(err)
	}
	if message.Author.FirstName != "Customer" || message.Author.LastName != "" {
		t.Fatalf("unexpected author: %#v", message.Author)
	}
	if _, err := db.Exec(`UPDATE conversation_messages SET meta = '{"recalled_at":"2026-11-02T10:01:00Z"}' WHERE id = $1`, first.NextBeforeID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status, content, text_content, content_type, created_at)
		VALUES ($1, $2, 'contact', 'incoming', 'received', 'new reply', 'new reply', 'text', '2026-11-03 10:00:00Z')`, conv.ID, contactID); err != nil {
		t.Fatal(err)
	}
	second := getPage(conv.UUID, first.NextBeforeID)
	checkPage(second, 41, 12, true, false)
	checkPage(getPage(conv.UUID, second.NextBeforeID), 11, 1, false, true)

	foreignCursor := getPage(other.UUID, 0).Messages[0].ID
	page := getPage(conv.UUID, foreignCursor)
	if len(page.Messages) != 0 || page.HasMoreMessages || page.NextBeforeID != 0 {
		t.Fatalf("a cursor from another conversation returned history: %#v", page)
	}
}
