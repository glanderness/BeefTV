package canvas

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
)

type fakeArchiveSource struct {
	files map[string][]byte
	mimes map[string]string
}

func (f fakeArchiveSource) OpenArchiveMedia(_ context.Context, id string) (ArchiveMedia, error) {
	body := f.files[id]
	return ArchiveMedia{
		Body:     io.NopCloser(bytes.NewReader(body)),
		MimeType: f.mimes[id],
		Bytes:    int64(len(body)),
	}, nil
}

type fakeArchiveSink struct {
	seq    int
	byKey  map[string]string
	stored map[string][]byte
}

func newFakeArchiveSink() *fakeArchiveSink {
	return &fakeArchiveSink{byKey: map[string]string{}, stored: map[string][]byte{}}
}

func (s *fakeArchiveSink) StoreArchiveMedia(_ context.Context, _, _, _, uploadKey string, body io.Reader, _ int64) (string, error) {
	if existing, ok := s.byKey[uploadKey]; ok {
		return existing, nil
	}
	data, err := io.ReadAll(body)
	if err != nil {
		return "", err
	}
	s.seq++
	id := "new-res-" + string(rune('0'+s.seq))
	s.byKey[uploadKey] = id
	s.stored[id] = data
	return id, nil
}

func TestExportImportProjectArchiveRoundTrip(t *testing.T) {
	doc := json.RawMessage(`{
		"id": "orig-canvas",
		"title": "Demo Case",
		"revision": 7,
		"folderId": "old-folder",
		"nodes": [
			{
				"id": "n1",
				"type": "image",
				"metadata": {
					"storageKey": "resource:old-img-1",
					"content": "/api/resources/old-img-1/file",
					"resourceId": "old-img-1"
				}
			}
		],
		"connections": []
	}`)
	var buf bytes.Buffer
	src := fakeArchiveSource{
		files: map[string][]byte{"old-img-1": []byte("fake-png-bytes")},
		mimes: map[string]string{"old-img-1": "image/png"},
	}
	if err := WriteProjectArchive(context.Background(), &buf, doc, src); err != nil {
		t.Fatalf("WriteProjectArchive: %v", err)
	}

	sink := newFakeArchiveSink()
	imported, err := ImportProjectArchive(context.Background(), bytes.NewReader(buf.Bytes()), int64(buf.Len()), sink, ArchiveImportOptions{
		TitleOverride: "Imported Copy",
	})
	if err != nil {
		t.Fatalf("ImportProjectArchive: %v", err)
	}
	if len(imported.Projects) != 1 {
		t.Fatalf("projects = %d, want 1", len(imported.Projects))
	}
	p := imported.Projects[0]
	if p.CanvasID == "orig-canvas" || p.CanvasID == "" {
		t.Fatalf("expected fresh canvasId, got %q", p.CanvasID)
	}
	if p.Title != "Imported Copy" || p.NodeCount != 1 {
		t.Fatalf("unexpected summary: %+v", p)
	}
	if len(imported.ResourceIDs) != 1 || imported.ResourceIDs[0] != "new-res-1" {
		t.Fatalf("resourceIds = %v, want [new-res-1]", imported.ResourceIDs)
	}
	docStr := string(p.Document)
	if strings.Contains(docStr, "old-img-1") || strings.Contains(docStr, "old-folder") {
		t.Fatalf("stale references leaked into imported document: %s", docStr)
	}
	if !strings.Contains(docStr, "resource:new-res-1") || !strings.Contains(docStr, "/api/resources/new-res-1/file") {
		t.Fatalf("remapped references missing in document: %s", docStr)
	}
	if !strings.Contains(docStr, `"revision":0`) {
		t.Fatalf("expected revision=0 for new imported canvas, got: %s", docStr)
	}
}

func TestImportProjectArchiveRejectsZipSlip(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("../evil.txt")
	if err != nil {
		t.Fatalf("create entry: %v", err)
	}
	_, _ = w.Write([]byte("boom"))
	_ = zw.Close()

	_, err = ImportProjectArchive(context.Background(), bytes.NewReader(buf.Bytes()), int64(buf.Len()), newFakeArchiveSink(), ArchiveImportOptions{})
	if err == nil {
		t.Fatal("expected zip-slip archive to be rejected")
	}
}
