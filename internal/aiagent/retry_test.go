package aiagent

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/abhinavxd/libredesk/internal/envelope"
)

func TestRetryRead(t *testing.T) {
	transient := errors.New("connection lost")
	for _, tc := range []struct {
		name      string
		err       error
		recoverAt int
		attempts  int
	}{
		{"successful first read", nil, 1, 1},
		{"one transient failure", transient, 2, 2},
		{"persistent failure", transient, 0, 3},
		{"assistant no longer assigned", sql.ErrNoRows, 0, 1},
		{"conversation removed", envelope.NewError(envelope.NotFoundError, "gone", nil), 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			got, err := retryRead(t.Context(), func() (int, error) {
				calls++
				if tc.recoverAt == calls {
					return 42, nil
				}
				return 0, tc.err
			})
			if calls != tc.attempts || (tc.recoverAt > 0 && (got != 42 || err != nil)) ||
				(tc.recoverAt == 0 && !errors.Is(err, tc.err)) {
				t.Fatalf("got %d after %d reads, error = %v", got, calls, err)
			}
		})
	}
	t.Run("shutdown interrupts backoff", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		calls := 0
		_, err := retryRead(ctx, func() (int, error) {
			calls++
			cancel()
			return 0, transient
		})
		if err != context.Canceled || calls != 1 {
			t.Fatalf("calls = %d, error = %v", calls, err)
		}
	})
}
