package generation

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
)

func encodeSolidTestPNG(t *testing.T, w, h int, c color.NRGBA) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return DataURL("image/png", buf.Bytes())
}

func decodeTestPNG(t *testing.T, dataURL string) *image.NRGBA {
	t.Helper()
	_, payload, ok := strings.Cut(dataURL, ",")
	if !ok {
		t.Fatalf("invalid data URL prefix")
	}
	raw, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		t.Fatalf("decode base64: %v", err)
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("decode png: %v", err)
	}
	out := image.NewNRGBA(img.Bounds())
	for y := img.Bounds().Min.Y; y < img.Bounds().Max.Y; y++ {
		for x := img.Bounds().Min.X; x < img.Bounds().Max.X; x++ {
			out.Set(x, y, img.At(x, y))
		}
	}
	return out
}

func TestSynthesizeRegionMaskImageFeatherAndLockedBorder(t *testing.T) {
	feather := 8.0
	mask := synthesizeRegionMaskImage(image.Rect(0, 0, 100, 100), maskRegionSpec{
		X: 0.2, Y: 0.2, Width: 0.4, Height: 0.4, FeatherPx: &feather,
	})
	// Core interior pixel [20..60, 20..60] must be fully editable (alpha=0).
	if a := mask.NRGBAAt(40, 40).A; a != 0 {
		t.Fatalf("expected interior alpha=0, got %d", a)
	}
	// Transition pixel 4px outside box must be smoothly feathered (0 < alpha < 255).
	if a := mask.NRGBAAt(16, 40).A; a == 0 || a == 255 {
		t.Fatalf("expected feathered transition alpha in (0,255), got %d", a)
	}
	// Pixel far outside core + feather must be strictly locked (alpha=255).
	if a := mask.NRGBAAt(5, 5).A; a != 255 {
		t.Fatalf("expected unmasked pixel alpha=255, got %d", a)
	}
	if a := mask.NRGBAAt(95, 95).A; a != 255 {
		t.Fatalf("expected unmasked corner alpha=255, got %d", a)
	}
}

func TestExecuteMaskRegionLocalCompositePreservesUnmaskedPixelsBitExact(t *testing.T) {
	origColor := color.NRGBA{R: 200, G: 40, B: 60, A: 255}
	editColor := color.NRGBA{R: 30, G: 210, B: 80, A: 255}
	srcURL := encodeSolidTestPNG(t, 80, 80, origColor)
	editedURL := encodeSolidTestPNG(t, 80, 80, editColor)

	var seenPrompt string
	var seenHasMask bool
	var seenRefImage *image.NRGBA

	input := Input{
		Mode:            "image",
		Prompt:          "把中心块改成绿色",
		Config:          Config{Model: "nano-banana-3"},
		ReferenceImages: []Media{{DataURL: srcURL, MimeType: "image/png", Name: "src.png"}},
		Metadata: map[string]any{
			"maskRegion":   map[string]any{"x": 0.25, "y": 0.25, "width": 0.5, "height": 0.5, "featherPx": 4.0},
			"maskEditMode": "local-composite",
		},
	}

	res, err := prepareMaskRegionExecution(context.Background(), input, func(_ context.Context, inner Input) (map[string]any, error) {
		seenPrompt = inner.Prompt
		seenHasMask = inner.Mask != nil
		if len(inner.ReferenceImages) == 1 {
			seenRefImage = decodeTestPNG(t, inner.ReferenceImages[0].DataURL)
		}
		if inner.Metadata["maskRegion"] != nil || inner.Metadata["maskEditMode"] != nil {
			t.Fatalf("inner metadata leaked internal mask keys: %#v", inner.Metadata)
		}
		return map[string]any{
			"images": []map[string]string{{"dataUrl": editedURL}},
		}, nil
	})
	if err != nil {
		t.Fatalf("prepareMaskRegionExecution failed: %v", err)
	}
	if seenHasMask {
		t.Fatalf("local-composite must not forward raw mask to upstream")
	}
	if !strings.Contains(seenPrompt, "红色半透明标记") {
		t.Fatalf("expected red overlay prompt prefix, got %q", seenPrompt)
	}
	if seenRefImage == nil {
		t.Fatalf("expected marked reference image to be sent upstream")
	}
	// Center pixel of marked reference should be red-tinted; corner must stay original.
	if seenRefImage.NRGBAAt(2, 2) != origColor {
		t.Fatalf("expected unmasked reference corner untouched, got %+v", seenRefImage.NRGBAAt(2, 2))
	}
	if seenRefImage.NRGBAAt(40, 40) == origColor {
		t.Fatalf("expected masked center to receive red overlay tint")
	}
	images, ok := res["images"].([]map[string]string)
	if !ok || len(images) != 1 {
		t.Fatalf("unexpected images result: %#v", res["images"])
	}
	finalImg := decodeTestPNG(t, images[0]["dataUrl"])
	// Pixels strictly outside box + 4px feather must remain 100% bit-exact original.
	for _, pt := range [][2]int{{0, 0}, {5, 5}, {75, 75}, {10, 40}, {70, 40}} {
		if got := finalImg.NRGBAAt(pt[0], pt[1]); got != origColor {
			t.Fatalf("unmasked pixel (%d,%d) drifted: got %+v, want %+v", pt[0], pt[1], got, origColor)
		}
	}
	// Core interior pixel must adopt edited color.
	if got := finalImg.NRGBAAt(40, 40); got != editColor {
		t.Fatalf("masked interior pixel (40,40): got %+v, want %+v", got, editColor)
	}
}

func TestExecuteMaskRegionProviderMaskRoutesNativeMask(t *testing.T) {
	srcURL := encodeSolidTestPNG(t, 60, 60, color.NRGBA{R: 120, G: 120, B: 120, A: 255})
	input := Input{
		Mode:            "image",
		Prompt:          "把招牌改成霓虹灯",
		Config:          Config{Model: "gpt-image-2.6"},
		ReferenceImages: []Media{{DataURL: srcURL, MimeType: "image/png", Name: "src.png"}},
		ImageCapability: &modelcatalog.ImageCapabilityConfig{
			References: modelcatalog.ImageReferenceConfig{MaxImages: 16, MaskSupported: true},
		},
		Metadata: map[string]any{
			"maskRegion": map[string]any{"x": 0.1, "y": 0.1, "width": 0.5, "height": 0.3, "featherPx": 0.0},
		},
	}

	var captured Input
	_, err := prepareMaskRegionExecution(context.Background(), input, func(_ context.Context, inner Input) (map[string]any, error) {
		captured = inner
		return map[string]any{"images": []map[string]string{{"dataUrl": srcURL}}}, nil
	})
	if err != nil {
		t.Fatalf("provider-mask execution failed: %v", err)
	}
	if captured.Mask == nil || captured.Mask.DataURL == "" {
		t.Fatalf("expected synthesized native mask attached for maskSupported=true model")
	}
	if !strings.HasPrefix(captured.Prompt, nativeMaskRegionPromptPrefix) {
		t.Fatalf("expected native mask prompt prefix, got %q", captured.Prompt)
	}
	if captured.Metadata["maskEditMode"] != nil || captured.Metadata["maskRegion"] != nil {
		t.Fatalf("expected mask metadata cleaned on provider-mask dispatch, got %#v", captured.Metadata)
	}
	maskImg := decodeTestPNG(t, captured.Mask.DataURL)
	if maskImg.Bounds().Dx() != 60 || maskImg.Bounds().Dy() != 60 {
		t.Fatalf("unexpected mask dimensions: %v", maskImg.Bounds())
	}
	if maskImg.NRGBAAt(15, 12).A != 0 || maskImg.NRGBAAt(55, 55).A != 255 {
		t.Fatalf("unexpected native mask alphas: inside=%d outside=%d", maskImg.NRGBAAt(15, 12).A, maskImg.NRGBAAt(55, 55).A)
	}
}

func TestPrepareLocalMaskTaskCompletionSupportsMaskRegionRecovery(t *testing.T) {
	origColor := color.NRGBA{R: 10, G: 20, B: 220, A: 255}
	editColor := color.NRGBA{R: 250, G: 200, B: 10, A: 255}
	srcURL := encodeSolidTestPNG(t, 40, 40, origColor)
	editURL := encodeSolidTestPNG(t, 40, 40, editColor)

	inputJSON, _ := json.Marshal(Input{
		Mode:            "image",
		ReferenceImages: []Media{{DataURL: srcURL, MimeType: "image/png"}},
		Metadata: map[string]any{
			"maskEditMode": "local-composite",
			"maskRegion":   map[string]any{"x": 0.25, "y": 0.25, "width": 0.5, "height": 0.5, "featherPx": 0.0},
		},
	})
	rawResult, _ := json.Marshal(map[string]any{
		"images": []map[string]string{{"dataUrl": editURL}},
	})
	task := model.Task{ID: "t-recovery", Type: "canvas_image", UserID: "u1", ProjectID: "p1", InputJSON: string(inputJSON)}
	finalBytes, err := PrepareLocalMaskTaskCompletion(
		task,
		rawResult,
		func(s string) (string, error) { return s, nil },
		func(ctx context.Context, meta CallMeta) context.Context { return WithRuntime(ctx, Runtime{Call: meta}) },
		nil,
	)
	if err != nil {
		t.Fatalf("PrepareLocalMaskTaskCompletion failed: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(finalBytes, &out); err != nil {
		t.Fatalf("unmarshal output: %v", err)
	}
	if done, _ := out["localMaskComposited"].(bool); !done {
		t.Fatalf("expected localMaskComposited=true, got %#v", out)
	}
	images, _ := out["images"].([]any)
	imgMap, _ := images[0].(map[string]any)
	finalImg := decodeTestPNG(t, imgMap["dataUrl"].(string))
	if got := finalImg.NRGBAAt(2, 2); got != origColor {
		t.Fatalf("recovery drifted unmasked corner: got %+v want %+v", got, origColor)
	}
	if got := finalImg.NRGBAAt(20, 20); got != editColor {
		t.Fatalf("recovery missed masked interior: got %+v want %+v", got, editColor)
	}
}

func TestPrepareMaskRegionResumedProviderMaskSkipsSourceRead(t *testing.T) {
	ctx := WithRuntime(context.Background(), Runtime{Call: CallMeta{ProviderRequestID: "req-already-sent-123"}})
	input := Input{
		Mode:            "image",
		Prompt:          "把招牌改成霓虹灯",
		Config:          Config{Model: "gpt-image-2.6"},
		ReferenceImages: []Media{{StorageKey: "resource:deleted-missing", MimeType: "image/png"}},
		ImageCapability: &modelcatalog.ImageCapabilityConfig{
			References: modelcatalog.ImageReferenceConfig{MaxImages: 16, MaskSupported: true},
		},
		Metadata: map[string]any{
			"maskRegion": map[string]any{"x": 0.1, "y": 0.1, "width": 0.4, "height": 0.3},
		},
	}
	called := false
	res, err := prepareMaskRegionExecution(ctx, input, func(_ context.Context, inner Input) (map[string]any, error) {
		called = true
		if inner.Mask != nil {
			t.Fatalf("resumed provider-mask must not re-synthesize mask")
		}
		if inner.Metadata["maskRegion"] != nil {
			t.Fatalf("expected maskRegion stripped on resumed dispatch")
		}
		return map[string]any{"ok": true}, nil
	})
	if err != nil || !called || res["ok"] != true {
		t.Fatalf("resumed provider-mask should bypass source read and reach execute, err=%v called=%v", err, called)
	}
}

func TestAllowsEmptyGenerationPromptRejectsMaskRegion(t *testing.T) {
	input := Input{
		Mode:            "image",
		ReferenceImages: []Media{{StorageKey: "resource:img-1"}},
		ImageCapability: &modelcatalog.ImageCapabilityConfig{
			References: modelcatalog.ImageReferenceConfig{MaxImages: 1, PromptMaxChars: 0},
		},
		Metadata: map[string]any{
			"maskRegion": map[string]any{"x": 0.1, "y": 0.1, "width": 0.3, "height": 0.3},
		},
	}
	if allowsEmptyGenerationPrompt(input, false) {
		t.Fatalf("expected allowsEmptyGenerationPrompt=false when maskRegion is set")
	}
}
