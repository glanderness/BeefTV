package database

import (
	"fmt"
	"time"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const WebRuntimeSchemaVersion int64 = 4

// WebRuntimeModels lists the PostgreSQL tables needed by ProfileWeb: runtime
// operational/worker tables, workflow run state, prompt/skill/plugin state, and
// lightweight cloudspace index metadata (web_cloud_resources/folders/archives),
// while canvas documents/history live solely on beeftv.cn `/v1/beeftv/sync/*`
// and media bytes live solely on COS. Desktop-only BYOK channel tables,
// LocalMount, and CloudSyncCanvasState/CloudSyncBlobCache are excluded.
// `agent-host` (`pr-a1`) owns its 8 `durable_*` tables.
func WebRuntimeModels() []any {
	return []any{
		&model.WebSchemaMigration{},
		&model.WebAuthSession{},
		&model.WebOAuthState{},
		&model.WebCloudResource{},
		&model.WebCloudCanvasFolder{},
		&model.WebCloudCanvasArchive{},
		&model.AssistantTaskWait{},
		&model.IDSequence{},
		&model.Task{},
		&model.RouteAttempt{},
		&model.ImageSubmission{},
		&model.TaskEffect{},
		&model.TaskTextDelta{},
		&model.TaskLog{},
		&model.ApiCallLog{},
		&model.Resource{},
		&model.ResourceDeletionJob{},
		&model.Asset{},
		&model.AssetFolder{},
		&model.AssetVersion{},
		&model.AssetRepresentation{},
		&model.ProjectAssetLink{},
		&model.UserDailyUploadUsage{},
		&model.UserUploadReservation{},
		&model.ArkPrivateAssetBinding{},
		&model.Result{},
		&model.AgentOpRecord{},
		&model.AssistantTurn{},
		&model.AssistantProductionMandate{},
		&model.AssistantMandateReservation{},
		&model.AssistantContinuation{},
		&model.AssistantSkillContext{},
		&model.AssistantSkillContextMutation{},
		&model.SystemSetting{},
		&model.PluginPlatformState{},
		&model.UserPluginState{},
		&model.CanvasProject{},
		&model.CanvasSnapshot{},
		&model.CanvasSnapshotResource{},
		&model.CanvasLibraryFolder{},
		&model.CanvasDrawing{},
		&model.CanvasWorkflow{},
		&model.CanvasWorkflowRun{},
		&model.CanvasWorkflowResource{},
		&model.CanvasWorkflowRevision{},
		&model.Project{},
		&model.ProjectFolder{},
		&model.StyleProfile{},
		&model.ProjectUnit{},
		&model.CanvasUnitLink{},
		&model.ProjectAssetFolder{},
		&model.ProjectAssetCandidate{},
		&model.VoiceProfile{},
		&model.CharacterVoiceBinding{},
		&model.Shot{},
		&model.ShotRevision{},
		&model.ShotArtifact{},
		&model.ShotAssetReference{},
		&model.WorkflowTemplateVersion{},
		&model.WorkflowInstance{},
		&model.WorkflowStepInstance{},
		&model.WorkflowStepTask{},
		&model.ProductionTaskLink{},
		&model.UserDailyActivity{},
		&model.CreationRun{},
		&model.CreationSubmission{},
		&model.Skill{},
		&model.SkillVersion{},
		&model.SkillFile{},
		&model.UserSkillState{},
		&model.PromptTemplate{},
		&model.UserPromptCustomization{},
		&model.CreationConversation{},
	}
}

func MigrateWebSchema(db *gorm.DB) error {
	if db == nil {
		return fmt.Errorf("数据库连接未初始化")
	}
	if err := db.AutoMigrate(WebRuntimeModels()...); err != nil {
		return err
	}
	if err := db.Exec(`CREATE INDEX IF NOT EXISTS idx_tasks_claim_queue ON tasks (status, next_poll_at, lease_expires_at, created_at)`).Error; err != nil {
		return err
	}
	if db.Dialector != nil && db.Dialector.Name() != "sqlite" {
		if err := ensurePostgresJSONHelpers(db); err != nil {
			return err
		}
		if err := ensurePostgresColumnWidths(db); err != nil {
			return err
		}
	}
	rec := model.WebSchemaMigration{
		Version:   WebRuntimeSchemaVersion,
		Name:      "web-runtime-v4",
		AppliedAt: time.Now().UTC(),
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&rec).Error
}

func ensurePostgresColumnWidths(db *gorm.DB) error {
	return db.Exec(`
		DO $$
		BEGIN
			IF EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = current_schema()
					AND table_name = 'agent_op_records'
					AND column_name = 'op_id'
					AND character_maximum_length IS NOT NULL
					AND character_maximum_length < 191
			) THEN
				ALTER TABLE agent_op_records ALTER COLUMN op_id TYPE varchar(191);
			END IF;
		END $$;
	`).Error
}

func ensurePostgresJSONHelpers(db *gorm.DB) error {
	if err := db.Exec(`
		CREATE OR REPLACE FUNCTION beeftv_safe_jsonb(raw text) RETURNS jsonb AS $$
		BEGIN
			IF raw IS NULL OR btrim(raw) = '' THEN
				RETURN NULL;
			END IF;
			RETURN raw::jsonb;
		EXCEPTION WHEN OTHERS THEN
			RETURN NULL;
		END;
		$$ LANGUAGE plpgsql IMMUTABLE;
	`).Error; err != nil {
		return err
	}
	return db.Exec(`
		CREATE OR REPLACE FUNCTION beeftv_json_object_field(raw text, field_name text) RETURNS text AS $$
		DECLARE
			parsed jsonb;
		BEGIN
			parsed := beeftv_safe_jsonb(raw);
			IF parsed IS NULL OR jsonb_typeof(parsed) <> 'object' THEN
				RETURN '';
			END IF;
			RETURN COALESCE(jsonb_typeof(parsed -> field_name), '');
		EXCEPTION WHEN OTHERS THEN
			RETURN '';
		END;
		$$ LANGUAGE plpgsql IMMUTABLE;
	`).Error
}

func ReadWebSchemaStatus(db *gorm.DB) (SchemaStatus, error) {
	status := SchemaStatus{Expected: WebRuntimeSchemaVersion}
	if db == nil {
		return status, fmt.Errorf("数据库连接未初始化")
	}
	if !db.Migrator().HasTable(&model.WebSchemaMigration{}) {
		return status, fmt.Errorf("web_schema_migrations 表缺失，请先执行迁移")
	}
	var current int64
	if err := db.Model(&model.WebSchemaMigration{}).Select("COALESCE(MAX(version), 0)").Scan(&current).Error; err != nil {
		return status, err
	}
	status.Current = current
	if current >= WebRuntimeSchemaVersion {
		for _, required := range []any{
			&model.WebAuthSession{},
			&model.WebOAuthState{},
			&model.WebCloudResource{},
			&model.WebCloudCanvasFolder{},
			&model.WebCloudCanvasArchive{},
			&model.AssistantTaskWait{},
			&model.Task{},
		} {
			if !db.Migrator().HasTable(required) {
				return status, fmt.Errorf("Web 运行期核心表缺失，请执行迁移")
			}
		}
		status.Ready = true
	}
	return status, nil
}

func RequireWebSchema(db *gorm.DB) error {
	status, err := ReadWebSchemaStatus(db)
	if err != nil {
		return err
	}
	if !status.Ready {
		return fmt.Errorf("Web 运行库版本未就绪（当前 %d，期望 %d）", status.Current, status.Expected)
	}
	return nil
}
