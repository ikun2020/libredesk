package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	stdimage "image"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	mmodels "github.com/abhinavxd/libredesk/internal/media/models"
	"github.com/valyala/fasthttp"
	"github.com/zerodha/fastglue"
)

func TestPrepareImageUploadAllowsOversizedImageWithoutThumbnail(t *testing.T) {
	imageData := []byte{'G', 'I', 'F', '8', '9', 'a', 0x10, 0x27, 0x88, 0x13, 0x00, 0x00, 0x00}

	prepared, err := prepareImageUpload(bytes.NewReader(imageData))
	if err != nil {
		t.Fatal(err)
	}
	if prepared.thumbnail != nil {
		t.Fatal("expected thumbnail to be skipped")
	}
	if prepared.thumbnailErr == nil {
		t.Fatal("expected thumbnail error to be retained")
	}

	var meta struct {
		Width  int `json:"width"`
		Height int `json:"height"`
	}
	if err := json.Unmarshal(prepared.meta, &meta); err != nil {
		t.Fatal(err)
	}
	if meta.Width != 10_000 || meta.Height != 5_000 {
		t.Fatalf("dimensions = %dx%d, want 10000x5000", meta.Width, meta.Height)
	}
}

func TestServeMediaFilePreviewsExistingImageAndPreservesOriginal(t *testing.T) {
	const uuid = "0b7a3c1e-2f4d-4b8a-9c6e-1d2f3a4b5c6e"
	dir := t.TempDir()
	path := filepath.Join(dir, uuid)
	img := stdimage.NewNRGBA(stdimage.Rect(0, 0, 1900, 1000))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i] = 180
		img.Pix[i+3] = 255
	}
	var input bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.NoCompression}
	if err := encoder.Encode(&input, img); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, input.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ko.Set("upload.fs.upload_path", dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ko.Delete("upload.fs.upload_path") })

	app := &App{}
	app.consts.Store(&constants{UploadProvider: "fs"})
	media := &mmodels.Media{UUID: uuid, ContentType: "image/png", Filename: "original.png", Size: input.Len(), Private: true}
	serve := func(t *testing.T, query, authMethod string) *fasthttp.Response {
		t.Helper()
		req := &fastglue.Request{RequestCtx: &fasthttp.RequestCtx{}, Context: app}
		req.RequestCtx.Request.SetRequestURI("/uploads/" + uuid + query)
		req.RequestCtx.SetUserValue("auth_method", authMethod)
		if err := serveMediaFile(req, app, uuid, media); err != nil {
			t.Fatal(err)
		}
		return &req.RequestCtx.Response
	}
	previewQuery := "?preview=" + mmodels.ImagePreviewVersion
	view := serve(t, previewQuery, authMethodSession)
	cfg, format, err := stdimage.DecodeConfig(bytes.NewReader(view.Body()))
	if err != nil || format != "webp" || cfg.Width != 1900 || cfg.Height != 1000 {
		t.Fatalf("invalid preview: size=%dx%d format=%s err=%v", cfg.Width, cfg.Height, format, err)
	}
	if len(view.Body()) >= input.Len() || string(view.Header.ContentType()) != "image/webp" {
		t.Fatal("preview must be smaller and correctly typed")
	}
	if got := string(view.Header.Peek("Cache-Control")); got != "private, max-age=7200, immutable" {
		t.Fatalf("preview Cache-Control = %q, want private caching for two hours", got)
	}
	t.Logf("compressed preview uses %d bytes instead of %d", len(view.Body()), input.Len())
	legacy := serve(t, "?preview=1", authMethodSession)
	if !bytes.Equal(view.Body(), legacy.Body()) {
		t.Fatal("legacy preview must continue serving the rendition")
	}
	if got := string(legacy.Header.Peek("Cache-Control")); got != "private, max-age=86400, immutable" {
		t.Fatalf("legacy preview Cache-Control changed to %q", got)
	}
	t.Run("signed access limits freshness", func(t *testing.T) {
		expiresIn := 300
		expires := time.Now().Unix() + int64(expiresIn)
		for _, method := range []string{authMethodSignedURL, authMethodSession} {
			signed := serve(t, fmt.Sprintf("%s&sig=test&exp=%d", previewQuery, expires), method)
			value := string(signed.Header.Peek("Cache-Control"))
			var maxAge int
			if _, err := fmt.Sscanf(value, "private, max-age=%d, immutable", &maxAge); err != nil || maxAge <= 0 || maxAge > expiresIn {
				t.Fatalf("signed preview Cache-Control with %s auth = %q, want positive freshness capped at %d seconds", method, value, expiresIn)
			}
		}
	})
	if got, err := os.ReadFile(path); err != nil || !bytes.Equal(input.Bytes(), got) {
		t.Fatal("preview changed the stored original")
	}
	t.Run("inline and download return original bytes", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("fasthttp holds originals in its global open-file cache, preventing temporary cleanup on Windows")
		}
		if !bytes.Equal(input.Bytes(), serve(t, "", authMethodSession).Body()) {
			t.Fatal("plain image request changed the original bytes")
		}
		download := serve(t, "?preview=1&download=1", authMethodSession)
		if !bytes.Equal(input.Bytes(), download.Body()) || !strings.HasPrefix(string(download.Header.Peek("Content-Disposition")), "attachment") {
			t.Fatal("explicit download must select the original attachment")
		}
	})
}

func TestStrictMediaPreviewNeverServesOriginal(t *testing.T) {
	const uuid = "0b7a3c1e-2f4d-4b8a-9c6e-1d2f3a4b5c6e"
	dir := t.TempDir()
	original := []byte("invalid image")
	if err := os.WriteFile(filepath.Join(dir, uuid), original, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ko.Set("upload.fs.upload_path", dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ko.Delete("upload.fs.upload_path") })
	for _, tt := range []struct {
		name, provider, contentType, id, suffix string
		busy                                    bool
		status                                  int
	}{
		{"worker busy", "fs", "image/jpeg", uuid, "", true, fasthttp.StatusServiceUnavailable},
		{"damaged original", "fs", "image/jpeg", uuid, "", false, fasthttp.StatusNotFound},
		{"unsupported format", "fs", "image/gif", uuid, "", false, fasthttp.StatusNotFound},
		{"thumbnail path", "fs", "image/jpeg", "thumb_" + uuid, "", false, fasthttp.StatusNotFound},
		{"mixed download request", "fs", "image/jpeg", uuid, "&download=1", false, fasthttp.StatusNotFound},
		{"S3 route", "s3", "image/jpeg", uuid, "", false, fasthttp.StatusNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			app := &App{}
			app.consts.Store(&constants{UploadProvider: tt.provider})
			if tt.busy {
				app.mediaPreviews.encoding.Lock()
				defer app.mediaPreviews.encoding.Unlock()
			}
			req := &fastglue.Request{RequestCtx: &fasthttp.RequestCtx{}, Context: app}
			req.RequestCtx.Request.SetRequestURI("/uploads/" + tt.id + "?preview=" + mmodels.ImagePreviewVersion + tt.suffix)
			media := &mmodels.Media{UUID: uuid, ContentType: tt.contentType, Filename: "original", Size: len(original), Private: true}
			if err := serveMediaFile(req, app, tt.id, media); err != nil {
				t.Fatal(err)
			}
			res := &req.RequestCtx.Response
			if res.StatusCode() != tt.status || string(res.Header.Peek("Cache-Control")) != "no-store" || len(res.Body()) != 0 {
				t.Fatalf("unavailable preview returned status %d, %d bytes, Cache-Control %q", res.StatusCode(), len(res.Body()), res.Header.Peek("Cache-Control"))
			}
		})
	}
}

func TestServeMediaFileSandboxesDownloads(t *testing.T) {
	const uuid = "0b7a3c1e-2f4d-4b8a-9c6e-1d2f3a4b5c6d"
	// ServeFile caches the open file beyond Response.Reset. Use a stable fixture
	// so Windows does not have to unlink a file still held by the cache.
	const dir = "testdata"
	svg, err := os.ReadFile(filepath.Join(dir, uuid))
	if err != nil {
		t.Fatal(err)
	}
	if err := ko.Set("upload.fs.upload_path", dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ko.Delete("upload.fs.upload_path") })

	app := &App{}
	app.consts.Store(&constants{UploadProvider: "fs"})

	tests := []struct {
		name            string
		contentType     string
		download        bool
		wantType        string
		wantDisposition string
		wantSandbox     bool
	}{
		{"svg", "image/svg+xml", false, "image/svg+xml", "attachment", true},
		{"svg with bad param", "image/svg+xml; x", false, "image/svg+xml", "attachment", true},
		{"other xml image", "image/x+xml", false, "image/x+xml", "attachment", true},
		{"unparseable", "text/plain,image/svg+xml", false, "application/octet-stream", "attachment", true},
		{"html", "text/html", false, "text/html", "attachment", true},
		{"png", "image/png", false, "image/png", "inline", false},
		{"png forced download", "image/png", true, "image/png", "attachment", true},
		{"video", "video/mp4", false, "video/mp4", "inline", false},
		{"video forced download", "video/mp4", true, "video/mp4", "attachment", true},
		{"pdf", "application/pdf", false, "application/pdf", "inline", false},
		{"pdf forced download", "application/pdf", true, "application/pdf", "attachment", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := &fastglue.Request{RequestCtx: &fasthttp.RequestCtx{}, Context: app}
			if tt.download {
				req.RequestCtx.Request.SetRequestURI("/uploads/" + uuid + "?download=1")
			}
			media := &mmodels.Media{ContentType: tt.contentType, Filename: "file", Private: true}
			if err := serveMediaFile(req, app, uuid, media); err != nil {
				t.Fatal(err)
			}
			defer req.RequestCtx.Response.Reset()
			if req.RequestCtx.Response.StatusCode() != fasthttp.StatusOK || !bytes.Equal(req.RequestCtx.Response.Body(), svg) {
				t.Fatal("expected a successful response with the original SVG bytes")
			}

			h := &req.RequestCtx.Response.Header
			if got := string(h.ContentType()); got != tt.wantType {
				t.Fatalf("Content-Type = %q, want %q", got, tt.wantType)
			}
			if got := string(h.Peek("Content-Disposition")); !strings.HasPrefix(got, tt.wantDisposition) {
				t.Fatalf("Content-Disposition = %q, want %s", got, tt.wantDisposition)
			}
			if got := string(h.Peek("Content-Security-Policy")) == "sandbox"; got != tt.wantSandbox {
				t.Fatalf("sandboxed = %v, want %v", got, tt.wantSandbox)
			}
		})
	}
}
