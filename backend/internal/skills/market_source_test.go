package skills

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestMarketListsOnlyPublishedSkills(t *testing.T) {
	s, db := agentSkillFixture(t)
	if err := db.AutoMigrate(&model.Workspace{}); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureBuiltinSkills(); err != nil {
		t.Fatal(err)
	}
	if err := s.EnsureSkillPackages(); err != nil {
		t.Fatal(err)
	}
	ids, err := builtinDefaultAddedSkillIDs()
	if err != nil || len(ids) == 0 {
		t.Fatalf("missing builtin fixture: %v", err)
	}
	local, err := s.repo.Skill(ids[0])
	if err != nil || local == nil || local.CurrentVersionID == "" {
		t.Fatalf("missing bundled package: %v", err)
	}
	version := local.VersionLabel
	if version == "" {
		version = "1.0.0"
	}
	releaseID := local.ID + "-" + version
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		remote := map[string]string{"skillId": local.ID, "name": "Published", "releaseId": releaseID, "versionLabel": version}
		var data any = remote
		if r.URL.Path == "/search" || r.URL.Path == "/catalog" {
			data = map[string]any{"items": []any{remote}, "total": 2, "pageSize": 1}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
	}))
	t.Cleanup(server.Close)
	t.Setenv("BEEFTV_SKILLHUB_URL", server.URL)
	ctx := context.Background()
	for _, page := range []int{1, 2} {
		search, err := s.MarketSearch(ctx, "", page, 1)
		if err != nil || search.Total != 2 || len(search.Items) != 1 || search.Items[0].Name != "Published" {
			t.Errorf("search page %d replaced published result: %v", page, err)
		}
		catalog, err := s.MarketCatalog(ctx, "", page, 1)
		if err != nil || catalog.Total != 2 || len(catalog.Items) != 1 || catalog.Items[0].Name != "Published" {
			t.Errorf("catalog page %d replaced published result: %v", page, err)
		}
	}
	release, err := s.MarketRelease(ctx, local.ID, releaseID)
	if err != nil || release.Name != "Published" {
		t.Fatalf("local skill shadowed online detail: %v", err)
	}
	server.Close()
	if _, err := s.MarketFile(ctx, local.ID, releaseID, "SKILL.md", 0, 100); err == nil {
		t.Error("offline preview read a bundled file")
	}
	if _, err := s.InstallMarket(ctx, "tester", local.ID, releaseID); err == nil {
		t.Error("offline install activated a bundled skill")
	}
	if _, err := s.MarketSearch(ctx, "", 1, 100); err == nil {
		t.Error("search masked outage with local skills")
	}
	if _, err := s.MarketCatalog(ctx, "", 1, 100); err == nil {
		t.Error("catalog masked outage with local skills")
	}
}
