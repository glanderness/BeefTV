package operations

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"slices"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
)

type reviewDomain struct {
	*mediaDomain
	calls int
	part  MediaPart
	parts []MediaReviewPart
}

func (d *reviewDomain) ReviewMedia(_ context.Context, parts []MediaReviewPart, q string) (MediaReviewObservation, error) {
	d.calls++
	d.parts = append([]MediaReviewPart(nil), parts...)
	if len(parts) > 0 {
		d.part = parts[0].Part
	}
	return MediaReviewObservation{Model: "fixture", RequestID: "request", Text: q}, nil
}

func TestMediaReviewUsesOwnedVersionedClipAndDoesNotExposeBytes(t *testing.T) {
	data := nativeMediaFixture(t, true, false)
	sum := sha256.Sum256(data)
	d := &reviewDomain{mediaDomain: &mediaDomain{owner: "owner", data: data}}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}
	args := mediaReviewArgs{CanvasID: "canvas", NodeID: "node", ExpectedVersion: hex.EncodeToString(sum[:]), StartMs: 200, EndMs: 1200, Question: "观察动作和声音"}
	call := func(a mediaReviewArgs) (any, error) { b, _ := json.Marshal(a); return runMediaReview(ctx, b) }
	result, err := call(args)
	if err != nil {
		t.Fatal(err)
	}
	if d.calls != 1 || d.part.Source.StartMs != 200 || d.part.Source.EndMs != 1200 || d.part.MimeType != "video/mp4" {
		t.Fatalf("wrong bounded source: %+v", d.part.Source)
	}
	bytes, err := base64.StdEncoding.DecodeString(d.part.Data)
	if err != nil || len(bytes) == 0 {
		t.Fatal("missing actual media")
	}
	hash := sha256.Sum256(bytes)
	if hex.EncodeToString(hash[:]) != d.part.SHA256 {
		t.Fatal("wrong wire hash")
	}
	raw, _ := json.Marshal(result)
	if strings.Contains(string(raw), d.part.Data) {
		t.Fatal("native bytes leaked into model observation")
	}
	if note, _ := result.(map[string]any)["note"].(string); !strings.Contains(note, "mode=audio") {
		t.Fatalf("expected video+audio review note to discourage duplicate mode=audio call, got %q", note)
	}
	for _, change := range []func(*mediaReviewArgs){func(a *mediaReviewArgs) { a.CanvasID = "foreign" }, func(a *mediaReviewArgs) { a.ExpectedVersion = "stale" }, func(a *mediaReviewArgs) { a.EndMs = 20000 }, func(a *mediaReviewArgs) { a.Question = "" }} {
		bad := args
		change(&bad)
		if _, err := call(bad); err == nil {
			t.Fatal("invalid review accepted")
		}
		if d.calls != 1 {
			t.Fatal("invalid reference incurred inference")
		}
	}
	r := NewRegistry(nil, nil)
	registerMediaOps(r)
	desc, _ := r.Descriptor("media.review")
	if !desc.ReadOnly || desc.Replay != "unsafe" {
		t.Fatal("paid read must not replay automatically")
	}
}

func TestMediaReviewDiscoversOptionalResourceID(t *testing.T) {
	r := NewRegistry(nil, nil)
	registerMediaOps(r)
	desc, _ := r.Descriptor("media.review")
	var schema struct {
		Properties map[string]struct {
			Type string `json:"type"`
		} `json:"properties"`
		Required []string `json:"required"`
	}
	if err := json.Unmarshal(desc.Params, &schema); err != nil {
		t.Fatal(err)
	}
	if schema.Properties["resourceId"].Type != "string" || slices.Contains(schema.Required, "resourceId") {
		t.Fatal("review discovery must accept resourceId without requiring it for single-resource targets")
	}
}

func TestMediaReviewSelectsReferencedResourceBeforeInference(t *testing.T) {
	data := nativeMediaFixture(t, true, false)
	sum := sha256.Sum256(data)
	for _, target := range []string{"nodeId", "assetId"} {
		for _, mode := range []string{"video", "audio"} {
			for _, test := range []struct {
				name, resourceID, reason string
			}{
				{"selected", "resource", ""},
				{"missing", "", "media_resource_required"},
				{"unreferenced", "unreferenced", "media_not_referenced"},
				{"referenced-but-unowned", "other", "foreign_resource"},
			} {
				t.Run(target+"/"+mode+"/"+test.name, func(t *testing.T) {
					d := &reviewDomain{mediaDomain: &mediaDomain{owner: "owner", data: data,
						document:     json.RawMessage(`{"nodes":[{"id":"node","metadata":{"resourceId":"resource","poster":{"resourceId":"other"}}}]}`),
						assetPayload: `{"resourceId":"resource","poster":{"resourceId":"other"}}`,
					}}
					args := map[string]any{"canvasId": "canvas", "expectedVersion": hex.EncodeToString(sum[:]),
						"startMs": 200, "endMs": 1200, "mode": mode, "question": "观察片段"}
					args[target] = map[string]string{"nodeId": "node", "assetId": "asset"}[target]
					if test.resourceID != "" {
						args["resourceId"] = test.resourceID
					}
					raw, _ := json.Marshal(args)
					result, err := runMediaReview(&Context{Context: context.Background(), UserID: "owner", Domain: d}, raw)
					if test.reason != "" {
						if err == nil || AsError(err).Reason != test.reason || result != nil {
							t.Fatalf("expected %s, got result=%+v error=%v", test.reason, result, err)
						}
						if d.calls != 0 || d.opens != 0 {
							t.Fatalf("rejected resource reached media read/inference: opens=%d calls=%d", d.opens, d.calls)
						}
						return
					}
					if err != nil {
						t.Fatal(err)
					}
					mime := map[string]string{"video": "video/mp4", "audio": "audio/wav"}[mode]
					if d.calls != 1 || d.opens != 1 || d.part.Source.ResourceID != "resource" || d.part.MimeType != mime {
						t.Fatalf("selected resource did not reach one review: opens=%d calls=%d source=%+v mime=%s", d.opens, d.calls, d.part.Source, d.part.MimeType)
					}
					if source := result.(map[string]any)["source"].(MediaSource); source != d.part.Source {
						t.Fatalf("review receipt lost selected source: %+v", source)
					}
				})
			}
		}
	}
}

func TestMediaReviewSupportsImageModeAndRejectsNonZeroRange(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 24, 24))); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(encoded.Bytes())
	d := &reviewDomain{mediaDomain: &mediaDomain{owner: "owner", data: encoded.Bytes(), mimeType: "image/png"}}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}

	raw, _ := json.Marshal(mediaReviewArgs{
		CanvasID: "canvas", NodeID: "node", ExpectedVersion: hex.EncodeToString(sum[:]),
		StartMs: 0, EndMs: 0, Mode: "image", Question: "观察画面人物",
	})
	res, err := runMediaReview(ctx, raw)
	if err != nil {
		t.Fatalf("image review failed: %v", err)
	}
	if d.calls != 1 || d.part.MimeType != "image/png" {
		t.Fatalf("unexpected image review part: calls=%d mime=%q", d.calls, d.part.MimeType)
	}
	if note, _ := res.(map[string]any)["note"].(string); !strings.Contains(note, "图片") {
		t.Fatalf("expected image review note, got %q", note)
	}

	badRange, _ := json.Marshal(mediaReviewArgs{
		CanvasID: "canvas", NodeID: "node", ExpectedVersion: hex.EncodeToString(sum[:]),
		StartMs: 0, EndMs: 1000, Mode: "image", Question: "观察画面",
	})
	if _, err := runMediaReview(ctx, badRange); AsError(err) == nil || AsError(err).Reason != "invalid_media_review" {
		t.Fatalf("non-zero image review range must fail, got %v", err)
	}
}

type reviewAvailabilityDomain struct {
	*mediaDomain
	avail MediaReviewAvailability
}

func (d *reviewAvailabilityDomain) MediaReviewAvailability(context.Context) MediaReviewAvailability {
	return d.avail
}

func TestMediaOverviewReportsReviewAvailability(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	rawParams, _ := json.Marshal(mediaArgs{CanvasID: "canvas", NodeID: "node"})

	configured := &reviewAvailabilityDomain{
		mediaDomain: &mediaDomain{owner: "owner", data: encoded.Bytes(), mimeType: "image/png"},
		avail:       MediaReviewAvailability{Available: true, Model: "qwen3.8-omni-flash"},
	}
	res, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: configured}, "media.overview", rawParams)
	if err != nil {
		t.Fatalf("overview configured failed: %v", err)
	}
	out := res.(MediaResult)
	if out.MediaReviewAvailable == nil || !*out.MediaReviewAvailable || out.MediaReviewModel != "qwen3.8-omni-flash" || out.MediaReviewHint != "" {
		t.Fatalf("unexpected configured availability: avail=%v model=%q hint=%q", out.MediaReviewAvailable, out.MediaReviewModel, out.MediaReviewHint)
	}

	unconfigured := &reviewAvailabilityDomain{
		mediaDomain: &mediaDomain{owner: "owner", data: encoded.Bytes(), mimeType: "image/png"},
		avail:       MediaReviewAvailability{Available: false, Reason: "model_not_configured"},
	}
	res2, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: unconfigured}, "media.overview", rawParams)
	if err != nil {
		t.Fatalf("overview unconfigured failed: %v", err)
	}
	out2 := res2.(MediaResult)
	if out2.MediaReviewAvailable == nil || *out2.MediaReviewAvailable || out2.MediaReviewModel != "" || !strings.Contains(out2.MediaReviewHint, "mediaReviewModel") {
		t.Fatalf("unexpected unconfigured availability: avail=%v model=%q hint=%q", out2.MediaReviewAvailable, out2.MediaReviewModel, out2.MediaReviewHint)
	}
}

type multiResourceFixture struct {
	data     []byte
	mimeType string
}

type multiResourceReviewDomain struct {
	*reviewDomain
	resources map[string]multiResourceFixture
}

func (d *multiResourceReviewDomain) OwnedReadyResource(user, id string) (*model.Resource, error) {
	if user != d.owner {
		return nil, PermissionDenied("foreign_resource", "foreign")
	}
	res, ok := d.resources[id]
	if !ok {
		return nil, PermissionDenied("foreign_resource", "foreign")
	}
	return &model.Resource{ID: id, MimeType: res.mimeType, Size: int64(len(res.data))}, nil
}

func (d *multiResourceReviewDomain) OpenMediaResource(_ context.Context, user, id string) (io.ReadCloser, error) {
	if _, err := d.OwnedReadyResource(user, id); err != nil {
		return nil, err
	}
	d.opens++
	return io.NopCloser(bytes.NewReader(d.resources[id].data)), nil
}

func TestMediaReviewCompareWithVideoImageAndPairwiseValidation(t *testing.T) {
	vid1 := nativeMediaFixture(t, true, false)
	vid2 := nativeMediaFixture(t, true, false)
	var imgBuf bytes.Buffer
	if err := png.Encode(&imgBuf, image.NewRGBA(image.Rect(0, 0, 24, 24))); err != nil {
		t.Fatal(err)
	}
	imgBytes := imgBuf.Bytes()

	sumVid1 := sha256.Sum256(vid1)
	sumVid2 := sha256.Sum256(vid2)
	sumImg := sha256.Sum256(imgBytes)

	d := &multiResourceReviewDomain{
		reviewDomain: &reviewDomain{mediaDomain: &mediaDomain{
			owner: "owner",
			document: json.RawMessage(`{"nodes":[
				{"id":"shot-new","metadata":{"resourceId":"res-vid-1"}},
				{"id":"shot-old","metadata":{"resourceId":"res-vid-2"}},
				{"id":"hero-card","metadata":{"resourceId":"res-img-1"}}
			]}`),
		}},
		resources: map[string]multiResourceFixture{
			"res-vid-1": {data: vid1, mimeType: "video/mp4"},
			"res-vid-2": {data: vid2, mimeType: "video/mp4"},
			"res-img-1": {data: imgBytes, mimeType: "image/png"},
		},
	}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}

	// 1. Video + character reference image + previous version video (max 2 compareWith items).
	raw, _ := json.Marshal(mediaReviewArgs{
		CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
		StartMs: 0, EndMs: 1200, Mode: "video", Label: "镜头2-新版",
		CompareWith: []mediaReviewCompareArgs{
			{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image", Label: "主角定妆图"},
			{NodeID: "shot-old", ExpectedVersion: hex.EncodeToString(sumVid2[:]), Mode: "video", StartMs: 100, EndMs: 1100, Label: "镜头2-旧版"},
		},
		Question: "对比新版镜头与定妆图一致性，并与旧版比较哪个更稳定",
	})
	res, err := runMediaReview(ctx, raw)
	if err != nil {
		t.Fatalf("compareWith review failed: %v", err)
	}
	if d.calls != 1 || len(d.parts) != 3 {
		t.Fatalf("expected 1 review call with 3 parts, got calls=%d parts=%d", d.calls, len(d.parts))
	}
	if d.parts[0].Label != "镜头2-新版" || d.parts[0].Part.MimeType != "video/mp4" {
		t.Fatalf("unexpected primary part: %+v", d.parts[0])
	}
	if d.parts[1].Label != "主角定妆图" || d.parts[1].Part.MimeType != "image/png" {
		t.Fatalf("unexpected compare[0] part: %+v", d.parts[1])
	}
	if d.parts[2].Label != "镜头2-旧版" || d.parts[2].Part.MimeType != "video/mp4" || d.parts[2].Part.Source.StartMs != 100 || d.parts[2].Part.Source.EndMs != 1100 {
		t.Fatalf("unexpected compare[1] part: %+v", d.parts[2])
	}
	resMap := res.(map[string]any)
	compared := resMap["comparedSources"].([]mediaReviewComparedReceipt)
	if len(compared) != 2 || compared[0].Source.ResourceID != "res-img-1" || compared[1].Source.ResourceID != "res-vid-2" {
		t.Fatalf("unexpected comparedSources receipt: %+v", compared)
	}
	rawJSON, _ := json.Marshal(resMap)
	if strings.Contains(string(rawJSON), d.parts[1].Part.Data) || strings.Contains(string(rawJSON), d.parts[2].Part.Data) {
		t.Fatal("compareWith media bytes leaked into result payload")
	}

	// 2. Validation rejections happen before any upstream review call.
	callsBefore := d.calls
	badCases := []struct {
		name string
		args mediaReviewArgs
	}{
		{
			name: "more-than-2-compareWith",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image"},
					{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image"},
					{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image"},
				},
			},
		},
		{
			name: "compareWith-image-nonzero-range",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image", StartMs: 0, EndMs: 500},
				},
			},
		},
		{
			name: "compareWith-video-over-15s",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{NodeID: "shot-old", ExpectedVersion: hex.EncodeToString(sumVid2[:]), Mode: "video", StartMs: 0, EndMs: 16000},
				},
			},
		},
		{
			name: "compareWith-stale-version",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{NodeID: "hero-card", ExpectedVersion: "stale-version", Mode: "image"},
				},
			},
		},
		{
			name: "compareWith-foreign-resource",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{ResourceID: "foreign-res", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image"},
				},
			},
		},
		{
			name: "compareWith-label-too-long",
			args: mediaReviewArgs{
				CanvasID: "canvas", NodeID: "shot-new", ExpectedVersion: hex.EncodeToString(sumVid1[:]),
				StartMs: 0, EndMs: 1000, Mode: "video", Question: "对比",
				CompareWith: []mediaReviewCompareArgs{
					{NodeID: "hero-card", ExpectedVersion: hex.EncodeToString(sumImg[:]), Mode: "image", Label: strings.Repeat("长", 65)},
				},
			},
		},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			b, _ := json.Marshal(tc.args)
			if _, err := runMediaReview(ctx, b); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
			if d.calls != callsBefore {
				t.Fatalf("%s unexpectedly invoked ReviewMedia", tc.name)
			}
		})
	}
}

func TestMediaReviewAllowsOmittedExpectedVersion(t *testing.T) {
	videoData := nativeMediaFixture(t, true, false)
	var imgBuf bytes.Buffer
	if err := png.Encode(&imgBuf, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	imgData := imgBuf.Bytes()
	doc := json.RawMessage(`{"nodes":[
		{"id":"shot-new","metadata":{"resourceId":"res-vid"}},
		{"id":"hero-card","metadata":{"resourceId":"res-img"}}
	]}`)
	d := &multiResourceReviewDomain{
		reviewDomain: &reviewDomain{mediaDomain: &mediaDomain{
			owner:    "owner",
			document: doc,
		}},
		resources: map[string]multiResourceFixture{
			"res-vid": {data: videoData, mimeType: "video/mp4"},
			"res-img": {data: imgData, mimeType: "image/png"},
		},
	}
	raw := json.RawMessage(`{"canvasId":"canvas","nodeId":"shot-new","startMs":0,"endMs":1000,"mode":"video","question":"对比主角","compareWith":[{"nodeId":"hero-card","mode":"image"}]}`)
	result, err := runMediaReview(&Context{Context: context.Background(), UserID: "owner", Domain: d}, raw)
	if err != nil {
		t.Fatalf("omitting expectedVersion on media.review should succeed, got %v", err)
	}
	if d.calls != 1 {
		t.Fatalf("expected 1 review call, got %d", d.calls)
	}
	resMap := result.(map[string]any)
	src := resMap["source"].(MediaSource)
	sumVid := sha256.Sum256(videoData)
	if src.Version != hex.EncodeToString(sumVid[:]) {
		t.Fatalf("unexpected primary version: %s", src.Version)
	}
	compared := resMap["comparedSources"].([]mediaReviewComparedReceipt)
	sumImg := sha256.Sum256(imgData)
	if len(compared) != 1 || compared[0].Source.Version != hex.EncodeToString(sumImg[:]) {
		t.Fatalf("unexpected comparedSources: %+v", compared)
	}
}
