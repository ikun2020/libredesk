package main

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/abhinavxd/libredesk/internal/inbox/channel/livechat"
	"github.com/zerodha/fastglue"
	"golang.org/x/text/language"
)

const widgetBootstrapTag = `<script id="widget-bootstrap" type="application/json">`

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
	if messages, err := i18nLangJSON(app, data.Language); err == nil {
		data.Messages = messages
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
