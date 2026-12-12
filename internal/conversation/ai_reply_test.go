package conversation

import (
	"errors"
	"testing"
	"time"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/inbox"
	mmodels "github.com/abhinavxd/libredesk/internal/media/models"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/abhinavxd/libredesk/internal/user"
	"github.com/abhinavxd/libredesk/internal/ws"
	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"
	"github.com/zerodha/logf"
)

// A concurrent reassignment needs a NO KEY UPDATE lock. Check while the
// insert transaction is still open, before message side effects can run.
type aiReplyMedia struct {
	mediaStore
	db *sqlx.DB
	t  *testing.T
	id int
}

func (s aiReplyMedia) LinkMessageMediaTx(*sqlx.Tx, int, []mmodels.Media, []string, int) error {
	var id int
	err := s.db.Get(&id, "SELECT id FROM conversations WHERE id = $1 FOR NO KEY UPDATE NOWAIT", s.id)
	var pgErr *pq.Error
	if !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
		s.t.Fatalf("conversation was not locked against concurrent reassignment, error = %v", err)
	}
	return nil
}

func TestQueueAIReplyIfCurrent(t *testing.T) {
	db := testutil.NewDB(t, "ai_reply_guard")
	lo := logf.New(logf.Opts{})
	lang := testutil.NewI18n(t)
	inboxes, err := inbox.New(&lo, db, lang, "0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	users, err := user.New(lang, user.Opts{DB: db, Lo: &lo})
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{db: db, lo: &lo, i18n: lang, inboxStore: inboxes, userStore: users,
		webhookStore: whatsAppReplyWebhook{}, wsHub: ws.NewHub(&lo, nil)}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}
	var conv models.Conversation
	var assistant, human int
	for kind, dest := range map[string]*int{"ai_assistant": &assistant, "agent": &human, "contact": &conv.ContactID} {
		if err := db.Get(dest, "INSERT INTO users (type, first_name, last_name) VALUES ($1, 'Test', '') RETURNING id", kind); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Get(&conv.InboxID, `INSERT INTO inboxes (name, channel, "from") VALUES ('Chat', 'livechat', '') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`INSERT INTO conversations (contact_id, inbox_id, status_id, assigned_user_id)
		VALUES ($1, $2, (SELECT id FROM conversation_statuses WHERE name = 'Open'), $3)
		RETURNING id, uuid`, conv.ContactID, conv.InboxID, assistant).Scan(&conv.ID, &conv.UUID); err != nil {
		t.Fatal(err)
	}
	m.mediaStore = aiReplyMedia{db: db, t: t, id: conv.ID}
	check := func(label string, want bool) {
		t.Helper()
		queued, err := m.QueueAIReplyIfCurrent(conv, assistant, label, nil, map[string]any{"ai_assistant_id": 1})
		if err != nil || queued != want {
			t.Fatalf("%s: queued = %v, error = %v, want %v", label, queued, err, want)
		}
	}
	check("current answer", true)
	db.MustExec("UPDATE conversations SET assigned_user_id = $1 WHERE id = $2", human, conv.ID)
	check("confirmation after takeover", false)
	db.MustExec(`UPDATE conversations SET assigned_user_id = $1, status_id = (SELECT id FROM conversation_statuses WHERE name = 'Snoozed') WHERE id = $2`, assistant, conv.ID)
	check("snoozed", false)
	db.MustExec(`UPDATE conversations SET status_id = (SELECT id FROM conversation_statuses WHERE name = 'Open'), last_resolved_at = NOW() WHERE id = $1`, conv.ID)
	check("reopened with same assistant", false)
	if err := db.Get(&conv.LastResolvedAt, "SELECT last_resolved_at FROM conversations WHERE id = $1", conv.ID); err != nil {
		t.Fatal(err)
	}
	check("new round", true)
	var count int
	if err := db.Get(&count, "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = $1 AND type = 'outgoing'", conv.ID); err != nil || count != 2 {
		t.Fatalf("outgoing messages = %d, error = %v", count, err)
	}
}

func TestTimeTriggerBatchFields(t *testing.T) {
	db := testutil.NewDB(t, "time_trigger_fields")
	lo := logf.New(logf.Opts{})
	m := &Manager{db: db, lo: &lo, i18n: testutil.NewI18n(t)}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}
	db.MustExec(`WITH ct AS (
			INSERT INTO users (type, first_name, last_name, email, custom_attributes)
			VALUES ('contact', 'Test', '', 'test@example.com', '{"plan":"pro"}') RETURNING id
		), ib AS (
			INSERT INTO inboxes (name, channel) VALUES ('Chat', 'livechat') RETURNING id
		)
		INSERT INTO conversations (contact_id, inbox_id, status_id, subject, last_message, first_reply_at,
			last_reply_at, resolved_at, last_resolved_at)
		SELECT ct.id, ib.id, (SELECT id FROM conversation_statuses WHERE name = 'Open'),
			'Subject', 'Last', NOW(), NOW(), NOW(), NOW() FROM ct, ib`)
	batch, err := m.GetConversationsCreatedAfter(time.Now().Add(-time.Hour), 0, 100)
	if err != nil || len(batch) != 1 {
		t.Fatalf("batch length = %d, error = %v", len(batch), err)
	}
	c := batch[0]
	if c.ID == 0 || c.UUID == "" || c.CreatedAt.IsZero() || c.InboxID == 0 || !c.StatusID.Valid ||
		c.Subject.String != "Subject" || c.LastMessage.String != "Last" || !c.FirstReplyAt.Valid ||
		!c.LastReplyAt.Valid || !c.ResolvedAt.Valid || !c.LastResolvedAt.Valid ||
		c.Contact.Email.String != "test@example.com" || len(c.Contact.CustomAttributes) == 0 {
		t.Fatalf("missing rule fields in time trigger batch: %+v", c)
	}
}
