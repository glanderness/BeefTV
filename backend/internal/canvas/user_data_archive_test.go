package canvas

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestSetUserCanvasProjectArchivedPropagatesAcrossWorkspaceSiblingsAndPreservesEdits(t *testing.T) {
	svc := newCanvasHistoryTestService(t)
	userID := "owner"

	rootRaw, _ := json.Marshal(map[string]any{
		"id":                 "ws-root",
		"revision":           0,
		"workspaceProjectId": "ws-root",
		"title":              "主项目",
		"nodes":              []any{},
		"connections":        []any{},
	})
	childRaw, _ := json.Marshal(map[string]any{
		"id":                 "ws-child",
		"revision":           0,
		"workspaceProjectId": "ws-root",
		"title":              "主项目 · 第二幕",
		"nodes":              []any{},
		"connections":        []any{},
	})
	otherRaw, _ := json.Marshal(map[string]any{
		"id":          "other-proj",
		"revision":    0,
		"title":       "独立项目",
		"nodes":       []any{},
		"connections": []any{},
	})
	rootSummary, err := svc.UpsertUserCanvasProject(userID, rootRaw)
	if err != nil {
		t.Fatalf("upsert root: %v", err)
	}
	if _, err := svc.UpsertUserCanvasProject(userID, childRaw); err != nil {
		t.Fatalf("upsert child: %v", err)
	}
	if _, err := svc.UpsertUserCanvasProject(userID, otherRaw); err != nil {
		t.Fatalf("upsert other: %v", err)
	}

	// Archive via child canvas ID: must archive both ws-root and ws-child, leave other-proj active.
	archivedSummary, ids, err := svc.SetUserCanvasProjectArchived(userID, "ws-child", true)
	if err != nil {
		t.Fatalf("archive workspace project: %v", err)
	}
	if archivedSummary.ArchivedAt == nil {
		t.Fatal("expected archivedAt to be populated")
	}
	if !slices.Equal(ids, []string{"ws-child", "ws-root"}) {
		t.Fatalf("archived ids = %v, want [ws-child ws-root]", ids)
	}

	activePage, err := svc.UserCanvasProjectsPageFiltered(userID, 1, 50, "", "", "updated", "active")
	if err != nil {
		t.Fatalf("list active: %v", err)
	}
	if activePage.Total != 1 || len(activePage.Projects) != 1 || activePage.Projects[0].ID != "other-proj" {
		t.Fatalf("active page = %+v", activePage)
	}
	archivedPage, err := svc.UserCanvasProjectsPageFiltered(userID, 1, 50, "", "", "updated", "archived")
	if err != nil {
		t.Fatalf("list archived: %v", err)
	}
	if archivedPage.Total != 2 || len(archivedPage.Projects) != 2 {
		t.Fatalf("archived page = %+v", archivedPage)
	}
	for _, item := range archivedPage.Projects {
		if item.ArchivedAt == nil {
			t.Fatalf("expected archivedAt on %s", item.ID)
		}
	}

	// Detail read must expose authoritative archivedAt.
	detailRaw, err := svc.UserCanvasProject(userID, "ws-root")
	if err != nil {
		t.Fatalf("get archived detail: %v", err)
	}
	var detail map[string]any
	if err := json.Unmarshal(detailRaw, &detail); err != nil {
		t.Fatalf("unmarshal detail: %v", err)
	}
	if detail["archivedAt"] == nil || detail["archivedAt"] == "" {
		t.Fatalf("expected archivedAt in detail payload: %v", detail)
	}

	// Normal PUT autosave on an archived canvas must preserve archived_at.
	updateRaw, _ := json.Marshal(map[string]any{
		"id":                 "ws-root",
		"revision":           rootSummary.Revision,
		"workspaceProjectId": "ws-root",
		"title":              "主项目（已微调）",
		"nodes":              []any{},
		"connections":        []any{},
	})
	updatedSummary, err := svc.UpsertUserCanvasProject(userID, updateRaw)
	if err != nil {
		t.Fatalf("update archived canvas: %v", err)
	}
	if updatedSummary.ArchivedAt == nil {
		t.Fatal("PUT autosave cleared archivedAt")
	}

	// Unarchive via root ID: clears both ws-root and ws-child.
	restoredSummary, restoredIDs, err := svc.SetUserCanvasProjectArchived(userID, "ws-root", false)
	if err != nil {
		t.Fatalf("unarchive workspace project: %v", err)
	}
	if restoredSummary.ArchivedAt != nil {
		t.Fatalf("expected nil archivedAt after restore, got %v", restoredSummary.ArchivedAt)
	}
	if !slices.Equal(restoredIDs, []string{"ws-child", "ws-root"}) {
		t.Fatalf("restored ids = %v, want [ws-child ws-root]", restoredIDs)
	}

	detailAfterRaw, err := svc.UserCanvasProject(userID, "ws-root")
	if err != nil {
		t.Fatalf("get restored detail: %v", err)
	}
	var detailAfter map[string]any
	if err := json.Unmarshal(detailAfterRaw, &detailAfter); err != nil {
		t.Fatalf("unmarshal restored detail: %v", err)
	}
	if _, exists := detailAfter["archivedAt"]; exists {
		t.Fatalf("expected archivedAt omitted after restore, got %v", detailAfter["archivedAt"])
	}

	// Reject unknown archived filter.
	if _, err := svc.UserCanvasProjectsPageFiltered(userID, 1, 50, "", "", "updated", "invalid"); err == nil {
		t.Fatal("expected error for invalid archived filter")
	}
	// Ownership isolation.
	if _, _, err := svc.SetUserCanvasProjectArchived("other-user", "ws-root", true); err == nil {
		t.Fatal("expected not found for foreign user")
	}
}
