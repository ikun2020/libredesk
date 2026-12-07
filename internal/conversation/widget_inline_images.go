package conversation

import (
	"strings"

	"github.com/abhinavxd/libredesk/internal/conversation/models"
	nethtml "golang.org/x/net/html"
)

type widgetInlineImage struct {
	start, end int
	token      nethtml.Token
	src        int
	contentID  string
}

// resolveWidgetInlineImages replaces CIDs only in visitor-visible image sources.
// Staff can resolve images in private notes, but the widget must never sign those references.
func (m *Manager) resolveWidgetInlineImages(message *models.Message) {
	if message.ContentType != models.ContentTypeHTML || !strings.Contains(message.Content, "cid:") ||
		message.Private || message.RecalledAt != nil || message.IsContinuityMessage() {
		return
	}

	var images []widgetInlineImage
	ids := make(map[string]bool)
	tokens := nethtml.NewTokenizer(strings.NewReader(message.Content))
	for offset := 0; ; {
		kind := tokens.Next()
		if kind == nethtml.ErrorToken {
			break
		}
		start := offset
		offset += len(tokens.Raw())
		if kind != nethtml.StartTagToken && kind != nethtml.SelfClosingTagToken {
			continue
		}
		token := tokens.Token()
		if token.Data != "img" {
			continue
		}
		for i, attr := range token.Attr {
			if attr.Namespace != "" || attr.Key != "src" {
				continue
			}
			if id, ok := strings.CutPrefix(attr.Val, "cid:"); ok && id != "" {
				images = append(images, widgetInlineImage{start: start, end: offset, token: token, src: i, contentID: id})
				ids[id] = true
			}
			break
		}
	}
	if len(images) == 0 {
		return
	}

	urls := make(map[string]string, len(ids))
	for _, attachment := range message.Attachments {
		if ids[attachment.ContentID] && attachment.URL != "" && strings.HasPrefix(attachment.ContentType, "image/") {
			urls[attachment.ContentID] = attachment.URL
			delete(ids, attachment.ContentID)
		}
	}
	if len(ids) > 0 {
		missing := make([]string, 0, len(ids))
		for id := range ids {
			missing = append(missing, id)
		}
		refs, err := m.mediaStore.GetWidgetMediaByContentIDs(missing, message.ConversationUUID)
		if err != nil {
			m.lo.Error("error resolving live chat inline image", "message_uuid", message.UUID, "error", err)
		}
		for _, ref := range refs {
			if ids[ref.ContentID] && strings.HasPrefix(ref.ContentType, "image/") {
				urls[ref.ContentID] = m.mediaStore.GetURL(ref.UUID, ref.ContentType, ref.Filename)
			}
		}
	}
	if len(urls) == 0 {
		return
	}

	var rendered strings.Builder
	last := 0
	for _, image := range images {
		if url := urls[image.contentID]; url != "" {
			rendered.WriteString(message.Content[last:image.start])
			image.token.Attr[image.src].Val = url
			rendered.WriteString(image.token.String())
			last = image.end
		}
	}
	rendered.WriteString(message.Content[last:])
	message.Content = rendered.String()
}
