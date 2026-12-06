package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/abhinavxd/libredesk/internal/inbox/channel/livechat"
	"github.com/abhinavxd/libredesk/internal/inbox/channel/livechat/proactive"
	"github.com/knadh/stuffbin"
	"github.com/valyala/fasthttp"
	"github.com/zerodha/fastglue"
)

func TestWidgetIndexBootstrap(t *testing.T) {
	fs, err := stuffbin.NewLocalFS("/",
		"../frontend/apps/widget/index.html:frontend/dist/widget/index.html",
		"../i18n/en-US.json:i18n/en-US.json",
		"../i18n/zh-CN.json:i18n/zh-CN.json",
	)
	if err != nil {
		t.Fatal(err)
	}
	app := newValidatorTestApp(t)
	app.fs = fs

	const brandName = "</script><span>Support</span>"
	for _, tc := range []struct {
		name         string
		language     string
		uri          string
		accept       string
		wantLanguage string
		wantMessage  string
		wantCodes    []string
	}{
		{
			name: "fixed language ignores host and browser preferences", language: "zh-CN",
			uri: "/widget?lang=en-US", accept: "en-US", wantLanguage: "zh-CN",
			wantMessage: "输入您的消息...",
		},
		{
			name: "auto language prefers the host preference", language: "auto",
			uri: "/widget?lang=zh-CN", accept: "en-US", wantLanguage: "zh-CN",
			wantMessage: "输入您的消息...", wantCodes: []string{"en-US", "zh-CN"},
		},
		{
			name: "auto language uses the browser preference", language: "auto",
			uri: "/widget", accept: "zh-CN,en-US;q=0.9", wantLanguage: "zh-CN",
			wantMessage: "输入您的消息...", wantCodes: []string{"en-US", "zh-CN"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := &fasthttp.RequestCtx{}
			ctx.Request.SetRequestURI(tc.uri)
			ctx.Request.Header.Set("Accept-Language", tc.accept)
			ctx.SetUserValue(ctxWidgetConfig, livechat.Config{
				BrandName:        brandName,
				Language:         tc.language,
				FallbackLanguage: "en-US",
				TrustedDomains:   []string{"https://panel.example.test"},
				BlockedIPs:       []string{"192.0.2.1"},
				Continuity:       livechat.ContinuityConfig{OfflineThreshold: "5m"},
				SessionDuration:  "24h",
				Campaigns: []proactive.Campaign{
					{Enabled: true, DelaySeconds: 7, Name: "Server-only campaign details"},
				},
			})
			if err := serveWidgetIndexPage(&fastglue.Request{RequestCtx: ctx, Context: app}); err != nil {
				t.Fatal(err)
			}
			if ctx.Response.StatusCode() != fasthttp.StatusOK {
				t.Fatalf("status = %d, want 200", ctx.Response.StatusCode())
			}
			if got := string(ctx.Response.Header.Peek("Content-Security-Policy")); got != "frame-ancestors 'self' https://panel.example.test" {
				t.Errorf("unexpected frame policy %q", got)
			}

			html := string(ctx.Response.Body())
			if strings.Contains(html, brandName) {
				t.Fatal("brand text can break out of the bootstrap script element")
			}
			_, tail, ok := strings.Cut(html, `<script id="widget-bootstrap" type="application/json">`)
			if !ok {
				t.Fatal("widget index is missing its bootstrap script")
			}
			encoded, _, ok := strings.Cut(tail, "</script>")
			if !ok {
				t.Fatal("widget bootstrap script was not closed")
			}
			var bootstrap struct {
				Config        map[string]any    `json:"config"`
				LanguageCodes []string          `json:"language_codes"`
				Language      string            `json:"language"`
				Messages      map[string]string `json:"messages"`
			}
			if err := json.Unmarshal([]byte(encoded), &bootstrap); err != nil {
				t.Fatalf("decoding bootstrap: %v", err)
			}
			if bootstrap.Config["brand_name"] != brandName || bootstrap.Config["language"] != tc.language {
				t.Errorf("unexpected public widget configuration: %v", bootstrap.Config)
			}
			if bootstrap.Config["has_campaigns"] != true || bootstrap.Config["campaign_delay_seconds"] != float64(7) {
				t.Error("widget bootstrap lost the public campaign summary")
			}
			for _, key := range []string{"trusted_domains", "blocked_ips", "continuity", "session_duration", "campaigns"} {
				if _, ok := bootstrap.Config[key]; ok {
					t.Errorf("widget bootstrap exposed server-only field %q", key)
				}
			}
			if bootstrap.Language != tc.wantLanguage || bootstrap.Messages["globals.terms.typeMessage"] != tc.wantMessage {
				t.Errorf("language = %q, prompt = %q, want %q and %q", bootstrap.Language, bootstrap.Messages["globals.terms.typeMessage"], tc.wantLanguage, tc.wantMessage)
			}
			slices.Sort(bootstrap.LanguageCodes)
			if !slices.Equal(bootstrap.LanguageCodes, tc.wantCodes) {
				t.Errorf("language codes = %v, want %v", bootstrap.LanguageCodes, tc.wantCodes)
			}
		})
	}
}
