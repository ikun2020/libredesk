package aiagent

import (
	"os"
	"testing"
	"time"

	cmodels "github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/jmoiron/sqlx"
)

func TestAITurnBudgetAfterReopen(t *testing.T) {
	db := testutil.NewDB(t, "ai_turn_budget")
	var budget queries
	if err := dbutil.ScanSQLFile("queries.sql", &budget, db, efs); err != nil {
		t.Fatal(err)
	}
	// Use the same status updates and reopen as the conversation manager.
	var statuses struct {
		Update *sqlx.Stmt `query:"update-conversation-status"`
		Reopen *sqlx.Stmt `query:"re-open-conversation"`
	}
	if err := dbutil.ScanSQLFile("queries.sql", &statuses, db, os.DirFS("../conversation")); err != nil {
		t.Fatal(err)
	}

	insertID := func(query string) int {
		t.Helper()
		var id int
		if err := db.Get(&id, query); err != nil {
			t.Fatal(err)
		}
		return id
	}
	contactID := insertID("INSERT INTO users (type, first_name) VALUES ('contact', 'Customer') RETURNING id")
	assistantID := insertID("INSERT INTO users (type, first_name) VALUES ('ai_assistant', 'Assistant') RETURNING id")
	inboxID := insertID("INSERT INTO inboxes (name, channel) VALUES ('Chat', 'livechat') RETURNING id")

	for _, tt := range []struct {
		status string
		turns  int
		legacy bool
	}{
		{cmodels.StatusResolved, 0, false},
		{cmodels.StatusClosed, 0, false},
		{cmodels.StatusResolved, 0, true},
		{cmodels.StatusClosed, 0, true},
		{cmodels.StatusSnoozed, 2, false},
	} {
		name := tt.status
		if tt.legacy {
			name += " before last_resolved_at"
		}
		t.Run(name, func(t *testing.T) {
			var conversationID int
			var uuid string
			err := db.QueryRow(`INSERT INTO conversations (contact_id, inbox_id, assigned_user_id, status_id)
				VALUES ($1, $2, $3, (SELECT id FROM conversation_statuses WHERE name = 'Open'))
				RETURNING id, uuid`, contactID, inboxID, assistantID).Scan(&conversationID, &uuid)
			if err != nil {
				t.Fatal(err)
			}
			exec := func(query string, args ...any) {
				t.Helper()
				if _, err := db.Exec(query, args...); err != nil {
					t.Fatal(err)
				}
			}
			checkTurns := func(want int) {
				t.Helper()
				var got int
				if err := budget.CountAITurns.Get(&got, conversationID, assistantID); err != nil {
					t.Fatal(err)
				}
				if got != want {
					t.Fatalf("counted %d AI turns, want %d", got, want)
				}
			}
			exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status, meta, created_at, private) VALUES
				($1, $2, 'agent', 'activity', 'sent', '{"activity_type":"assigned_user_change"}', NOW() - INTERVAL '2 minutes', false),
				($1, $2, 'agent', 'outgoing', 'sent', '{}', NOW() - INTERVAL '1 minute', false),
				($1, $2, 'agent', 'outgoing', 'sent', '{}', NOW() - INTERVAL '1 minute', false),
				($1, $2, 'agent', 'outgoing', 'sent', '{"is_confirmation":true}', NOW() - INTERVAL '1 minute', false),
				($1, $2, 'agent', 'outgoing', 'sent', '{"is_csat":true}', NOW() - INTERVAL '1 minute', false),
				($1, $2, 'agent', 'outgoing', 'sent', '{}', NOW() - INTERVAL '1 minute', true)`, conversationID, assistantID)
			checkTurns(2)

			if _, err := statuses.Update.Exec(uuid, tt.status, time.Now().Add(time.Hour), nil, nil, nil, nil); err != nil {
				t.Fatal(err)
			}
			if tt.legacy {
				exec(`UPDATE conversations SET last_resolved_at = NULL,
					resolved_at = CASE WHEN $2 = 'Closed' THEN NULL ELSE resolved_at END
					WHERE id = $1`, conversationID, tt.status)
			}
			exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status)
				VALUES ($1, $2, 'contact', 'incoming', 'received')`, conversationID, contactID)
			if err := statuses.Reopen.Get(&conversationID, uuid); err != nil {
				t.Fatal(err)
			}
			checkTurns(tt.turns)

			exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status)
				VALUES ($1, $2, 'agent', 'outgoing', 'sent')`, conversationID, assistantID)
			checkTurns(tt.turns + 1)

			// A subsequent manual assignment still starts a fresh turn budget.
			exec(`INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status, meta)
				VALUES ($1, $2, 'agent', 'activity', 'sent', '{"activity_type":"self_assign"}')`, conversationID, assistantID)
			checkTurns(0)
		})
	}
}
