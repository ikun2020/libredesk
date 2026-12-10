package helpcenter

import (
	"slices"
	"testing"

	"github.com/abhinavxd/libredesk/internal/helpcenter/models"
	"github.com/abhinavxd/libredesk/internal/migrations"
	"github.com/abhinavxd/libredesk/internal/testutil"
	"github.com/zerodha/logf"
)

func TestQuickSendArticles(t *testing.T) {
	db := testutil.NewDB(t, "quick_send_articles")
	db.MustExec("ALTER TABLE help_articles DROP COLUMN show_in_quick_send")
	for range 2 {
		if err := migrations.V2_10_0_RC3_Libredesk1(db, nil, nil); err != nil {
			t.Fatalf("migrating quick send flag: %v", err)
		}
	}
	db.MustExec(`
		INSERT INTO help_centers (name, slug, is_active, allowed_locales) VALUES
			('Docs', 'docs', true, '["en", "fr"]'),
			('Other', 'other', true, '["en"]');
		INSERT INTO article_collections (help_center_id, parent_id, slug, locale, name, is_published) VALUES
			(1, NULL, 'public', 'en', 'Public', true),
			(1, NULL, 'public', 'fr', 'Public', true),
			(1, NULL, 'private', 'en', 'Private', false),
			(1, 3, 'hidden-child', 'en', 'Hidden child', true),
			(2, NULL, 'other', 'en', 'Other', true),
			(1, NULL, 'removed-locale', 'ja', 'Removed locale', true);
		INSERT INTO help_articles (collection_id, slug, locale, title, status, show_in_quick_send) VALUES
			(1, 'draft', 'en', 'Draft', 'draft', true),
			(4, 'hidden', 'en', 'Hidden', 'published', true),
			(5, 'other', 'en', 'Other', 'published', true),
			(6, 'removed-locale', 'ja', 'Removed locale', 'published', true);
		INSERT INTO help_articles (collection_id, slug, locale, title, status)
		VALUES (1, 'default-off', 'en', 'Default off', 'published');
	`)
	lo := logf.New(logf.Opts{})
	mgr, err := New(Opts{DB: db, Lo: &lo, I18n: testutil.NewI18n(t)})
	if err != nil {
		t.Fatal(err)
	}

	show := true
	req := ArticleRequest{
		Slug: "billing", Locale: "en", Title: "Billing", Content: "Billing instructions", Status: models.ArticleStatusPublished,
		ShowInQuickSend: &show,
	}
	source, err := mgr.CreateArticle(1, req)
	if err != nil || !source.ShowInQuickSend {
		t.Fatalf("creating marked article: got %+v, error %v", source, err)
	}
	translation, err := mgr.CreateArticle(2, ArticleRequest{
		Slug: "facturation", Locale: "fr", Title: "Facturation", Content: "Instructions", Status: models.ArticleStatusPublished,
		TranslationOfID: &source.ID,
	})
	if err != nil || translation.ShowInQuickSend {
		t.Fatalf("creating unmarked translation: got %+v, error %v", translation, err)
	}

	assertArticles := func(want []models.QuickSendArticle) {
		t.Helper()
		articles, err := mgr.GetQuickSendArticles(1)
		if err != nil || !slices.Equal(articles, want) {
			t.Fatalf("quick send articles = %+v, want %+v, error %v", articles, want, err)
		}
	}
	want := []models.QuickSendArticle{{ID: source.ID, Title: req.Title, Locale: req.Locale, Slug: req.Slug, HelpCenterSlug: "docs"}}
	assertArticles(want)

	req.ShowInQuickSend = nil
	updated, err := mgr.UpdateArticle(source.ID, req)
	if err != nil || !updated.ShowInQuickSend {
		t.Fatalf("saving article without flag: got %+v, error %v", updated, err)
	}
	db.MustExec("UPDATE help_centers SET is_active = false WHERE id = 1")
	assertArticles(nil)
	db.MustExec("UPDATE help_centers SET is_active = true WHERE id = 1")
	assertArticles(want)

	show = false
	req.ShowInQuickSend = &show
	updated, err = mgr.UpdateArticle(source.ID, req)
	if err != nil || updated.ShowInQuickSend {
		t.Fatalf("unmarking article: got %+v, error %v", updated, err)
	}
	assertArticles(nil)
}
