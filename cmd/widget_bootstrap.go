package main

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"sync"

	"github.com/abhinavxd/libredesk/internal/inbox/channel/livechat"
	"github.com/zerodha/fastglue"
	"golang.org/x/text/language"
)

const widgetBootstrapTag = `<script id="widget-bootstrap" type="application/json">`

// Include literal keys used by shared controls and the keys selected dynamically
// for attachment previews, history, the start button and the image viewer.
// TestWidgetLanguageKeys checks this list against frontend source files.
var widgetMessageKeys = strings.Fields(`
conversation.couldNotFetch conversation.downloadTranscript conversation.hideQuotedText
conversation.imageOriginalError conversation.imageOriginalLoading conversation.imageOriginalTimeout
conversation.imagePreviewError conversation.imagePreviewLoading conversation.imagePreviewTimeout
conversation.imagePreviewUnavailable conversation.messageEdited conversation.showQuotedText
conversation.viewOriginalImage

copilot.copyFailed

globals.messages.addEmoji globals.messages.additionalFeedback globals.messages.articleCount
globals.messages.attachFile globals.messages.backOnDayAt globals.messages.backTodayAt
globals.messages.backTomorrowAt globals.messages.cancel globals.messages.clearSearch
globals.messages.close globals.messages.closeChat globals.messages.connected
globals.messages.connecting globals.messages.connectionFailedRefresh globals.messages.continueConversation
globals.messages.copied globals.messages.currentlyOffline globals.messages.goBack globals.messages.helpLoadError
globals.messages.maxLength globals.messages.moveDown globals.messages.moveUp
globals.messages.noInternetConnection globals.messages.noMessagesYet globals.messages.noResultsFor
globals.messages.noResultsFound globals.messages.notFound globals.messages.openChat
globals.messages.openConversation globals.messages.pleaseRateConversation globals.messages.required
globals.messages.save globals.messages.send globals.messages.sending globals.messages.sendUsMessage
globals.messages.somethingWentWrong globals.messages.startNewConversation globals.messages.submitFeedback
globals.messages.submitting globals.messages.thankYouFeedback globals.messages.uploading
globals.messages.wellBeBack

globals.terms.active globals.terms.attachment globals.terms.audio globals.terms.away
globals.terms.collapse globals.terms.copy globals.terms.dismiss globals.terms.error globals.terms.excellent
globals.terms.expand globals.terms.fair globals.terms.file globals.terms.good globals.terms.great
globals.terms.help globals.terms.helpCenterArticle globals.terms.home globals.terms.image
globals.terms.loading globals.terms.loadMore globals.terms.message globals.terms.more
globals.terms.offline globals.terms.online globals.terms.phoneNumber globals.terms.poor
globals.terms.remove globals.terms.select globals.terms.someone globals.terms.tellUsMore
globals.terms.today globals.terms.tryAgain globals.terms.typeMessage globals.terms.video
globals.terms.yesterday globals.terms.you

helpCenter.poweredBy
http.noResponse http.offline http.requestFailed http.setupFailed http.timeout
imageLightbox.next imageLightbox.previous imageLightbox.resetZoom imageLightbox.rotateLeft
imageLightbox.rotateRight imageLightbox.zoomIn imageLightbox.zoomOut
validation.invalid validation.invalidEmail validation.invalidPhone validation.invalidUrl
widget.adjustSelection widget.automaticReply widget.conversationClosed widget.copyEntireReply
widget.copySelection widget.dismissPreviews widget.justNow
widget.prechatForm.continueToHuman widget.prechatForm.startChat widget.searchArticles widget.selectText
`)

var widgetLanguageCache sync.Map

func widgetLangJSON(app *App, lang string) ([]byte, error) {
	// Cache only installed locales, never arbitrary tags from the host or browser.
	code := matchLangFile(app.fs, lang)
	if cached, ok := widgetLanguageCache.Load(code); ok {
		return cached.([]byte), nil
	}
	// The regular pack already includes the default translations for missing keys.
	full, err := i18nLangJSON(app, code)
	if err != nil {
		return nil, err
	}
	var messages map[string]string
	if err := json.Unmarshal(full, &messages); err != nil {
		return nil, err
	}
	selected := make(map[string]string, len(widgetMessageKeys))
	for _, key := range widgetMessageKeys {
		selected[key] = messages[key]
	}
	data, err := json.Marshal(selected)
	if err != nil {
		return nil, err
	}
	widgetLanguageCache.Store(code, data)
	return data, nil
}

type widgetBootstrap struct {
	Config        chatSettingsResponse `json:"config"`
	LanguageCodes []string             `json:"language_codes,omitempty"`
	Language      string               `json:"language"`
	Messages      json.RawMessage      `json:"messages,omitempty"`
}

func withWidgetBootstrap(r *fastglue.Request, html []byte, config livechat.Config) []byte {
	placeholder := []byte(widgetBootstrapTag + "</script>")
	if !bytes.Contains(html, placeholder) {
		return html
	}

	app := r.Context.(*App)
	data := widgetBootstrap{Config: publicChatSettings(app, config)}
	if config.Language == "auto" {
		app.widgetLangCodesOnce.Do(func() {
			langs, err := availableLanguages(app)
			if err != nil {
				return
			}
			for _, lang := range langs {
				app.widgetLangCodes = append(app.widgetLangCodes, lang.Code)
			}
		})
		data.LanguageCodes = app.widgetLangCodes
		browserLanguage, _, _ := strings.Cut(string(r.RequestCtx.Request.Header.Peek("Accept-Language")), ",")
		browserLanguage, _, _ = strings.Cut(browserLanguage, ";")
		hostLanguage := string(r.RequestCtx.QueryArgs().Peek("lang"))
		data.Language = widgetAutoLanguage(data.LanguageCodes, hostLanguage, strings.TrimSpace(browserLanguage))
	} else {
		data.Language = config.Language
	}
	if data.Language == "" {
		data.Language = config.FallbackLanguage
	}
	if data.Language == "" {
		data.Language = defLang
	}
	if tag, err := language.All.Parse(strings.ReplaceAll(strings.TrimSpace(data.Language), "_", "-")); err == nil {
		data.Language = tag.String()
	}
	if messages, err := widgetLangJSON(app, data.Language); err == nil {
		data.Messages = messages
	} else {
		app.lo.Warn("error loading widget translations", "language", data.Language, "error", err)
	}

	// Marshal escapes HTML characters even inside the language pack, so a
	// configured string cannot terminate the inert script tag.
	payload, err := json.Marshal(data)
	if err != nil {
		app.lo.Warn("error encoding widget bootstrap", "error", err)
		return html
	}
	return bytes.Replace(html, placeholder, []byte(widgetBootstrapTag+string(payload)+"</script>"), 1)
}

func widgetAutoLanguage(codes []string, hostLanguage, browserLanguage string) string {
	// Predict the client's locale to avoid another request in the common case.
	// The client still resolves the final locale and fetches it if this differs.
	if host, err := language.All.Parse(strings.ReplaceAll(strings.TrimSpace(hostLanguage), "_", "-")); err == nil && !host.IsRoot() {
		if slices.Contains(codes, host.String()) {
			return host.String()
		}
		hostBase, _ := host.Base()
		hostScript, _ := host.Script()
		for _, code := range codes {
			available, err := language.All.Parse(code)
			if err != nil {
				continue
			}
			base, _ := available.Base()
			script, _ := available.Script()
			if base == hostBase && script == hostScript {
				return code
			}
		}
	}
	if slices.Contains(codes, browserLanguage) {
		return browserLanguage
	}
	return ""
}
