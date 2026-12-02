package conversation

import (
	"database/sql"
	"errors"
	"strconv"
	"testing"
	"time"

	amodels "github.com/abhinavxd/libredesk/internal/automation/models"
	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/testutil"
	umodels "github.com/abhinavxd/libredesk/internal/user/models"
	"github.com/zerodha/logf"
)

type handoffAssignmentUsers struct {
	userStore
	assistant umodels.User
}

func (s handoffAssignmentUsers) GetSystemUser() (umodels.User, error) {
	return umodels.User{ID: 100, FirstName: "System"}, nil
}

func (s handoffAssignmentUsers) GetAgentCachedOrLoad(id int) (umodels.User, error) {
	if id != s.assistant.ID {
		return umodels.User{}, sql.ErrNoRows
	}
	return s.assistant, nil
}

func TestAIHandoffAssignment(t *testing.T) {
	db := testutil.NewDB(t, "ai_handoff_assignment")
	logger := logf.New(logf.Opts{})
	m := Manager{db: db, lo: &logger, i18n: testutil.NewI18n(t)}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}

	insertID := func(query string, args ...any) int {
		t.Helper()
		var id int
		if err := db.Get(&id, query, args...); err != nil {
			t.Fatal(err)
		}
		return id
	}
	contactID := insertID("INSERT INTO users (type, first_name, last_name) VALUES ('contact', 'Customer', '') RETURNING id")
	humanID := insertID("INSERT INTO users (type, first_name, last_name) VALUES ('agent', 'Human', '') RETURNING id")
	assistantUserID := insertID("INSERT INTO users (type, first_name, last_name) VALUES ('ai_assistant', 'Assistant', '') RETURNING id")
	assistantID := insertID("INSERT INTO ai_assistants (user_id) VALUES ($1) RETURNING id", assistantUserID)
	teamID := insertID("INSERT INTO teams (name, conversation_assignment_type) VALUES ('Support', 'Manual') RETURNING id")
	inboxID := insertID("INSERT INTO inboxes (name, channel) VALUES ('Chat', 'livechat') RETURNING id")
	m.userStore = handoffAssignmentUsers{assistant: umodels.User{ID: assistantUserID, Type: umodels.UserTypeAIAssistant, Enabled: true}}

	newConversation := func(t *testing.T, assigneeID any) string {
		t.Helper()
		var uuid string
		err := db.Get(&uuid, `INSERT INTO conversations (contact_id, inbox_id, status_id, assigned_user_id, assigned_team_id, meta)
			VALUES ($1, $2, (SELECT id FROM conversation_statuses WHERE name = 'Open'), $3, $4, '{"source":"chat"}')
			RETURNING uuid`, contactID, inboxID, assigneeID, teamID)
		if err != nil {
			t.Fatal(err)
		}
		return uuid
	}
	assign := func(t *testing.T, uuid string, assigneeID int, blockAutomaticAI, resumeAI, manualHumanAssignment bool, wantRows int64) {
		t.Helper()
		result, err := m.q.UpdateConversationAssignedUser.Exec(uuid, assigneeID, blockAutomaticAI, resumeAI, manualHumanAssignment)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := result.RowsAffected()
		if err != nil || rows != wantRows {
			t.Fatalf("assign %d: affected %d rows, error %v, want %d rows", assigneeID, rows, err, wantRows)
		}
	}
	automaticallyAssignAI := func(t *testing.T, uuid string) {
		t.Helper()
		action := amodels.RuleAction{Type: amodels.ActionAssignUser, Value: []string{strconv.Itoa(assistantUserID)}}
		if err := m.ApplyAction(action, models.Conversation{UUID: uuid}, umodels.User{}); err != nil {
			t.Fatal(err)
		}
	}
	checkAssignment := func(t *testing.T, uuid string, wantAssignee int, wantHandoff string) {
		t.Helper()
		var assignee, team int
		var handoff, source string
		err := db.QueryRow(`SELECT COALESCE(assigned_user_id, 0), COALESCE(assigned_team_id, 0),
			COALESCE(meta->>'ai_handoff', ''), COALESCE(meta->>'source', '')
			FROM conversations WHERE uuid = $1`, uuid).Scan(&assignee, &team, &handoff, &source)
		if err != nil {
			t.Fatal(err)
		}
		if assignee != wantAssignee || team != teamID || handoff != wantHandoff || source != "chat" {
			t.Fatalf("assignment = (%d, %d, %q, %q), want (%d, %d, %q, %q)", assignee, team, handoff, source, wantAssignee, teamID, wantHandoff, "chat")
		}
	}
	handoff := func(t *testing.T, uuid string) {
		t.Helper()
		var assignedTeamID int
		err := m.q.HandoffConversationToHuman.QueryRow(uuid, assistantUserID, teamID).Scan(&assignedTeamID)
		if err != nil || assignedTeamID != teamID {
			t.Fatalf("handoff team = %d, error %v, want %d", assignedTeamID, err, teamID)
		}
	}
	changeStatus := func(t *testing.T, uuid, status string) {
		t.Helper()
		if _, err := m.q.UpdateConversationStatus.Exec(uuid, status, time.Now().Add(time.Hour), nil, nil, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	reopen := func(t *testing.T, uuid string) {
		t.Helper()
		var id int
		if err := m.q.ReOpenConversation.QueryRow(uuid).Scan(&id); err != nil {
			t.Fatal(err)
		}
	}

	t.Run("automatic AI stays out after a transfer to the same team", func(t *testing.T) {
		uuid := newConversation(t, nil)
		assign(t, uuid, assistantUserID, true, false, false, 1)

		handoff(t, uuid)

		automaticallyAssignAI(t, uuid)
		checkAssignment(t, uuid, 0, "true")
		assign(t, uuid, humanID, false, false, false, 1)
		assign(t, uuid, assistantUserID, true, false, false, 0)
		checkAssignment(t, uuid, humanID, "true")
		assign(t, uuid, assistantUserID, false, true, false, 1)
		checkAssignment(t, uuid, assistantUserID, "false")
	})

	t.Run("automatic AI stays out after a human takes over manually", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		assign(t, uuid, humanID, false, false, true, 1)
		automaticallyAssignAI(t, uuid)
		checkAssignment(t, uuid, humanID, "true")

		assign(t, uuid, assistantUserID, false, true, false, 1)
		checkAssignment(t, uuid, assistantUserID, "false")
	})

	t.Run("automatic assignment to a human does not start a manual takeover", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		assign(t, uuid, humanID, false, false, false, 1)
		checkAssignment(t, uuid, humanID, "")
		assign(t, uuid, assistantUserID, true, false, false, 1)
		checkAssignment(t, uuid, assistantUserID, "")
	})

	t.Run("manual assignment of an unassigned conversation does not start a takeover", func(t *testing.T) {
		uuid := newConversation(t, nil)
		assign(t, uuid, humanID, false, false, true, 1)
		checkAssignment(t, uuid, humanID, "")
	})

	for _, status := range []string{models.StatusResolved, models.StatusClosed} {
		t.Run(status+" ends the handoff protection", func(t *testing.T) {
			uuid := newConversation(t, assistantUserID)
			handoff(t, uuid)
			assign(t, uuid, humanID, false, false, false, 1)
			changeStatus(t, uuid, status)
			checkAssignment(t, uuid, humanID, "false")
			reopen(t, uuid)
			assign(t, uuid, assistantUserID, true, false, false, 1)
			checkAssignment(t, uuid, assistantUserID, "false")
		})

		t.Run(status+" resets manual takeover for the next round", func(t *testing.T) {
			uuid := newConversation(t, assistantUserID)
			assign(t, uuid, humanID, false, false, true, 1)
			checkAssignment(t, uuid, humanID, "true")
			changeStatus(t, uuid, status)
			reopen(t, uuid)
			assign(t, uuid, assistantUserID, true, false, false, 1)
			checkAssignment(t, uuid, assistantUserID, "false")
		})

		t.Run("manual assignment in "+status+" does not start a takeover", func(t *testing.T) {
			uuid := newConversation(t, assistantUserID)
			changeStatus(t, uuid, status)
			assign(t, uuid, humanID, false, false, true, 1)
			checkAssignment(t, uuid, humanID, "false")
		})

		t.Run("reopening an existing "+status+" conversation releases its old handoff", func(t *testing.T) {
			uuid := newConversation(t, assistantUserID)
			handoff(t, uuid)
			if _, err := db.Exec(`UPDATE conversations SET status_id =
				(SELECT id FROM conversation_statuses WHERE name = $2) WHERE uuid = $1`, uuid, status); err != nil {
				t.Fatal(err)
			}
			reopen(t, uuid)
			assign(t, uuid, assistantUserID, true, false, false, 1)
			checkAssignment(t, uuid, assistantUserID, "false")
		})
	}

	t.Run("snoozing and reopening keeps the human handoff", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		handoff(t, uuid)
		assign(t, uuid, humanID, false, false, false, 1)
		changeStatus(t, uuid, models.StatusSnoozed)
		reopen(t, uuid)
		assign(t, uuid, assistantUserID, true, false, false, 0)
		checkAssignment(t, uuid, humanID, "true")
	})

	t.Run("manual reopening releases a handoff saved before the status reset", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		handoff(t, uuid)
		if _, err := db.Exec(`UPDATE conversations SET status_id =
			(SELECT id FROM conversation_statuses WHERE name = 'Resolved') WHERE uuid = $1`, uuid); err != nil {
			t.Fatal(err)
		}
		changeStatus(t, uuid, models.StatusOpen)
		assign(t, uuid, assistantUserID, true, false, false, 1)
		checkAssignment(t, uuid, assistantUserID, "false")
	})

	t.Run("earlier handoff events are respected until a manual AI assignment", func(t *testing.T) {
		uuid := newConversation(t, humanID)
		_, err := db.Exec(`INSERT INTO ai_agent_events (assistant_id, conversation_id, type)
			SELECT $1, id, 'handoff' FROM conversations WHERE uuid = $2`, assistantID, uuid)
		if err != nil {
			t.Fatal(err)
		}
		assign(t, uuid, assistantUserID, true, false, false, 0)
		checkAssignment(t, uuid, humanID, "")
		assign(t, uuid, assistantUserID, false, true, false, 1)
		assign(t, uuid, humanID, false, false, false, 1)
		assign(t, uuid, assistantUserID, true, false, false, 1)
		checkAssignment(t, uuid, assistantUserID, "false")
	})

	t.Run("a historical event from a finished conversation does not block automatic AI", func(t *testing.T) {
		uuid := newConversation(t, humanID)
		if _, err := db.Exec(`INSERT INTO ai_agent_events (assistant_id, conversation_id, type, created_at)
			SELECT $1, id, 'handoff', NOW() - INTERVAL '2 hours' FROM conversations WHERE uuid = $2`, assistantID, uuid); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`UPDATE conversations SET last_resolved_at = NOW() - INTERVAL '1 hour' WHERE uuid = $1`, uuid); err != nil {
			t.Fatal(err)
		}
		assign(t, uuid, assistantUserID, true, false, false, 1)
		checkAssignment(t, uuid, assistantUserID, "")
	})

	t.Run("a late handoff cannot unassign a human who has taken over", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		assign(t, uuid, humanID, false, false, true, 1)

		var assignedTeamID int
		err := m.q.HandoffConversationToHuman.QueryRow(uuid, assistantUserID, teamID).Scan(&assignedTeamID)
		if !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("stale handoff returned %v, want %v", err, sql.ErrNoRows)
		}
		checkAssignment(t, uuid, humanID, "true")
	})

	t.Run("a late handoff cannot mark a resolved conversation", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		changeStatus(t, uuid, models.StatusResolved)

		var assignedTeamID int
		err := m.q.HandoffConversationToHuman.QueryRow(uuid, assistantUserID, teamID).Scan(&assignedTeamID)
		if !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("stale handoff returned %v, want %v", err, sql.ErrNoRows)
		}
		checkAssignment(t, uuid, assistantUserID, "false")
	})

	t.Run("resolution checks the latest visible customer message under the assignment lock", func(t *testing.T) {
		uuid := newConversation(t, assistantUserID)
		assistant := umodels.User{ID: assistantUserID, Type: umodels.UserTypeAIAssistant}
		const insert = `INSERT INTO conversation_messages (conversation_id, sender_id, sender_type, type, status, private, meta, created_at)
			SELECT id, $2, $3, $4, 'received', $5, $6, '2026-01-01T00:00:00Z' FROM conversations WHERE uuid = $1 RETURNING id`
		first := insertID(insert, uuid, contactID, "contact", "incoming", false, "{}")
		// Leave the newer message uncommitted, before any post-insert conversation hooks.
		pending, err := db.Beginx()
		if err != nil {
			t.Fatal(err)
		}
		defer pending.Rollback()
		var latest int
		if err := pending.Get(&latest, insert, uuid, contactID, "contact", "incoming", false, "{}"); err != nil {
			t.Fatal(err)
		}
		var inserterPID int
		if err := pending.Get(&inserterPID, "SELECT pg_backend_pid()"); err != nil {
			t.Fatal(err)
		}
		type resolveResult struct {
			changed bool
			err     error
		}
		done := make(chan resolveResult, 1)
		go func() {
			changed, err := m.ResolveAIConversationIfCurrent(uuid, assistant, first)
			done <- resolveResult{changed, err}
		}()
		// Commit only after the resolver has actually reached the conflicting row lock.
		deadline := time.Now().Add(5 * time.Second)
		for {
			var blocked bool
			if err := db.Get(&blocked, `SELECT EXISTS (
				SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))`, inserterPID); err != nil {
				t.Fatal(err)
			}
			if blocked {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("resolver did not wait for the pending customer message")
			}
			time.Sleep(10 * time.Millisecond)
		}
		if err := pending.Commit(); err != nil {
			t.Fatal(err)
		}
		select {
		case result := <-done:
			if result.changed || result.err != nil {
				t.Fatalf("resolve after customer commit = %+v", result)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("resolver did not finish after customer commit")
		}
		skipResolve := func(inboundID int) {
			t.Helper()
			if changed, err := m.ResolveAIConversationIfCurrent(uuid, assistant, inboundID); err != nil || changed {
				t.Fatalf("stale resolve changed = %v, err = %v", changed, err)
			}
		}
		assign(t, uuid, humanID, false, false, true, 1)
		skipResolve(latest)
		assign(t, uuid, assistantUserID, false, true, false, 1)
		changeStatus(t, uuid, models.StatusSnoozed)
		skipResolve(latest)
		changeStatus(t, uuid, models.StatusClosed)
		skipResolve(latest)
		changeStatus(t, uuid, models.StatusOpen)

		insertID(insert, uuid, assistantUserID, "agent", "outgoing", false, "{}")
		insertID(insert, uuid, contactID, "contact", "incoming", true, "{}")
		insertID(insert, uuid, contactID, "contact", "incoming", false, `{"is_csat":true}`)
		insertID(insert, uuid, contactID, "contact", "incoming", false, `{"continuity_email":true}`)
		insertID(insert, uuid, contactID, "contact", "incoming", false, `{"recalled_at":"2026-01-01T00:00:01Z"}`)
		res, err := m.q.UpdateConversationStatus.Exec(uuid, models.StatusResolved, time.Time{}, nil, nil, nil, latest)
		if err != nil {
			t.Fatal(err)
		}
		if rows, err := res.RowsAffected(); err != nil || rows != 1 {
			t.Fatalf("current resolve affected %d rows, err = %v", rows, err)
		}
	})
}
