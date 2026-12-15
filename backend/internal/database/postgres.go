package database

import (
	"fmt"
	"strings"
	"sync"

	"gorm.io/gorm"
)

var (
	pgDialectorMu sync.RWMutex
	pgDialectorFn func(dsn string) gorm.Dialector
)

// RegisterPostgresDialector registers the PostgreSQL GORM dialector factory
// from server-only entrypoints so desktop builds do not link gorm.io/driver/postgres.
func RegisterPostgresDialector(fn func(dsn string) gorm.Dialector) {
	pgDialectorMu.Lock()
	defer pgDialectorMu.Unlock()
	pgDialectorFn = fn
}

func openPostgresDB(dsn string) (*gorm.DB, error) {
	trimmed := strings.TrimSpace(dsn)
	if trimmed == "" {
		return nil, fmt.Errorf("PostgreSQL 连接串（DATABASE_URL）不能为空")
	}
	pgDialectorMu.RLock()
	fn := pgDialectorFn
	pgDialectorMu.RUnlock()
	if fn == nil {
		return nil, fmt.Errorf("PostgreSQL 驱动未注册（需在服务端入口引入 database/pgdriver）")
	}
	return gorm.Open(fn(trimmed), &gorm.Config{
		Logger:         gormLogger(),
		TranslateError: true,
	})
}
