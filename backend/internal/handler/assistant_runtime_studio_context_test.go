package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/creativebible"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"
)

func TestAssistantRuntimeStudioContextVersionMatchesCanvasGet(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "studio_ctx.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate local schema: %v", err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "本地工作区"}).Error; err != nil {
		t.Fatalf("seed workspace: %v", err)
	}
	dataDir := t.TempDir()
	svc := app.NewLocal(repository.New(db), dataDir)
	owner, err := svc.LocalWorkspaceOwner()
	if err != nil {
		t.Fatalf("local owner: %v", err)
	}
	canvasID := "studio-ctx-canvas"
	rawCanvas, err := json.Marshal(map[string]any{
		"id":          canvasID,
		"title":       "Studio Context Test",
		"revision":    0,
		"nodes":       []any{},
		"connections": []any{},
	})
	if err != nil {
		t.Fatalf("marshal canvas: %v", err)
	}
	if _, err := svc.UpsertUserCanvasProject(owner.ID, rawCanvas); err != nil {
		t.Fatalf("seed canvas: %v", err)
	}

	title := "赛博水冷设定"
	visualStyle := "冷冽金属微距"
	if _, err := creativebible.SaveForCanvas(db, owner.ID, canvasID, creativebible.UpdateInput{
		Title:       &title,
		VisualStyle: &visualStyle,
	}); err != nil {
		t.Fatalf("save creative bible: %v", err)
	}

	now := time.Now().UTC()
	mandate := &model.AssistantProductionMandate{
		ID:               "pm-studio-ctx-1",
		UserID:           owner.ID,
		CanvasID:         canvasID,
		SessionID:        "",
		MaxAmountCNY:     100,
		SpentAmountCNY:   0,
		MaxUnquotedCount: 2,
		AllowedKindsJSON: `["image","video"]`,
		Status:           model.MandateStatusActive,
		Version:          1,
		ApprovedBy:       "ui",
		ExpiresAt:        func() *time.Time { exp := now.Add(24 * time.Hour); return &exp }(),
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	if err := db.Create(mandate).Error; err != nil {
		t.Fatalf("seed mandate: %v", err)
	}

	t.Setenv("BEEFTV_AGENT_HOST_TOKEN", assistantTestHostToken)
	opsRegistry := operations.NewRegistry(svc, operations.NewStore(db))
	operations.RegisterDefaultOps(opsRegistry)
	opsRegistry.SetBillingDisplayProvider(func() operations.BillingDisplay {
		return operations.BillingDisplay{Unit: "credits", CreditsPerCNY: 100}
	})

	router := gin.New()
	api := router.Group("/api")
	registerAssistantRuntimeRoutes(api, svc, nil, opsRegistry)

	openTurn := func(turnID, mode string) {
		t.Helper()
		if _, err := svc.AssistantTurns().Begin(owner.ID, canvasID, turnID, app.AssistantTurnInput{PermissionMode: mode}); err != nil {
			t.Fatalf("begin turn %s: %v", turnID, err)
		}
	}
	getRuntimeVersion := func(turnID string) string {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/assistant/runtime/turns/"+turnID, nil)
		req.Host = "127.0.0.1:18500"
		req.RemoteAddr = "127.0.0.1:12345"
		req.Header.Set("X-Beeftv-Agent-Token", assistantTestHostToken)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET runtime turn %s status=%d body=%s", turnID, rec.Code, rec.Body.String())
		}
		var body struct {
			Data struct {
				StudioContextVersion string `json:"studioContextVersion"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode runtime response: %v", err)
		}
		return body.Data.StudioContextVersion
	}
	getCanvasDigestHash := func(turnID, mode string, readOnly bool) (string, string, string) {
		t.Helper()
		params, _ := json.Marshal(map[string]any{"canvasId": canvasID})
		res, err := opsRegistry.Execute(operations.Request{
			UserID:       owner.ID,
			Op:           "canvas.get",
			TurnID:       turnID,
			TurnCanvasID: canvasID,
			Params:       params,
			Caller: operations.AssistantCaller(&agentops.AssistantScope{
				PermissionMode: mode,
				CanvasID:       canvasID,
			}, readOnly),
		})
		if err != nil {
			t.Fatalf("canvas.get %s: %v", turnID, err)
		}
		m, _ := res.Result.(map[string]any)
		bibleDigest, _ := m["creativeBibleDigest"].(string)
		mandateDigest, _ := m["activeMandateDigest"].(string)
		sum := sha256.Sum256([]byte(bibleDigest + "\x00" + mandateDigest))
		return hex.EncodeToString(sum[:]), bibleDigest, mandateDigest
	}

	// 1. Active mandate + Creative Bible + credits BillingDisplayProvider.
	const activeTurnID = "0123456789abcdef0123456789abcde1"
	openTurn(activeTurnID, "canvas")
	gotActive := getRuntimeVersion(activeTurnID)
	wantActive, bibleDigest, mandateDigest := getCanvasDigestHash(activeTurnID, "canvas", false)
	if bibleDigest == "" || mandateDigest == "" {
		t.Fatalf("expected non-empty bible and mandate digests, got bible=%q mandate=%q", bibleDigest, mandateDigest)
	}
	if gotActive != wantActive {
		t.Fatalf("studioContextVersion mismatch: got=%s want=%s", gotActive, wantActive)
	}
	emptyHashBytes := sha256.Sum256([]byte("\x00"))
	if gotActive == hex.EncodeToString(emptyHashBytes[:]) {
		t.Fatalf("expected non-empty studioContextVersion hash, got empty digest hash %s", gotActive)
	}

	// 2. Read-only mode omits active mandate digest (matching withRequestScope + opCanvasGet).
	const roTurnID = "0123456789abcdef0123456789abcde2"
	openTurn(roTurnID, "read-only")
	gotRO := getRuntimeVersion(roTurnID)
	wantRO, roBible, roMandate := getCanvasDigestHash(roTurnID, "read-only", true)
	if roBible == "" || roMandate != "" {
		t.Fatalf("expected bible present and mandate omitted in read-only, got bible=%q mandate=%q", roBible, roMandate)
	}
	if gotRO != wantRO {
		t.Fatalf("read-only studioContextVersion mismatch: got=%s want=%s", gotRO, wantRO)
	}
	if gotRO == gotActive {
		t.Fatalf("expected read-only version to differ from active mandate version (%s)", gotActive)
	}

	// 3. Revoking mandate without bumping canvas.revision changes studioContextVersion immediately.
	if err := db.Model(&model.AssistantProductionMandate{}).
		Where("id = ?", mandate.ID).
		Update("status", model.MandateStatusRevoked).Error; err != nil {
		t.Fatalf("revoke mandate: %v", err)
	}
	gotAfterRevoke := getRuntimeVersion(activeTurnID)
	wantAfterRevoke, _, revokedMandate := getCanvasDigestHash(activeTurnID, "canvas", false)
	if revokedMandate != "" {
		t.Fatalf("expected empty mandate digest after revoke, got %q", revokedMandate)
	}
	if gotAfterRevoke != wantAfterRevoke {
		t.Fatalf("revoked studioContextVersion mismatch: got=%s want=%s", gotAfterRevoke, wantAfterRevoke)
	}
	if gotAfterRevoke == gotActive {
		t.Fatalf("expected studioContextVersion to change after revoking mandate without revision bump")
	}
}
