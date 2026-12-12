package conversation

import (
	"database/sql"
	"errors"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
)

// QueueAIReplyIfCurrent returns false without error when a takeover or a new
// conversation round invalidated the assistant's answer. The row lock spans
// both the check and the insert, never the model call or channel preparation.
func (m *Manager) QueueAIReplyIfCurrent(conv models.Conversation, senderID int, content string, to []string, meta map[string]any) (bool, error) {
	message, err := m.prepareReply(nil, conv.InboxID, senderID, conv.ContactID, conv.UUID, content, to, nil, nil, "", meta)
	if err != nil {
		return false, err
	}
	tx, err := m.db.Beginx()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	err = tx.Stmtx(m.q.LockAIConversationForReply).Get(&message.ConversationID, conv.UUID, senderID, conv.ContactID, conv.InboxID,
		conv.LastResolvedAt, conv.ResolvedAt, conv.ClosedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	inlineUUIDs, err := m.InsertMessageTx(tx, &message)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	m.AfterMessageInsert(&message, inlineUUIDs)
	return true, nil
}
