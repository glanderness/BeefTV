package operations

import (
	"context"
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/canvas"
)

type fakeShowcaseImportDomain struct {
	Domain
	catalog      beeftv.ShowcaseCatalogResult
	saved        []json.RawMessage
	lastTemplate string
	lastURL      string
	lastResID    string
	lastFilePath string
}

func (f *fakeShowcaseImportDomain) ShowcaseCatalog(_ context.Context, _ bool) beeftv.ShowcaseCatalogResult {
	return f.catalog
}

func (f *fakeShowcaseImportDomain) DownloadShowcaseBundleToTemp(_ context.Context, templateID, bundleURL string) (string, string, error) {
	f.lastTemplate = templateID
	f.lastURL = bundleURL
	return "/tmp/fake-bundle.zip", templateID, nil
}

func (f *fakeShowcaseImportDomain) OpenArchiveResourceToTemp(_ context.Context, _, resourceID string) (string, error) {
	f.lastResID = resourceID
	return "/tmp/fake-res.zip", nil
}

func (f *fakeShowcaseImportDomain) ImportCanvasProjectArchive(_ context.Context, _, zipPath string, opts canvas.ArchiveImportOptions) (*canvas.ImportedProjectArchive, error) {
	f.lastFilePath = zipPath
	title := opts.TitleOverride
	if title == "" {
		title = "Imported Case"
	}
	doc, _ := json.Marshal(map[string]any{"id": "new-canvas-1", "title": title, "revision": 1})
	return &canvas.ImportedProjectArchive{
		Projects:    []canvas.ImportedProjectSummary{{CanvasID: "new-canvas-1", Title: title, NodeCount: 3, ConnectionCount: 2, Document: doc}},
		ResourceIDs: []string{"res-1"},
	}, nil
}

func (f *fakeShowcaseImportDomain) UpsertUserCanvasProject(_ string, raw json.RawMessage) (canvas.UserDataSummary, error) {
	f.saved = append(f.saved, raw)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	title, _ := doc["title"].(string)
	return canvas.UserDataSummary{ID: "new-canvas-1", Title: title, Revision: 1}, nil
}

func TestCanvasShowcaseCatalogAndImportOps(t *testing.T) {
	hasAudio := true
	domain := &fakeShowcaseImportDomain{
		catalog: beeftv.ShowcaseCatalogResult{
			Source: "live",
			Cases: []beeftv.ShowcaseCase{
				{ID: "case-1", Slug: "product-spin", Title: "产品旋转大片", Category: "ecommerce", TemplateBundleURL: "https://cdn.beeftv.cn/static/showcase/templates/product-spin.zip", HasAudio: &hasAudio},
				{ID: "case-2", Slug: "no-bundle", Title: "仅预览案例", Category: "drama"},
			},
		},
	}

	reg := NewRegistry(nil, nil)
	RegisterDefaultOps(reg)

	// 1. Filter showcase catalog by hasTemplate=true
	catRes, err := reg.ops["canvas.showcase.catalog"].Handler(&Context{Context: context.Background(), UserID: "u1", Domain: domain}, json.RawMessage(`{"hasTemplate":true}`))
	if err != nil {
		t.Fatalf("canvas.showcase.catalog: %v", err)
	}
	catMap := catRes.(map[string]any)
	if catMap["count"] != 1 {
		t.Fatalf("expected 1 case with template, got %v", catMap["count"])
	}

	// 2. Reject missing or multiple sources
	if _, err := reg.ops["canvas.project.import"].Handler(&Context{Context: context.Background(), UserID: "u1", Domain: domain}, json.RawMessage(`{}`)); err == nil {
		t.Fatal("expected error when no source is provided")
	}
	if _, err := reg.ops["canvas.project.import"].Handler(&Context{Context: context.Background(), UserID: "u1", Domain: domain}, json.RawMessage(`{"templateId":"a","resourceId":"b"}`)); err == nil {
		t.Fatal("expected error when multiple sources are provided")
	}

	// 3. Import via templateId succeeds and persists canvas
	impRes, err := reg.ops["canvas.project.import"].Handler(&Context{Context: context.Background(), UserID: "u1", Domain: domain}, json.RawMessage(`{"templateId":"product-spin","title":"我的复刻"}`))
	if err != nil {
		t.Fatalf("canvas.project.import(templateId): %v", err)
	}
	impMap := impRes.(map[string]any)
	if impMap["canvasId"] != "new-canvas-1" || impMap["source"] != "templateId" || impMap["templateId"] != "product-spin" || len(domain.saved) != 1 {
		t.Fatalf("unexpected import result: %#v", impMap)
	}

	// 4. Import via resourceId succeeds
	if _, err := reg.ops["canvas.project.import"].Handler(&Context{Context: context.Background(), UserID: "u1", Domain: domain}, json.RawMessage(`{"resourceId":"zip-res-9"}`)); err != nil {
		t.Fatalf("canvas.project.import(resourceId): %v", err)
	}
	if domain.lastResID != "zip-res-9" {
		t.Fatalf("expected resourceId=zip-res-9, got %q", domain.lastResID)
	}
}
