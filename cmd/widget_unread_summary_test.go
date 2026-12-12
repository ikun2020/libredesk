package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/abhinavxd/libredesk/internal/attachment"
	cmodels "github.com/abhinavxd/libredesk/internal/conversation/models"
)

func TestWidgetUnreadSummaries(t *testing.T) {
	if body, err := json.Marshal(widgetUnreadSummaries(nil)); err != nil || string(body) != "[]" {
		t.Fatal("no notifications must produce an empty list")
	}
	input := []cmodels.ChatMessage{
		{ConversationUUID: "a", UUID: "new", Content: "hello", ContentType: cmodels.ContentTypeText, Author: cmodels.MessageAuthor{Type: "agent", FirstName: "Ana"}, Meta: json.RawMessage("{\"private\":true}")},
		{ConversationUUID: "b", UUID: "other", Attachments: attachment.Attachments{{Name: "private.png"}}},
		{ConversationUUID: "a", UUID: "old", Content: "hidden HTML", ContentType: cmodels.ContentTypeHTML, TextContent: "visible"},
	}
	got := widgetUnreadSummaries(input)
	if len(got) != 2 || got[0].UUID != "a" || got[0].Count != 2 || got[0].Messages[0]["uuid"] != "new" || got[0].Messages[1]["text_content"] != "visible" || got[1].Messages[0]["has_attachment"] != true {
		t.Fatalf("unexpected summary: %#v", got)
	}
	data, err := json.Marshal(got)
	if err != nil || strings.Contains(string(data), "private") || strings.Contains(string(data), "hidden HTML") || !strings.Contains(string(data), "hello") || !strings.Contains(string(data), "Ana") {
		t.Fatalf("unexpected fields: %s (%v)", data, err)
	}
}
