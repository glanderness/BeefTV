package director

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestGenerateCloud3DPropSuccessAndBillingReceipt(t *testing.T) {
	t.Setenv("BEEFTV_CLOUD3D_FAST_POLL", "1")
	previewPNG := makeSamplePNG(64, 64)
	refPNG := makeSamplePNG(32, 32)
	fakeGLB := append([]byte("glTF"), []byte{2, 0, 0, 0, 12, 0, 0, 0}...)

	var polls atomic.Int32
	var seenModel, seenAuth, seenImageURI string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/3d/tasks":
			seenAuth = r.Header.Get("Authorization")
			if strings.TrimSpace(r.Header.Get("Idempotency-Key")) == "" {
				t.Fatalf("expected non-empty Idempotency-Key header")
			}
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			seenModel, _ = req["model"].(string)
			seenImageURI, _ = req["image_url"].(string)
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"task_id": "3d-task-001",
				"status":  "queued",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/3d/tasks/3d-task-001":
			if polls.Add(1) < 2 {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"task_id": "3d-task-001",
					"status":  "in_progress",
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"task_id":          "3d-task-001",
				"status":           "completed",
				"preview_url":      "/v1/3d/tasks/3d-task-001/content?format=preview",
				"credits_consumed": 18,
				"cost_cny":         2.16,
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/3d/tasks/3d-task-001/content":
			if r.URL.Query().Get("format") == "preview" {
				w.Header().Set("Content-Type", "image/png")
				_, _ = w.Write(previewPNG)
				return
			}
			w.Header().Set("Content-Type", "model/gltf-binary")
			_, _ = w.Write(fakeGLB)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store := &memResourceStore{files: map[string][]byte{"res-ref-1": refPNG}}
	rec := &Reconstructor{
		Resources: store,
		Credentials: fakeCloudCred{
			connected: true,
			baseURL:   srv.URL,
			apiKey:    "sk-test-hy3d",
		},
	}

	res, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID:          "u1",
		Prompt:          "yellow manhattan taxi prop",
		ImageResourceID: "res-ref-1",
		PropName:        "Yellow Taxi",
	})
	if err != nil {
		t.Fatalf("GenerateCloud3DProp failed: %v", err)
	}
	if seenModel != Cloud3DFlashModel {
		t.Fatalf("expected default model %q, got %q", Cloud3DFlashModel, seenModel)
	}
	if seenAuth != "Bearer sk-test-hy3d" {
		t.Fatalf("expected Bearer auth header, got %q", seenAuth)
	}
	if !strings.HasPrefix(seenImageURI, "data:image/png;base64,") {
		t.Fatalf("expected data URI from ImageResourceID, got %q", seenImageURI)
	}
	if res.CreditsConsumed != 18 || res.CostCNY != 2.16 {
		t.Fatalf("unexpected billing receipt: %+v", res)
	}
	if res.ResourceID == "" || res.PreviewResourceID == "" {
		t.Fatalf("expected saved glb and preview resource IDs: %+v", res)
	}
	if got := store.files[res.ResourceID]; !bytes.Equal(got, fakeGLB) {
		t.Fatalf("stored GLB bytes mismatch")
	}
}

func TestGenerateCloud3DPropValidationGuards(t *testing.T) {
	store := &memResourceStore{files: map[string][]byte{}}
	rec := &Reconstructor{
		Resources:   store,
		Credentials: fakeCloudCred{connected: true, baseURL: "https://beeftv.cn", apiKey: "sk-1"},
	}
	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID: "u1",
		Model:  "unknown-3d-model",
		Prompt: "crate",
	}); err == nil {
		t.Fatal("expected unsupported model error")
	}
	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID: "u1",
	}); err == nil {
		t.Fatal("expected missing prompt and image error")
	}
	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID:   "u1",
		ImageURL: "http://127.0.0.1/local.png",
	}); err == nil {
		t.Fatal("expected insecure HTTP imageUrl rejection")
	}
	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID: "u1",
		Model:  Cloud3DSeed3DModel,
		Prompt: "wooden dragon bust",
	}); err == nil || !strings.Contains(err.Error(), "仅支持参考图") {
		t.Fatalf("expected image-only rejection for Seed3D 3.0, got: %v", err)
	}
}

func TestGenerateCloud3DPropSeed3DAndTokenReceipt(t *testing.T) {
	t.Setenv("BEEFTV_CLOUD3D_FAST_POLL", "1")
	refPNG := makeSamplePNG(32, 32)
	fakeGLB := append([]byte("glTF"), []byte{2, 0, 0, 0, 16, 0, 0, 0}...)

	var seenPayload map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/3d/tasks":
			_ = json.NewDecoder(r.Body).Decode(&seenPayload)
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"task_id": "3d-seed3d-001",
				"status":  "queued",
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/3d/tasks/3d-seed3d-001":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"task_id":         "3d-seed3d-001",
				"status":          "completed",
				"geometry_tokens": 34000,
				"texture_tokens":  24000,
				"total_tokens":    58000,
				"cost_cny":        4.64,
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/3d/tasks/3d-seed3d-001/content":
			w.Header().Set("Content-Type", "model/gltf-binary")
			_, _ = w.Write(fakeGLB)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store := &memResourceStore{files: map[string][]byte{"res-ref-dragon": refPNG}}
	rec := &Reconstructor{
		Resources: store,
		Credentials: fakeCloudCred{
			connected: true,
			baseURL:   srv.URL,
			apiKey:    "sk-test-seed3d",
		},
	}

	enablePBR := true
	res, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID:            "u1",
		Model:             Cloud3DSeed3DModel,
		ImageResourceID:   "res-ref-dragon",
		PropName:          "Dragon Bust",
		GeometryQuality:   "high",
		EnablePBR:         &enablePBR,
		TextureResolution: "4k",
	})
	if err != nil {
		t.Fatalf("GenerateCloud3DProp(Seed3D) failed: %v", err)
	}
	if seenPayload["model"] != Cloud3DSeed3DModel || seenPayload["geometry_quality"] != "high" || seenPayload["file_format"] != "glb" || seenPayload["texture_resolution"] != "4k" || seenPayload["enable_pbr"] != true {
		t.Fatalf("unexpected Seed3D submit payload: %+v", seenPayload)
	}
	if _, hasPrompt := seenPayload["prompt"]; hasPrompt {
		t.Fatalf("Seed3D payload must not forward prompt: %+v", seenPayload)
	}
	if res.GeometryTokens != 34000 || res.TextureTokens != 24000 || res.TotalTokens != 58000 || res.CostCNY != 4.64 {
		t.Fatalf("unexpected Seed3D token receipt: %+v", res)
	}

	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID:          "u1",
		Model:           Cloud3DSeed3DModel,
		ImageResourceID: "res-ref-dragon",
		GeometryQuality: "med",
	}); err == nil {
		t.Fatalf("expected error for invalid geometry_quality")
	}

	if _, err := rec.GenerateCloud3DProp(context.Background(), GenerateCloud3DPropRequest{
		UserID:            "u1",
		Model:             Cloud3DSeed3DModel,
		ImageResourceID:   "res-ref-dragon",
		GeometryQuality:   "low",
		EnablePBR:         &enablePBR,
		TextureResolution: "2k",
	}); err == nil {
		t.Fatalf("expected error for invalid texture_resolution 2k")
	}
}
