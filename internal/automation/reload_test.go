package automation

import (
	"context"
	"testing"
	"time"

	"github.com/abhinavxd/libredesk/internal/automation/models"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/stretchr/testify/mock"
	"github.com/zerodha/logf"
)

func TestRuleReloadKeepsLastGoodSnapshot(t *testing.T) {
	db := testutil.NewDB(t, "automation_reload")
	lo := logf.New(logf.Opts{})
	lang := testutil.NewI18n(t)
	const insert = `INSERT INTO automation_rules (name, type, rules) VALUES ('test', 'new_conversation', $1) RETURNING id`
	var ruleID int
	if err := db.Get(&ruleID, insert, `[{"group_operator":"AND"}]`); err != nil {
		t.Fatal(err)
	}
	e, err := New(Opts{DB: db, Lo: &lo, I18n: lang})
	if err != nil {
		t.Fatal(err)
	}
	defer e.retryTimer.Stop()
	defer e.Close()
	checkSnapshot := func() {
		t.Helper()
		rules := e.filterRulesByType(models.RuleTypeNewConversation, "")
		if len(rules) != 1 || rules[0].ID != ruleID || rules[0].GroupOperator != models.OperatorAnd {
			t.Fatalf("previous snapshot lost: %+v", rules)
		}
	}
	checkSnapshot()
	db.MustExec(`UPDATE automation_rules SET rules = '[{"group_operator":"OR"}]'`)
	db.MustExec(insert, `{}`)
	for _, delay := range []int{1, 2, 4, 8, 16, 32, 60, 60} {
		if err := e.ReloadRules(); err == nil || err.Error() != lang.T("automation.reloadPending") {
			t.Fatalf("expected a reload warning, got %v", err)
		}
		if e.retryDelay != time.Duration(delay)*time.Second {
			t.Fatalf("retry delay = %v, want %ds", e.retryDelay, delay)
		}
		checkSnapshot()
	}
	// A failed database query must leave the previous snapshot intact too.
	stmt := e.q.GetEnabledRules
	broken, err := db.Preparex("SELECT 1/0")
	if err != nil {
		t.Fatal(err)
	}
	defer broken.Close()
	e.q.GetEnabledRules = broken
	if err := e.ReloadRules(); err == nil {
		t.Fatal("failed read was reported as a successful refresh")
	}
	checkSnapshot()
	e.q.GetEnabledRules = stmt
	db.MustExec("UPDATE automation_rules SET enabled = FALSE")
	if err := e.ReloadRules(); err != nil || e.retryDelay != 0 || len(e.rules) != 0 {
		t.Fatalf("failed to install an intentionally empty snapshot, err = %v", err)
	}
}

func TestRuleStartupFailureRetriesBeforeProcessingEvents(t *testing.T) {
	db := testutil.NewDB(t, "automation_startup")
	db.MustExec(`INSERT INTO automation_rules (name, type, rules) VALUES ('test', 'new_conversation', 'null')`)
	lo := logf.New(logf.Opts{})
	e, err := New(Opts{DB: db, Lo: &lo, I18n: testutil.NewI18n(t)})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-e.rulesReady:
		t.Fatal("workers were released before the first successful load")
	default:
	}
	store := &mockConversationStore{}
	e.SetConversationStore(store)
	applied := make(chan struct{})
	store.On("ApplyAction", mock.Anything, mock.Anything, mock.Anything).
		Run(func(mock.Arguments) { close(applied) }).Return(nil).Once()
	e.EvaluateNewConversationRules(createTestConversation())
	db.MustExec(`UPDATE automation_rules SET rules = '[{"group_operator":"AND","actions":[{"type":"send_reply","value":["ok"]}]}]'`)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.Run(ctx, 1)
	}()
	defer func() {
		cancel()
		<-done
		e.Close()
	}()
	select {
	case <-applied:
	case <-time.After(5 * time.Second):
		t.Fatal("queued event was lost after the first failed read")
	}
}
