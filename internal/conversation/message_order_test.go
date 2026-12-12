package conversation

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
)

func TestGetOutgoingPendingMessagesSerializesConversations(t *testing.T) {
	db := testutil.NewDB(t, "conversation")
	var q queries
	if err := dbutil.ScanSQLFile("queries.sql", &q, db, efs); err != nil {
		t.Fatalf("preparing conversation queries: %v", err)
	}

	conversationA, conversationB, senderID := seedOutgoingOrderTest(t, db)
	firstA := insertPendingMessage(t, db, conversationA, senderID, "a1")
	secondA := insertPendingMessage(t, db, conversationA, senderID, "a2")
	firstB := insertPendingMessage(t, db, conversationB, senderID, "b1")
	insertPendingMessage(t, db, conversationB, senderID, "b2")

	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, []int{firstA, firstB})
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, []int{conversationA}, []int{firstB})

	if _, err := db.Exec(`UPDATE conversation_messages SET status = 'sent' WHERE id = $1`, firstA); err != nil {
		t.Fatalf("marking first message sent: %v", err)
	}
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, []int{secondA, firstB})
}

func TestDeliveryAttemptSurvivesWorkerAndStatusWriteFailures(t *testing.T) {
	db := testutil.NewDB(t, "dispatch_attempt")
	var q queries
	if err := dbutil.ScanSQLFile("queries.sql", &q, db, efs); err != nil {
		t.Fatal(err)
	}
	conv, _, sender := seedOutgoingOrderTest(t, db)
	id := insertPendingMessage(t, db, conv, sender, "one")
	next := insertPendingMessage(t, db, conv, sender, "two")
	var uuid string
	var version time.Time
	load := func() {
		t.Helper()
		if err := db.QueryRow("SELECT uuid, updated_at FROM conversation_messages WHERE id=$1", id).Scan(&uuid, &version); err != nil {
			t.Fatal(err)
		}
	}
	load()
	var first, second string
	if err := q.ClaimOutgoingMessage.Get(&first, id, version); err != nil || first == "" {
		t.Fatalf("first claim %q: %v", first, err)
	}
	if err := q.ClaimOutgoingMessage.Get(&second, id, version); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("second worker claimed a message: %v", err)
	}
	// No status commit: neither the same message nor its successor may be sent.
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, nil)
	db.MustExec("UPDATE conversation_messages SET updated_at=now()-interval '11 minutes' WHERE id=$1", id)
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, []int{id})
	load()
	if err := q.ClaimOutgoingMessage.Get(&second, id, version); err != nil || second != "" {
		t.Fatalf("abandoned attempt was not stopped: %v", err)
	}
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, []int{next})
	load()
	failedAt := version
	q.MarkMessagePendingForRetry.MustExec(uuid, failedAt)
	load()
	if err := q.ClaimOutgoingMessage.Get(&second, id, version); err != nil || second == "" || first == second {
		t.Fatalf("explicit retry did not start a new attempt: %v", err)
	}
	assertWrites := func(result sql.Result, expected int64) {
		t.Helper()
		if n, err := result.RowsAffected(); err != nil || n != expected {
			t.Fatalf("got %d writes, expected %d: %v", n, expected, err)
		}
	}
	assertWrites(q.UpdateMessageStatus.MustExec("sent", uuid, first), 0)
	assertWrites(q.UpdateMessageStatus.MustExec("sent", uuid, second), 1)
	assertWrites(q.MarkMessagePendingForRetry.MustExec(uuid, failedAt), 0)
	assertPendingMessageIDs(t, q.GetOutgoingPendingMessages, nil, []int{next})
}

func TestRetryCannotOvertakeAnActiveDispatch(t *testing.T) {
	db := testutil.NewDB(t, "dispatch_retry_order")
	m := Manager{db: db}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}
	conv, _, sender := seedOutgoingOrderTest(t, db)
	a := insertPendingMessage(t, db, conv, sender, "first")
	b := insertPendingMessage(t, db, conv, sender, "second")
	load := func(id int) models.Message {
		t.Helper()
		var msg models.Message
		if err := db.Get(&msg, "SELECT id, uuid, conversation_id, updated_at FROM conversation_messages WHERE id=$1", id); err != nil {
			t.Fatal(err)
		}
		return msg
	}
	db.MustExec("UPDATE conversation_messages SET status='failed' WHERE id=$1", a)
	db.MustExec("UPDATE conversation_messages SET meta='null'::jsonb WHERE id=$1", b)
	first, second := load(a), load(b)
	assertPendingMessageIDs(t, m.q.GetOutgoingPendingMessages, nil, []int{b})
	m.q.MarkMessagePendingForRetry.MustExec(first.UUID, first.UpdatedAt)
	if _, err := m.claimOutgoing(second); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("stale scan bypassed a retry: %v", err)
	}
	db.MustExec("UPDATE conversation_messages SET status='failed' WHERE id=$1", a)
	token, err := m.claimOutgoing(second)
	if err != nil || token == "" {
		t.Fatalf("cannot claim second message: %v", err)
	}
	first = load(a)
	m.q.MarkMessagePendingForRetry.MustExec(first.UUID, first.UpdatedAt)
	assertPendingMessageIDs(t, m.q.GetOutgoingPendingMessages, nil, nil)
	if _, err := m.claimOutgoing(load(a)); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("retry bypassed active dispatch: %v", err)
	}
	m.q.UpdateMessageStatus.MustExec("sent", second.UUID, token)
	assertPendingMessageIDs(t, m.q.GetOutgoingPendingMessages, nil, []int{a})
}

func TestOutgoingWakeCoalescesBursts(t *testing.T) {
	m := &Manager{outgoingWake: make(chan struct{}, 1)}
	for range 20 {
		m.wakeOutgoing()
	}
	if len(m.outgoingWake) != 1 {
		t.Fatal("expected a single pending wake")
	}
}

func seedOutgoingOrderTest(t *testing.T, db *sqlx.DB) (int, int, int) {
	t.Helper()
	var contactID, senderID, inboxID, statusID int
	if err := db.QueryRow(`INSERT INTO users (type, email, first_name) VALUES ('contact', 'outgoing-order-contact@example.test', 'Contact') RETURNING id`).Scan(&contactID); err != nil {
		t.Fatalf("inserting contact: %v", err)
	}
	if err := db.QueryRow(`INSERT INTO users (type, email, first_name) VALUES ('agent', 'outgoing-order-agent@example.test', 'Agent') RETURNING id`).Scan(&senderID); err != nil {
		t.Fatalf("inserting sender: %v", err)
	}
	if err := db.QueryRow(`INSERT INTO inboxes (channel, name) VALUES ('whatsapp', 'outgoing-order') RETURNING id`).Scan(&inboxID); err != nil {
		t.Fatalf("inserting inbox: %v", err)
	}
	if err := db.QueryRow(`SELECT id FROM conversation_statuses WHERE category = 'open' LIMIT 1`).Scan(&statusID); err != nil {
		t.Fatalf("selecting status: %v", err)
	}

	insertConversation := func(subject string) int {
		t.Helper()
		var id int
		if err := db.QueryRow(`INSERT INTO conversations (contact_id, inbox_id, status_id, subject) VALUES ($1, $2, $3, $4) RETURNING id`, contactID, inboxID, statusID, subject).Scan(&id); err != nil {
			t.Fatalf("inserting conversation: %v", err)
		}
		return id
	}
	return insertConversation("a"), insertConversation("b"), senderID
}

func insertPendingMessage(t *testing.T, db *sqlx.DB, conversationID, senderID int, content string) int {
	t.Helper()
	var id int
	if err := db.QueryRow(`
		INSERT INTO conversation_messages ("type", status, conversation_id, content, text_content, content_type, sender_id, sender_type, private, meta)
		VALUES ('outgoing', 'pending', $1, $2, $2, 'text', $3, 'agent', false, '{}')
		RETURNING id`, conversationID, content, senderID).Scan(&id); err != nil {
		t.Fatalf("inserting message: %v", err)
	}
	return id
}

func assertPendingMessageIDs(t *testing.T, stmt *sqlx.Stmt, processing, want []int) {
	t.Helper()
	if processing == nil {
		processing = []int{}
	}
	var messages []models.Message
	if err := stmt.Select(&messages, pq.Array(processing), 100); err != nil {
		t.Fatalf("selecting pending messages: %v", err)
	}
	if len(messages) != len(want) {
		t.Fatalf("got %d messages, want %d", len(messages), len(want))
	}
	for i, message := range messages {
		if message.ID != want[i] {
			t.Fatalf("message %d has id %d, want %d", i, message.ID, want[i])
		}
	}
}
