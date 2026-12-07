package conversation

import (
	"slices"
	"strings"
	"testing"

	"github.com/abhinavxd/libredesk/internal/attachment"
	"github.com/abhinavxd/libredesk/internal/conversation/models"
	"github.com/abhinavxd/libredesk/internal/dbutil"
	"github.com/abhinavxd/libredesk/internal/media"
	mmodels "github.com/abhinavxd/libredesk/internal/media/models"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/zerodha/logf"
)

type widgetInlineImageTestStore struct {
	mediaStore
	lookedUp []string
}

func (s *widgetInlineImageTestStore) GetWidgetMediaByContentIDs(ids []string, _ string) ([]mmodels.Media, error) {
	s.lookedUp = ids
	return []mmodels.Media{{ContentID: "linked", ContentType: "image/png", UUID: "other-image"}}, nil
}

func (s *widgetInlineImageTestStore) GetURL(uuid, _, _ string) string {
	return "https://support.example.test/uploads/" + uuid + "?sig=example&exp=123"
}

func TestResolveWidgetInlineImages(t *testing.T) {
	store := &widgetInlineImageTestStore{}
	m := &Manager{mediaStore: store}
	const ownURL = "https://support.example.test/uploads/own?sig=example&exp=123"
	message := models.Message{
		ContentType: models.ContentTypeHTML,
		Content:     `<p>cid:own</p><img data-src="cid:ignored" src="cid:own" alt="A &amp; B"><img src="cid:linked" /><img src="cid:linked-extra">`,
		Attachments: attachment.Attachments{{ContentID: "own", ContentType: "image/png", URL: ownURL}},
	}
	m.resolveWidgetInlineImages(&message)
	slices.Sort(store.lookedUp)
	if !slices.Equal(store.lookedUp, []string{"linked", "linked-extra"}) {
		t.Fatalf("looked up %v, want only unresolved image references", store.lookedUp)
	}
	const want = `<p>cid:own</p><img data-src="cid:ignored" src="https://support.example.test/uploads/own?sig=example&amp;exp=123" alt="A &amp; B"><img src="https://support.example.test/uploads/other-image?sig=example&amp;exp=123"/><img src="cid:linked-extra">`
	if message.Content != want || message.Attachments[0].URL != ownURL {
		t.Fatalf("unexpected visitor content: %s", message.Content)
	}

	store.lookedUp = nil
	for _, msg := range []models.Message{
		{ContentType: models.ContentTypeText, Content: `<img src="cid:own">`},
		{ContentType: models.ContentTypeHTML, Content: `<img src="cid:own">`, Private: true},
		{ContentType: models.ContentTypeHTML, Content: `<img src="cid:own">`, Meta: []byte(`{"continuity_email":true}`)},
		{ContentType: models.ContentTypeHTML, Content: `<p>cid:own</p><a href="cid:own">Link</a>`},
	} {
		original := msg.Content
		m.resolveWidgetInlineImages(&msg)
		if msg.Content != original || len(store.lookedUp) != 0 {
			t.Fatalf("non-widget image content changed or looked up: %q", msg.Content)
		}
	}
}

func TestWidgetHistoryResolvesOnlyVisibleInlineImages(t *testing.T) {
	db := testutil.NewDB(t, "widget_inline_images")
	lo := logf.New(logf.Opts{})
	lang := testutil.NewI18n(t)
	mediaStore, err := media.New(media.Opts{DB: db, Lo: &lo, I18n: lang})
	if err != nil {
		t.Fatal(err)
	}
	store := widgetInlineImageDatabaseStore{Manager: mediaStore}
	m := &Manager{db: db, lo: &lo, i18n: lang, mediaStore: store}
	if err := dbutil.ScanSQLFile("queries.sql", &m.q, db, efs); err != nil {
		t.Fatal(err)
	}
	var contactID, inboxID int
	if err := db.Get(&contactID, `INSERT INTO users (type, first_name) VALUES ('contact', 'Customer') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	if err := db.Get(&inboxID, `INSERT INTO inboxes (name, channel) VALUES ('Support', 'livechat') RETURNING id`); err != nil {
		t.Fatal(err)
	}
	createConversation := func() models.Conversation {
		t.Helper()
		var conversation models.Conversation
		if err := db.Get(&conversation, `INSERT INTO conversations (contact_id, inbox_id, status_id)
			VALUES ($1, $2, (SELECT id FROM conversation_statuses LIMIT 1)) RETURNING id, uuid`, contactID, inboxID); err != nil {
			t.Fatal(err)
		}
		return conversation
	}
	conv, other := createConversation(), createConversation()
	for _, source := range []struct {
		cid, kind, meta string
		conversationID  int
		private         bool
	}{
		{"visible", "outgoing", `{}`, conv.ID, false},
		{"note", "outgoing", `{}`, conv.ID, true},
		{"foreign", "outgoing", `{}`, other.ID, false},
		{"continuity", "outgoing", `{"continuity_email":true}`, conv.ID, false},
		{"recalled", "outgoing", `{"recalled_at":"2026-01-01T00:00:00Z"}`, conv.ID, false},
		{"activity", "activity", `{}`, conv.ID, false},
		{"csat", "outgoing", `{"is_csat":true}`, conv.ID, false},
	} {
		if _, err := db.Exec(`WITH source_message AS (
			INSERT INTO conversation_messages (conversation_id, type, status, sender_id, sender_type, content, text_content, content_type, private, meta)
			VALUES ($1, $2, 'sent', $3, 'contact', 'Source', 'Source', 'text', $4, $5) RETURNING id
		) INSERT INTO media (store, filename, content_type, content_id, model_type, model_id, size)
		SELECT 'fs', $6 || '.png', 'image/png', $6, 'messages', id, 123 FROM source_message`, source.conversationID, source.kind, contactID, source.private, source.meta, source.cid); err != nil {
			t.Fatal(err)
		}
	}
	const body = `<img src="cid:visible"><img src="cid:note"><img src="cid:foreign"><img src="cid:continuity"><img src="cid:recalled"><img src="cid:activity"><img src="cid:csat"><img src="cid:own">`
	var publicUUID string
	if err := db.Get(&publicUUID, `WITH message AS (
		INSERT INTO conversation_messages (conversation_id, type, status, sender_id, sender_type, content, text_content, content_type)
		VALUES ($1, 'outgoing', 'sent', $2, 'contact', $3, '', 'html') RETURNING id, uuid
	), attached AS (
		INSERT INTO media (store, filename, content_type, content_id, model_type, model_id, size)
		SELECT 'fs', 'own.png', 'image/png', 'own', 'messages', id, 123 FROM message
	) SELECT uuid FROM message`, conv.ID, contactID, body); err != nil {
		t.Fatal(err)
	}
	page, err := m.GetWidgetMessagePage(conv.UUID, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, msg := range page.Messages {
		if msg.UUID != publicUUID {
			continue
		}
		if len(msg.Attachments) != 1 || strings.Count(msg.Content, "https://support.example.test/uploads/") != 2 ||
			strings.Contains(msg.Content, "cid:visible") || strings.Contains(msg.Content, "cid:own") {
			t.Fatalf("incorrect public image rendering: %#v", msg)
		}
		for _, hidden := range []string{"note", "foreign", "continuity", "recalled", "activity", "csat"} {
			if !strings.Contains(msg.Content, `src="cid:`+hidden+`"`) {
				t.Fatalf("visitor received a protected or foreign image (%s): %q", hidden, msg.Content)
			}
		}
		return
	}
	t.Fatal("expected public image-only reply in visitor history")
}

type widgetInlineImageDatabaseStore struct{ *media.Manager }

func (widgetInlineImageDatabaseStore) GetURL(uuid, _, _ string) string {
	return "https://support.example.test/uploads/" + uuid + "?sig=example"
}
func (widgetInlineImageDatabaseStore) GetPreviewURL(originalURL, _ string, _ int) string {
	return originalURL + "&preview=2"
}
func (widgetInlineImageDatabaseStore) GetThumbnailURL(uuid string) string {
	return "https://support.example.test/uploads/thumb_" + uuid + "?sig=example"
}
