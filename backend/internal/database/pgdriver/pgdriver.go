package pgdriver

import (
	"infinite-canvas/backend/internal/database"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func init() {
	database.RegisterPostgresDialector(func(dsn string) gorm.Dialector {
		return postgres.Open(dsn)
	})
}
