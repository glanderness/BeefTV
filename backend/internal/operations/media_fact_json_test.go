package operations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseMediaFactIRJSONResilience(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		wantOK  bool
		wantAct string
	}{
		{
			name: "trailing commas and fenced markdown",
			raw: "以下是分析结果：\n```json\n" + `{
  "styleDNA": {"visualStyle": "cinematic",},
  "shots": [{"index": 1, "startSec": 0, "endSec": 3, "action": "runner sprints",},],
}` + "\n```\n补充说明：括号 {} 不应干扰提取。",
			wantOK:  true,
			wantAct: "runner sprints",
		},
		{
			name: "raw newline and tab inside string",
			raw: `{
  "styleDNA": {"visualStyle": "3D"},
  "shots": [{"index": 1, "startSec": 0, "endSec": 4, "action": "hero jumps
across	bridge"}]
}`,
			wantOK:  true,
			wantAct: "hero jumps\nacross\tbridge",
		},
		{
			name:   "prose braces after valid JSON",
			raw:    `Result: {"styleDNA":{"visualStyle":"live"},"shots":[{"index":1,"startSec":0,"endSec":2,"action":"wave"}]} (note: {not json})`,
			wantOK: true,
			wantAct: "wave",
		},
		{
			name:    "escaped backslash before closing quote",
			raw:     `{"styleDNA":{"visualStyle":"live"},"shots":[{"index":1,"startSec":0,"endSec":2,"action":"path C:\\"}]}`,
			wantOK:  true,
			wantAct: `path C:\`,
		},
		{
			name:   "empty object rejected",
			raw:    `{}`,
			wantOK: false,
		},
		{
			name:   "garbage text rejected",
			raw:    `Sorry, I cannot analyze this video.`,
			wantOK: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ir, err := parseMediaFactIRJSON(tc.raw, 5.0)
			if tc.wantOK {
				if err != nil {
					t.Fatalf("expected valid parse, got err=%v", err)
				}
				if len(ir.Shots) != 1 || ir.Shots[0].Action != tc.wantAct {
					t.Fatalf("unexpected shots: %+v", ir.Shots)
				}
			} else if err == nil {
				t.Fatalf("expected error for %q, got ir=%+v", tc.name, ir)
			} else if opErr := AsError(err); opErr == nil || opErr.Reason != "media_fact_ir_invalid_json" {
				t.Fatalf("expected media_fact_ir_invalid_json, got %v", err)
			}
		})
	}
}

type scriptedFactReviewer struct {
	*mediaDomain
	mu      sync.Mutex
	calls   int
	prompts []string
	handler func(call int, prompt string) (MediaReviewObservation, error)
}

func (d *scriptedFactReviewer) ReviewMedia(_ context.Context, _ []MediaReviewPart, q string) (MediaReviewObservation, error) {
	d.mu.Lock()
	d.calls++
	n := d.calls
	d.prompts = append(d.prompts, q)
	d.mu.Unlock()
	return d.handler(n, q)
}

func TestMediaAnalyzeFactsRetryAndPromptHint(t *testing.T) {
	origDelay := factIRChunkRetryDelay
	factIRChunkRetryDelay = time.Millisecond
	t.Cleanup(func() { factIRChunkRetryDelay = origDelay })

	data := nativeMediaFixture(t, true, false)
	sum := sha256.Sum256(data)
	validJSON := `{"styleDNA":{"visualStyle":"live"},"shots":[{"index":1,"startSec":0,"endSec":1.5,"action":"pan test","cameraMovement":"左摇（pan-left）"}]}`

	// 1) Invalid JSON on attempt 1 -> retries once with strict-JSON reminder and succeeds.
	d1 := &scriptedFactReviewer{
		mediaDomain: &mediaDomain{owner: "owner", data: data},
		handler: func(call int, _ string) (MediaReviewObservation, error) {
			if call == 1 {
				return MediaReviewObservation{Model: "m1", Text: "not json at all"}, nil
			}
			return MediaReviewObservation{Model: "m1", Text: validJSON}, nil
		},
	}
	rawArgs, _ := json.Marshal(mediaAnalyzeFactsArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: hex.EncodeToString(sum[:]),
	})
	resVal, err := runMediaAnalyzeFacts(&Context{Context: context.Background(), UserID: "owner", Domain: d1}, rawArgs)
	if err != nil {
		t.Fatalf("expected retry on invalid JSON to succeed, got %v", err)
	}
	if d1.calls != 2 {
		t.Fatalf("expected exactly 2 calls, got %d", d1.calls)
	}
	if !strings.Contains(d1.prompts[0], "pan-left") || !strings.Contains(d1.prompts[0], "背景整体向右移=镜头左摇") {
		t.Fatalf("expected direction calibration rules in prompt:\n%s", d1.prompts[0])
	}
	hintedPrompt := buildFactIRExtractionPrompt(5.0, 0, 5.0, true, nil, "整体偏向左摇/左移（pan-left）")
	if !strings.Contains(hintedPrompt, "本地像素位移方向参考") || !strings.Contains(hintedPrompt, "整体偏向左摇/左移（pan-left）") {
		t.Fatalf("expected motion hint line in prompt when summary is non-empty:\n%s", hintedPrompt)
	}
	if !strings.Contains(d1.prompts[1], "上一次回复未能解析为合法 JSON") {
		t.Fatalf("expected strict-JSON reminder on retry prompt:\n%s", d1.prompts[1])
	}
	res := resVal.(mediaAnalyzeFactsResult)
	if len(res.FactIR.Shots) != 1 {
		t.Fatalf("unexpected shots: %+v", res.FactIR.Shots)
	}

	// 2) Unbilled pre-inference upload failure retries once and succeeds.
	d2 := &scriptedFactReviewer{
		mediaDomain: &mediaDomain{owner: "owner", data: data},
		handler: func(call int, _ string) (MediaReviewObservation, error) {
			if call == 1 {
				return MediaReviewObservation{}, PreconditionFailed("media_review_upload_failed", "upload blip", nil)
			}
			return MediaReviewObservation{Model: "m1", Text: validJSON}, nil
		},
	}
	if _, err := runMediaAnalyzeFacts(&Context{Context: context.Background(), UserID: "owner", Domain: d2}, rawArgs); err != nil {
		t.Fatalf("expected retry on unbilled media_review_upload_failed to succeed, got %v", err)
	}
	if d2.calls != 2 {
		t.Fatalf("expected 2 calls for transient upload failure, got %d", d2.calls)
	}

	// 3) Invalid JSON retry is capped at 1 retry (2 consecutive failures -> error).
	d3 := &scriptedFactReviewer{
		mediaDomain: &mediaDomain{owner: "owner", data: data},
		handler: func(int, string) (MediaReviewObservation, error) {
			return MediaReviewObservation{Model: "m1", Text: "still broken"}, nil
		},
	}
	if _, err := runMediaAnalyzeFacts(&Context{Context: context.Background(), UserID: "owner", Domain: d3}, rawArgs); err == nil {
		t.Fatal("expected error after 2 consecutive invalid JSON responses")
	}
	if d3.calls != 2 {
		t.Fatalf("expected retry cap of 2 total calls, got %d", d3.calls)
	}

	// 4) Opaque/potentially billed media_review_failed & Unsupported fail immediately without retry.
	for _, tc := range []struct {
		name string
		err  error
	}{
		{"media_review_failed", PreconditionFailed("media_review_failed", "opaque failure", nil)},
		{"media_review_incomplete", PreconditionFailed("media_review_incomplete", "truncated", nil)},
		{"media_review_unavailable", Unsupported("media_review_unavailable", "no model")},
	} {
		d4 := &scriptedFactReviewer{
			mediaDomain: &mediaDomain{owner: "owner", data: data},
			handler: func(int, string) (MediaReviewObservation, error) {
				return MediaReviewObservation{}, tc.err
			},
		}
		if _, err := runMediaAnalyzeFacts(&Context{Context: context.Background(), UserID: "owner", Domain: d4}, rawArgs); err == nil {
			t.Fatalf("expected immediate failure on non-retryable %s", tc.name)
		}
		if d4.calls != 1 {
			t.Fatalf("expected zero retries on %s, got %d calls", tc.name, d4.calls)
		}
	}

	// 5) Out-of-range StartSec > chunkDurSec clamps StartSec without inverting [StartSec, EndSec].
	inv, err := parseMediaFactIRJSON(`{"styleDNA":{"visualStyle":"live"},"shots":[{"index":1,"startSec":12,"endSec":12,"action":"tail"}]}`, 5.0)
	if err != nil {
		t.Fatalf("unexpected parse error: %v", err)
	}
	if inv.Shots[0].StartSec > inv.Shots[0].EndSec {
		t.Fatalf("inverted shot bounds: %+v", inv.Shots[0])
	}
}
