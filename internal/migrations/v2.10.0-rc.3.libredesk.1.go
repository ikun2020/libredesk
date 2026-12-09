package migrations

import (
	"github.com/jmoiron/sqlx"
	"github.com/knadh/koanf/v2"
	"github.com/knadh/stuffbin"
)

func V2_10_0_RC3_Libredesk1(db *sqlx.DB, _ stuffbin.FileSystem, _ *koanf.Koanf) error {
	_, err := db.Exec(`
		ALTER TABLE help_articles ADD COLUMN IF NOT EXISTS show_in_quick_send BOOLEAN NOT NULL DEFAULT false;
	`)
	return err
}
