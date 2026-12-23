package database

import (
	"testing"

	"infinite-canvas/backend/internal/model"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestWebRuntimeModelsIncludeDramaParityAndExcludeDesktopOnly(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("open sqlite memory db: %v", err)
	}
	if err := MigrateWebSchema(db); err != nil {
		t.Fatalf("MigrateWebSchema: %v", err)
	}
	status, err := ReadWebSchemaStatus(db)
	if err != nil {
		t.Fatalf("ReadWebSchemaStatus: %v", err)
	}
	if !status.Ready || status.Current != WebRuntimeSchemaVersion || WebRuntimeSchemaVersion < 4 {
		t.Fatalf("unexpected web schema status: %+v", status)
	}
	longOpID := "external-write:attach-node:9c468fd022019288c443e02cd05739ca:video-node-12345678901234567890:0"
	if len(longOpID) <= 80 {
		t.Fatalf("test op_id must exceed 80 chars, got %d", len(longOpID))
	}
	rec := model.AgentOpRecord{UserID: "u-1", OpID: longOpID, Op: "canvas.task.bind", Status: "ok"}
	if err := db.Create(&rec).Error; err != nil {
		t.Fatalf("create long op_id record: %v", err)
	}
	var got model.AgentOpRecord
	if err := db.First(&got, "user_id = ? AND op_id = ?", "u-1", longOpID).Error; err != nil {
		t.Fatalf("read back long op_id record: %v", err)
	}
	stmt := &gorm.Statement{DB: db}
	if err := stmt.Parse(&model.AgentOpRecord{}); err != nil {
		t.Fatalf("parse AgentOpRecord: %v", err)
	}
	if field := stmt.Schema.LookUpField("OpID"); field == nil || field.Size < 191 {
		t.Fatalf("expected AgentOpRecord.OpID size >= 191, got %+v", field)
	}

	tableName := func(m any) string {
		stmt := &gorm.Statement{DB: db}
		if err := stmt.Parse(m); err != nil {
			t.Fatalf("parse model %T: %v", m, err)
		}
		return stmt.Schema.Table
	}

	included := make(map[string]bool)
	for _, m := range WebRuntimeModels() {
		table := tableName(m)
		included[table] = true
		if !db.Migrator().HasTable(m) {
			t.Fatalf("expected migrated table %q (%T) to exist", table, m)
		}
	}

	// Explicit denylist of desktop-only BYOK/local/sync tables that MUST stay absent from ProfileWeb.
	desktopOnly := map[string]string{
		tableName(&model.Workspace{}):                "single-tenant local workspace record",
		tableName(&model.ModelChannel{}):             "BYOK channel secrets/endpoints",
		tableName(&model.ChannelModel{}):             "BYOK channel model list",
		tableName(&model.ChannelModelVariant{}):      "BYOK channel model variant",
		tableName(&model.LogicalModel{}):             "desktop logical routing",
		tableName(&model.LogicalModelRevision{}):     "desktop logical routing revision",
		tableName(&model.LogicalModelRoute{}):        "desktop logical routing edge",
		tableName(&model.CloudAgentExecution{}):      "legacy desktop cloud-agent state",
		tableName(&model.CloudAgentCanvasMutation{}): "legacy desktop cloud-agent mutation",
		tableName(&model.AgentProfile{}):             "legacy desktop local agent profile",
		tableName(&model.AgentLesson{}):              "legacy desktop agent lesson",
		tableName(&model.AgentMemorySetting{}):       "legacy desktop agent memory setting",
		tableName(&model.LocalMount{}):               "host-local filesystem mount",
		tableName(&model.CloudSyncCanvasState{}):     "desktop incremental sync state",
		tableName(&model.CloudSyncBlobCache{}):       "desktop sync blob cache",
		tableName(&model.MCPCall{}):                  "desktop external MCP call log",
	}

	for table := range desktopOnly {
		if included[table] {
			t.Fatalf("desktop-only table %q (%s) must NOT be in WebRuntimeModels", table, desktopOnly[table])
		}
		if db.Migrator().HasTable(table) {
			t.Fatalf("desktop-only table %q must NOT exist in migrated web schema", table)
		}
	}

	// Drift guard: every table in LocalModels() must either be in WebRuntimeModels()
	// or explicitly justified in desktopOnly.
	for _, localModel := range LocalModels() {
		table := tableName(localModel)
		if !included[table] && desktopOnly[table] == "" {
			t.Fatalf("LocalModels table %q (%T) missing from both WebRuntimeModels and desktopOnly denylist", table, localModel)
		}
	}
}
