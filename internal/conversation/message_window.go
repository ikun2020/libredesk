package conversation

import (
	"fmt"
	"time"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/envelope"
	"github.com/lib/pq"
)

// MessageWindow reads one extra row instead of counting the entire conversation.
// The anchor can have been recalled since the last page was delivered.
func (m *Manager) MessageWindow(uuid string, beforeID, size int, private *bool, types []string, includeRecalled bool) ([]models.Message, bool, error) {
	const before = `AND (m.created_at, m.id) < (
		SELECT a.created_at, a.id FROM conversation_messages a
		WHERE a.id = $7 AND a.conversation_id = (SELECT id FROM conversations WHERE uuid = $1)
		AND ($2::boolean IS NULL OR a.private = $2)
		AND ($3::text[] IS NULL OR a.type::text = ANY($3))
		AND NOT COALESCE((a.meta->>'continuity_email')::boolean, false)
	)`
	var kinds any
	if len(types) > 0 {
		kinds = pq.StringArray(types)
	}
	size = min(max(size, 1), maxMessagesPerPage)
	args := []any{uuid, private, kinds, false, includeRecalled, size + 1}
	condition := ""
	if beforeID > 0 {
		condition = before
		args = append(args, beforeID)
	}
	rows := make([]models.Message, 0, size+1)
	if err := m.db.Select(&rows, fmt.Sprintf(m.q.GetMessages, "0", condition, "LIMIT $6"), args...); err != nil {
		m.lo.Error("error fetching message window", "conversation_uuid", uuid, "error", err)
		return nil, false, envelope.NewError(envelope.GeneralError, m.i18n.T("globals.messages.somethingWentWrong"), nil)
	}
	return rows[:min(len(rows), size)], len(rows) > size, nil
}

// MessageChange intentionally excludes metadata, private notes, attachments and sender details.
type MessageChange struct {
	ID               int        `json:"id"`
	UUID             string     `json:"uuid"`
	ConversationUUID string     `json:"conversation_uuid"`
	UpdatedAt        time.Time  `json:"updated_at"`
	EditedAt         *time.Time `json:"edited_at,omitempty"`
	RecalledAt       *time.Time `json:"recalled_at,omitempty"`
	Content          string     `json:"content"`
	TextContent      string     `json:"text_content"`
	ContentType      string     `json:"content_type"`
}

// PublicMessageChanges replays only edits and recalls in the client's loaded range.
// Omit the patch list for an oversized range so clients can reconcile by paging.
// The caller must authorize access to this conversation before requesting changes.
func (m *Manager) PublicMessageChanges(uuid string, fromID int, widget bool) (*[]MessageChange, error) {
	if fromID <= 0 {
		return nil, nil
	}
	const query = `SELECT m.id, m.uuid, m.updated_at, m.content, m.text_content, m.content_type, m.meta, m.private,
		(m.meta->>'edited_at')::timestamptz AS edited_at, (m.meta->>'recalled_at')::timestamptz AS recalled_at
		FROM conversation_messages m
		JOIN conversations c ON c.id = m.conversation_id
		JOIN conversation_messages anchor ON anchor.conversation_id = c.id AND anchor.id = $2
		WHERE c.uuid = $1 AND (m.created_at, m.id) >= (anchor.created_at, anchor.id)
		AND (NOT $3 OR (anchor.private = false AND anchor.type IN ('incoming','outgoing')
			AND NOT COALESCE((anchor.meta->>'continuity_email')::boolean, false)))
		AND NOT COALESCE((m.meta->>'continuity_email')::boolean, false)
		AND ((NOT m.private AND m.type = 'outgoing'
		      AND (m.meta->>'edited_at' IS NOT NULL OR m.meta->>'recalled_at' IS NOT NULL))
		     OR (NOT $3 AND m.private AND m.meta->>'deleted_at' IS NOT NULL))
		LIMIT $4`
	var rows []models.Message
	if err := m.db.Select(&rows, query, uuid, fromID, widget, maxMessagesPerPage+1); err != nil {
		m.lo.Error("error fetching changed messages", "conversation_uuid", uuid, "error", err)
		return nil, envelope.NewError(envelope.GeneralError, m.i18n.T("globals.messages.somethingWentWrong"), nil)
	}
	if len(rows) > maxMessagesPerPage {
		return nil, nil
	}
	for i := range rows {
		// A deleted note also drops attachments. Re-read the staff timeline
		// rather than passing any private data through the public patch format.
		if rows[i].Private {
			return nil, nil
		}
	}
	m.RenderMessagesArticleReferences(rows)
	changes := make([]MessageChange, 0, len(rows))
	for i := range rows {
		msg := &rows[i]
		msg.ConversationUUID = uuid
		if msg.RecalledAt != nil {
			msg.Content, msg.TextContent = "", ""
		} else if widget {
			m.resolveWidgetInlineImages(msg)
		} else {
			m.resolveEditedLiveChatImages(msg)
		}
		changes = append(changes, MessageChange{
			ID: msg.ID, UUID: msg.UUID, ConversationUUID: uuid, UpdatedAt: msg.UpdatedAt,
			EditedAt: msg.EditedAt, RecalledAt: msg.RecalledAt, Content: msg.Content,
			TextContent: msg.TextContent, ContentType: msg.ContentType,
		})
	}
	return &changes, nil
}
