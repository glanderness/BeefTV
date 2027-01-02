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
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/model"
)

type mediaDomain struct {
	unusedDomain
	data         []byte
	owner        string
	opens        int
	document     json.RawMessage
	assetPayload string
	mimeType     string
}

func (d *mediaDomain) UserCanvasProject(user, id string) (json.RawMessage, error) {
	if user != d.owner || id != "canvas" {
		return nil, PermissionDenied("foreign_canvas", "foreign")
	}
	if len(d.document) > 0 {
		return d.document, nil
	}
	return json.RawMessage(`{"nodes":[{"id":"node","metadata":{"resourceId":"resource"}}]}`), nil
}
func (d *mediaDomain) OwnedAsset(user, id string) (*model.Asset, error) {
	if user != d.owner || id != "asset" {
		return nil, PermissionDenied("foreign_asset", "foreign")
	}
	if d.assetPayload != "" {
		return &model.Asset{ID: id, PayloadJSON: d.assetPayload}, nil
	}
	return &model.Asset{ID: id, PayloadJSON: `{"resourceId":"resource"}`}, nil
}
func (d *mediaDomain) OwnedReadyResource(user, id string) (*model.Resource, error) {
	if user != d.owner || id != "resource" {
		return nil, PermissionDenied("foreign_resource", "foreign")
	}
	mimeType := d.mimeType
	if mimeType == "" {
		mimeType = "video/mp4"
	}
	return &model.Resource{ID: id, MimeType: mimeType, Size: int64(len(d.data))}, nil
}
func (d *mediaDomain) OpenMediaResource(_ context.Context, user, id string) (io.ReadCloser, error) {
	if _, err := d.OwnedReadyResource(user, id); err != nil {
		return nil, err
	}
	d.opens++
	return io.NopCloser(bytes.NewReader(d.data)), nil
}

func TestMediaScopeAndReferenceCannotBeWidened(t *testing.T) {
	d := &mediaDomain{owner: "owner"}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}
	for _, args := range []mediaArgs{
		{CanvasID: "foreign", NodeID: "node"}, {CanvasID: "canvas", NodeID: "missing"},
		{CanvasID: "canvas", NodeID: "node", ResourceID: "other"}, {CanvasID: "canvas", AssetID: "foreign"},
		{CanvasID: "canvas", NodeID: "node", AssetID: "asset"},
	} {
		if _, err := resolveMediaResource(ctx, args); err == nil {
			t.Fatalf("accepted %+v", args)
		}
	}
	if d.opens != 0 {
		t.Fatal("unauthorized targets opened bytes")
	}
	if _, err := runMedia(ctx, "media.overview", json.RawMessage(`{"canvasId":"canvas","nodeId":"node","path":"/etc/passwd"}`)); err == nil {
		t.Fatal("accepted model filesystem path")
	}
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", ResourceID: "resource"}); err != nil || id != "resource" {
		t.Fatalf("expected direct owned resourceId to resolve, got id=%q err=%v", id, err)
	}
	if _, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "foreign", ResourceID: "resource"}); err == nil {
		t.Fatal("accepted resourceId with foreign canvas")
	}
}

func TestMediaResourceLocatorsUseStrictOwnedReferences(t *testing.T) {
	for _, raw := range []string{
		`{"metadata":{"storageKey":"resource:resource"}}`,
		`{"metadata":{"content":"resource:resource"}}`,
		`{"data":{"storageKey":"resource:resource"}}`,
		`{"metadata":{"content":"/api/resources/resource/file"}}`,
		`{"metadata":{"content":"http://127.0.0.1:8080/api/resources/resource/file?download=1#preview"}}`,
		`{"metadata":{"content":"wails://wails.localhost/api/resources/resource/file"}}`,
	} {
		var target any
		_ = json.Unmarshal([]byte(raw), &target)
		ids := map[string]bool{}
		collectMediaResourceIDs(target, ids)
		if len(ids) != 1 || !ids["resource"] {
			t.Fatalf("missed %s: %+v", raw, ids)
		}
	}
	for _, value := range []string{"https://example.com/resource:x", "/tmp/resource", "resource:", "resource:../secret", "resource:https://example.com/x", "resource:foreign?token=x", "reference resource:resource", "resource:resource/file"} {
		ids := map[string]bool{}
		collectMediaResourceIDs(map[string]any{"metadata": map[string]any{"storageKey": value, "content": value}}, ids)
		if len(ids) != 0 {
			t.Fatalf("accepted unsafe locator %q", value)
		}
	}
}

func TestResolveMediaResourceRegeneratedImageHistory(t *testing.T) {
	regenDoc := json.RawMessage(`{"nodes":[{"id":"node","type":"image","metadata":{
		"storageKey":"resource:resource",
		"content":"resource:resource",
		"imageHistory":[{"storageKey":"resource:old-res"},{"storageKey":"resource:resource"}]
	}}]}`)
	d := &mediaDomain{owner: "owner", document: regenDoc}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}

	id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "node"})
	if err != nil || id != "resource" {
		t.Fatalf("expected active regenerated resource, got id=%q err=%v", id, err)
	}
	if histID, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "node", ResourceID: "old-res"}); err != nil || histID != "old-res" {
		t.Fatalf("expected explicit historical resourceId to still resolve, got id=%q err=%v", histID, err)
	}
	if _, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "node", ResourceID: "foreign-res"}); err == nil {
		t.Fatal("accepted unreferenced resourceId on regenerated node")
	}

	ambiguousDoc := json.RawMessage(`{"nodes":[{"id":"node","type":"image","metadata":{"imageHistory":[{"storageKey":"resource:old-res"},{"storageKey":"resource:resource"}]}}]}`)
	ambiguousCtx := &Context{Context: context.Background(), UserID: "owner", Domain: &mediaDomain{owner: "owner", document: ambiguousDoc}}
	if _, err := resolveMediaResource(ambiguousCtx, mediaArgs{CanvasID: "canvas", NodeID: "node"}); err == nil {
		t.Fatal("resolved ambiguous multi-resource node without primary locator")
	} else if e := AsError(err); e == nil || e.Reason != "media_resource_required" {
		t.Fatalf("unexpected error reason: %v", err)
	}

	conflictingDoc := json.RawMessage(`{"nodes":[{"id":"node","type":"image","metadata":{"resourceId":"resource","storageKey":"resource:old-res","imageHistory":[{"storageKey":"resource:old-res"},{"storageKey":"resource:resource"}]}}]}`)
	conflictingCtx := &Context{Context: context.Background(), UserID: "owner", Domain: &mediaDomain{owner: "owner", document: conflictingDoc}}
	if _, err := resolveMediaResource(conflictingCtx, mediaArgs{CanvasID: "canvas", NodeID: "node"}); err == nil {
		t.Fatal("resolved conflicting top-level primary locators")
	}
}

func TestNativeImageURLLocatorsPreserveContentAndOwnership(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 32, 24))); err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{
		owner: "owner", data: encoded.Bytes(), mimeType: "image/png",
		document:     json.RawMessage(`{"nodes":[{"id":"node","type":"image","metadata":{"content":"/api/resources/resource/file","assetId":"asset"}}]}`),
		assetPayload: `{"data":{"content":"/api/resources/resource/file"}}`,
	}
	for _, target := range []mediaArgs{
		{CanvasID: "canvas", NodeID: "node"},
		{CanvasID: "canvas", NodeID: "node", ResourceID: "resource"},
		{CanvasID: "canvas", AssetID: "asset"},
	} {
		overview, err := mediaTestCall(t, d, "media.overview", target)
		if err != nil {
			t.Fatalf("overview %+v: %v", target, err)
		}
		target.ExpectedVersion, target.Mode = overview.Source.Version, "frames"
		inspected, err := mediaTestCall(t, d, "media.inspect", target)
		if err != nil {
			t.Fatalf("inspect %+v: %v", target, err)
		}
		for _, result := range []MediaResult{overview, inspected} {
			if result.Source.ResourceID != "resource" || result.Source.Version == "" || len(result.Content) != 1 {
				t.Fatalf("missing image evidence: %+v", result)
			}
			part := result.Content[0]
			data, err := base64.StdEncoding.DecodeString(part.Data)
			if err != nil || part.Type != "image" || part.MimeType != "image/png" || !bytes.Equal(data, encoded.Bytes()) {
				t.Fatal("URL locator did not return actual image bytes")
			}
		}
	}
	opens := d.opens
	if _, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node", ResourceID: "foreign"}); AsError(err).Reason != "media_not_referenced" {
		t.Fatalf("unreferenced resource accepted: %v", err)
	}
	d.document = json.RawMessage(`{"nodes":[{"id":"node","metadata":{"content":"/api/resources/foreign/file"}}]}`)
	if _, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node"}); AsError(err).Reason != "foreign_resource" {
		t.Fatalf("foreign resource URL accepted: %v", err)
	}
	if d.opens != opens {
		t.Fatal("unauthorized URL reference opened media bytes")
	}
}

func TestNativeMediaNormalCanvasAndAssetLocators(t *testing.T) {
	data := nativeMediaFixture(t, true, false)
	for _, locator := range []string{"storageKey", "content"} {
		d := &mediaDomain{owner: "owner", data: data, document: json.RawMessage(`{"nodes":[{"id":"node","metadata":{"` + locator + `":"resource:resource"}}]}`), assetPayload: `{"data":{"storageKey":"resource:resource"}}`}
		for _, args := range []mediaArgs{{CanvasID: "canvas", NodeID: "node"}, {CanvasID: "canvas", AssetID: "asset"}} {
			overview, err := mediaTestCall(t, d, "media.overview", args)
			if err != nil {
				t.Fatalf("%s %+v %v", locator, args, err)
			}
			args.ExpectedVersion = overview.Source.Version
			args.Mode = "audio"
			args.EndMs = 1000
			result, err := mediaTestCall(t, d, "media.inspect", args)
			if err != nil || len(result.Content) != 1 {
				t.Fatalf("inspect %s %+v %v", locator, result, err)
			}
			args.ResourceID = "foreign"
			if _, err := mediaTestCall(t, d, "media.inspect", args); AsError(err).Reason != "media_not_referenced" {
				t.Fatalf("foreign accepted %v", err)
			}
		}
	}
}

func TestMediaMeasurementsKeepSourceTime(t *testing.T) {
	intervals, mean, peak := parseMediaChecks("black_start:1.25 black_end:1.75 black_duration:0.5\nmean_volume: -21.1 dB\nmax_volume: -13.7 dB", 3000)
	if len(intervals) != 1 || intervals[0].StartMs != 4250 || intervals[0].EndMs != 4750 || mean == nil || *mean != -21.1 || peak == nil || *peak != -13.7 {
		t.Fatalf("%+v %v %v", intervals, mean, peak)
	}
}

func TestNativeMediaSilenceIntervalsUseBoundedSourceTime(t *testing.T) {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Fatal("real ffmpeg required")
	}
	for _, test := range []struct {
		name, expression string
		expected         []MediaInterval
	}{
		{"multiple-leading-trailing", "if(between(t,0.5,1)+between(t,1.4,2)+between(t,2.3,2.9),0.3*sin(2*PI*440*t),0)", []MediaInterval{{200, 500}, {1000, 1400}, {2000, 2300}, {2900, 3300}}},
		{"all-silent", "0", []MediaInterval{{200, 3300}}},
		{"continuous-tone", "0.3*sin(2*PI*440*t)", nil},
		{"gap-under-minimum", "if(between(t,1,1.05),0,0.3*sin(2*PI*440*t))", nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			output := filepath.Join(t.TempDir(), "source.wav")
			cmd := exec.Command(bin, "-nostdin", "-v", "error", "-f", "lavfi", "-i", "aevalsrc='"+test.expression+"':s=24000:d=3.5", "-c:a", "pcm_s16le", output)
			if raw, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("fixture %v %s", err, raw)
			}
			data, err := os.ReadFile(output)
			if err != nil {
				t.Fatal(err)
			}
			d := &mediaDomain{owner: "owner", data: data, mimeType: "audio/wav"}
			args := mediaArgs{CanvasID: "canvas", NodeID: "node"}
			overview, err := mediaTestCall(t, d, "media.overview", args)
			if err != nil {
				t.Fatal(err)
			}
			args.ExpectedVersion = overview.Source.Version
			args.StartMs = 200
			args.EndMs = 3300
			check, err := mediaTestCall(t, d, "media.check", args)
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(check)
			var measured struct {
				SilenceIntervals []MediaInterval `json:"silenceIntervals"`
				SilenceDetection *struct {
					NoiseDB           float64 `json:"noiseDb"`
					MinimumDurationMs int64   `json:"minimumDurationMs"`
					TimestampKind     string  `json:"timestampKind"`
				} `json:"silenceDetection"`
			}
			if err := json.Unmarshal(raw, &measured); err != nil {
				t.Fatal(err)
			}
			if measured.SilenceDetection == nil || measured.SilenceDetection.NoiseDB != -35 || measured.SilenceDetection.MinimumDurationMs != 120 || measured.SilenceDetection.TimestampKind != "source_time" {
				t.Fatalf("missing fixed detection facts %s", raw)
			}
			if len(measured.SilenceIntervals) != len(test.expected) {
				t.Fatalf("intervals %+v want %+v", measured.SilenceIntervals, test.expected)
			}
			for i, interval := range measured.SilenceIntervals {
				want := test.expected[i]
				if interval.StartMs < 200 || interval.EndMs > 3300 || interval.StartMs < want.StartMs-3 || interval.StartMs > want.StartMs+3 || interval.EndMs < want.EndMs-3 || interval.EndMs > want.EndMs+3 {
					t.Fatalf("source interval %+v want %+v", interval, want)
				}
			}
			if check.MeanDB == nil && test.name != "all-silent" {
				t.Fatal("volume behavior lost")
			}
		})
	}
}

func TestMediaSilenceParserClosesAndClampsRequestedEdges(t *testing.T) {
	if got := parseMediaSilence("silence_start: -0.5", 0, 2000); len(got) != 1 || got[0] != (MediaInterval{0, 2000}) {
		t.Fatalf("negative decoder padding lost unclosed leading silence: %+v", got)
	}
	for _, test := range []struct {
		log      string
		expected []MediaInterval
	}{
		{"silence_start: 1.25", []MediaInterval{{4250, 5500}}},
		{"silence_end: 0.75", []MediaInterval{{3000, 3750}}},
		{"silence_end: 7.5e-1", []MediaInterval{{3000, 3750}}},
		{"silence_start: -0.5\nsilence_end: 5", []MediaInterval{{3000, 5500}}},
		{"silence_start: 3\nsilence_end: 4", nil},
		{"mean_volume: -21 dB", nil},
	} {
		got := parseMediaSilence(test.log, 3000, 5500)
		if len(got) != len(test.expected) {
			t.Fatalf("%q: %+v want %+v", test.log, got, test.expected)
		}
		for i := range got {
			if got[i] != test.expected[i] {
				t.Fatalf("%q: %+v want %+v", test.log, got, test.expected)
			}
		}
	}
}

func TestMediaRejectsPlaylistsBeforeDecoder(t *testing.T) {
	d := &mediaDomain{owner: "owner", data: []byte("#EXTM3U\nfile:///etc/passwd")}
	_, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, "media.overview", json.RawMessage(`{"canvasId":"canvas","nodeId":"node"}`))
	if e := AsError(err); e == nil || e.Reason != "media_format_unsupported" {
		t.Fatalf("error=%v", err)
	}
}

func nativeMediaFixture(t *testing.T, audio, black bool) []byte {
	t.Helper()
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg unavailable")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe unavailable")
	}
	path := filepath.Join(t.TempDir(), "fixture.mp4")
	args := []string{"-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=white:s=160x120:r=24:d=2"}
	if audio {
		args = append(args, "-f", "lavfi", "-i", "sine=frequency=1000:duration=2", "-c:a", "aac")
	}
	if black {
		args = append(args, "-vf", "drawbox=enable='between(t,0.5,1)':x=0:y=0:w=iw:h=ih:color=black:t=fill")
	}
	args = append(args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "2", "-y", path)
	if out, err := exec.Command(bin, args...).CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, out)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func mediaTestCall(t *testing.T, d *mediaDomain, op string, args mediaArgs) (MediaResult, error) {
	t.Helper()
	raw, _ := json.Marshal(args)
	value, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, op, raw)
	if err != nil {
		return MediaResult{}, err
	}
	return value.(MediaResult), nil
}

func TestNativeMediaReadCheckVersionAndBounds(t *testing.T) {
	d := &mediaDomain{owner: "owner", data: nativeMediaFixture(t, true, true)}
	args := mediaArgs{CanvasID: "canvas", NodeID: "node"}
	overview, err := mediaTestCall(t, d, "media.overview", args)
	if err != nil {
		t.Fatal(err)
	}
	if !overview.HasAudio || !overview.HasVideo || len(overview.Content) != 3 {
		t.Fatalf("overview=%+v", overview)
	}
	for _, part := range overview.Content {
		data, err := base64.StdEncoding.DecodeString(part.Data)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		if part.MimeType != "image/jpeg" || part.SHA256 != hex.EncodeToString(sum[:]) || !strings.HasPrefix(string(data), "\xff\xd8") || part.Source.TimestampKind != "requested_seek" {
			t.Fatal("invalid real image payload")
		}
	}
	args.ExpectedVersion = overview.Source.Version
	check, err := mediaTestCall(t, d, "media.check", args)
	if err != nil {
		t.Fatal(err)
	}
	if len(check.BlackIntervals) != 1 || check.BlackIntervals[0].StartMs < 450 || check.BlackIntervals[0].EndMs > 1100 || check.MeanDB == nil || *check.MeanDB > -10 || *check.MeanDB < -30 {
		t.Fatalf("check=%+v", check)
	}
	args.Mode = "audio"
	args.StartMs = 500
	args.EndMs = 1500
	audio, err := mediaTestCall(t, d, "media.inspect", args)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := base64.StdEncoding.DecodeString(audio.Content[0].Data)
	if string(data[:4]) != "RIFF" || audio.Content[0].MimeType != "audio/wav" || audio.Content[0].Source.StartMs != 500 {
		t.Fatal("audio did not retain real bytes/source interval")
	}
	args.Mode = "video"
	video, err := mediaTestCall(t, d, "media.inspect", args)
	if err != nil {
		t.Fatal(err)
	}
	data, _ = base64.StdEncoding.DecodeString(video.Content[0].Data)
	if len(data) < 12 || string(data[4:8]) != "ftyp" || video.Content[0].MimeType != "video/mp4" {
		t.Fatal("video did not retain real MP4 payload")
	}
	args.ExpectedVersion = "stale"
	if _, err := mediaTestCall(t, d, "media.inspect", args); AsError(err).Reason != "stale_media_version" {
		t.Fatalf("stale=%v", err)
	}
	args.ExpectedVersion = ""
	latestVideo, err := mediaTestCall(t, d, "media.inspect", args)
	if err != nil {
		t.Fatalf("omitting expectedVersion should inspect current media version, got %v", err)
	}
	if latestVideo.Source.Version != overview.Source.Version || len(latestVideo.Content) != 1 {
		t.Fatalf("unexpected latestVideo result: source=%+v parts=%d", latestVideo.Source, len(latestVideo.Content))
	}
	args.ExpectedVersion = overview.Source.Version
	args.EndMs = 3000
	if _, err := mediaTestCall(t, d, "media.inspect", args); AsError(err).Reason != "invalid_media_interval" {
		t.Fatalf("bounds=%v", err)
	}
}

func TestNativeMediaCleanNegative(t *testing.T) {
	d := &mediaDomain{owner: "owner", data: nativeMediaFixture(t, false, false)}
	args := mediaArgs{CanvasID: "canvas", AssetID: "asset"}
	overview, err := mediaTestCall(t, d, "media.overview", args)
	if err != nil {
		t.Fatal(err)
	}
	args.ExpectedVersion = overview.Source.Version
	check, err := mediaTestCall(t, d, "media.check", args)
	if err != nil {
		t.Fatal(err)
	}
	if check.HasAudio || check.MeanDB != nil || len(check.BlackIntervals) != 0 || len(check.SilenceIntervals) != 0 || check.SilenceDetection != nil {
		t.Fatalf("false positives=%+v", check)
	}
}

func TestNativeMediaOverviewEvidenceUsesOneOwnedSnapshot(t *testing.T) {
	d := &mediaDomain{owner: "owner", data: nativeMediaFixture(t, true, true)}
	start, end := int64(250), int64(1750)
	result, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node",
		Evidence: &mediaEvidenceRequest{StartMs: &start, EndMs: &end, Modes: []string{"frames", "video", "audio"}, Checks: true}})
	if err != nil {
		t.Fatal(err)
	}
	if d.opens != 1 || strings.Join(result.Evidence, ",") != "frames,video,audio,check" || len(result.Content) != 6 {
		t.Fatalf("snapshot/evidence: opens=%d modes=%v parts=%d", d.opens, result.Evidence, len(result.Content))
	}
	sum := sha256.Sum256(d.data)
	if result.Source.Version != hex.EncodeToString(sum[:]) || result.Source.StartMs != start || result.Source.EndMs != end {
		t.Fatalf("wrong source snapshot: %+v", result.Source)
	}
	if len(result.BlackIntervals) != 1 || result.BlackIntervals[0].StartMs < 450 || result.BlackIntervals[0].EndMs > 1100 || result.MeanDB == nil || result.SilenceDetection == nil {
		t.Fatalf("objective checks missing: %+v", result)
	}
	seen := map[string]int{}
	for _, part := range result.Content {
		data, err := base64.StdEncoding.DecodeString(part.Data)
		if err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(data)
		if part.Source.Version != result.Source.Version || part.Source.ResourceID != result.Source.ResourceID || part.SHA256 != hex.EncodeToString(digest[:]) {
			t.Fatal("evidence did not retain actual bytes and one source version")
		}
		seen[part.MimeType]++
		if part.Type == "image" {
			if part.Source.StartMs < start || part.Source.EndMs > end || part.Source.TimestampKind != "requested_seek" {
				t.Fatal("frame outside requested interval")
			}
			continue
		}
		if part.Source.StartMs != start || part.Source.EndMs != end {
			t.Fatal("native interval changed")
		}
		path := filepath.Join(t.TempDir(), "native")
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		facts, err := editing.Probe(context.Background(), path)
		if err != nil || !facts.HasAudio || facts.DurationMs < 1450 || facts.DurationMs > 1550 || (part.MimeType == "video/mp4" && !facts.HasVideo) {
			t.Fatalf("not real bounded native media: %s %+v %v", part.MimeType, facts, err)
		}
	}
	if seen["image/jpeg"] != 4 || seen["audio/wav"] != 1 || seen["video/mp4"] != 1 {
		t.Fatalf("requested evidence missing: %v", seen)
	}
}

func TestMediaEvidenceRejectsInvalidRequestsBeforeOpeningSource(t *testing.T) {
	d := &mediaDomain{owner: "owner"}
	for _, raw := range []string{
		`{"evidence":{"endMs":1000,"modes":["audio"]}}`,
		`{"evidence":{"startMs":0,"endMs":1000}}`,
		`{"evidence":{"startMs":0,"endMs":1000,"modes":["audio","audio"]}}`,
		`{"evidence":{"startMs":0,"endMs":1000,"modes":["summary"]}}`,
		`{"evidence":{"startMs":0,"endMs":15001,"modes":["audio"]}}`,
		`{"evidence":{"startMs":-1,"endMs":1000,"modes":["audio"]}}`,
	} {
		var args map[string]any
		_ = json.Unmarshal([]byte(raw), &args)
		args["canvasId"], args["nodeId"] = "canvas", "node"
		params, _ := json.Marshal(args)
		if result, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, "media.overview", params); err == nil || result != nil {
			t.Fatalf("accepted invalid evidence: %s", raw)
		}
	}
	if d.opens != 0 {
		t.Fatal("invalid requests opened source bytes")
	}
	raw := json.RawMessage(`{"canvasId":"canvas","nodeId":"node","expectedVersion":"hash","evidence":{"startMs":0,"endMs":1000,"modes":["audio"]}}`)
	if _, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, "media.inspect", raw); AsError(err).Reason != "invalid_media_evidence" {
		t.Fatalf("evidence widened inspect contract: %v", err)
	}
}

func TestNativeMediaEvidenceNeverReturnsPartialSuccess(t *testing.T) {
	d := &mediaDomain{owner: "owner", data: nativeMediaFixture(t, false, false)}
	raw := json.RawMessage(`{"canvasId":"canvas","nodeId":"node","evidence":{"startMs":0,"endMs":1000,"modes":["frames","audio"],"checks":true}}`)
	result, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, "media.overview", raw)
	if result != nil || AsError(err).Reason != "media_no_audio" || d.opens != 1 {
		t.Fatalf("partial success or repeated read: %v %v opens=%d", result, err, d.opens)
	}
}

func TestMediaDiscoveryExplainsEvidenceAndInspectionModes(t *testing.T) {
	r := NewRegistry(nil, nil)
	registerMediaOps(r)
	seen := map[string]bool{}
	for _, descriptor := range r.List(Caller{Kind: CallerManual}) {
		if seen[descriptor.Summary] {
			t.Fatal("media operations share an ambiguous summary")
		}
		seen[descriptor.Summary] = true
		var schema struct {
			Required   []string `json:"required"`
			Properties map[string]struct {
				Description string   `json:"description"`
				Enum        []string `json:"enum"`
			} `json:"properties"`
		}
		if err := json.Unmarshal(descriptor.Params, &schema); err != nil {
			t.Fatal(err)
		}
		if descriptor.ID == "media.transcribe" {
			if slices.Contains(schema.Required, "expectedVersion") || descriptor.Replay != "unsafe" {
				t.Fatal("transcribe discovery contract mismatch")
			}
			if _, ok := schema.Properties["wordTimestamps"]; !ok {
				t.Fatal("media.transcribe schema missing wordTimestamps")
			}
			continue
		}
		if descriptor.ID == "media.analyze_facts" {
			if descriptor.Replay != "unsafe" || len(schema.Properties["outputMode"].Enum) != 5 {
				t.Fatal("media.analyze_facts discovery contract mismatch")
			}
			continue
		}
		if descriptor.ID == "media.compile_facts" {
			if descriptor.Replay != "unsafe" || !slices.Contains(schema.Required, "factIR") {
				t.Fatal("media.compile_facts discovery contract mismatch")
			}
			continue
		}
		if slices.Contains(schema.Required, "expectedVersion") {
			t.Fatalf("%s discovery must keep expectedVersion optional", descriptor.ID)
		}
		if _, hasExpectedVersion := schema.Properties["expectedVersion"]; hasExpectedVersion != (descriptor.ID != "media.overview") {
			t.Fatalf("%s properties expectedVersion=%v, want %v", descriptor.ID, hasExpectedVersion, descriptor.ID != "media.overview")
		}
		if descriptor.ID == "media.review" {
			if !slices.Contains(schema.Required, "question") || descriptor.Replay != "unsafe" || !slices.Contains(schema.Properties["mode"].Enum, "image") {
				t.Fatal("review must require a question, support image mode, and avoid replaying external charges")
			}
			continue
		}
		mode := schema.Properties["mode"]
		for _, word := range []string{"frames", "静态", "video", "连续", "audio", "声音"} {
			if !strings.Contains(mode.Description, word) {
				t.Fatalf("%s mode omitted %s: %s", descriptor.ID, word, mode.Description)
			}
		}
		if strings.Join(mode.Enum, ",") != "frames,video,audio" {
			t.Fatal("mode behavior contract changed")
		}
		switch descriptor.ID {
		case "media.overview":
			if !strings.Contains(descriptor.Summary, "不能替代") {
				t.Fatal("preview claims full inspection")
			}
		case "media.inspect":
			if !strings.Contains(descriptor.Summary, "15 秒") {
				t.Fatal("inspection interval not discoverable")
			}
		case "media.check":
			if !strings.Contains(descriptor.Summary, "不能判断") {
				t.Fatal("measurements imply sound understanding")
			}
			for _, prop := range []string{"detectScenes", "sceneThreshold", "silenceNoiseDb", "silenceMinMs"} {
				if _, ok := schema.Properties[prop]; !ok {
					t.Fatalf("media.check schema missing %s", prop)
				}
			}
		}
	}
	if len(seen) != 7 {
		t.Fatalf("incomplete media discovery: got %d", len(seen))
	}
}

func TestMediaOverviewIgnoresStaleExpectedVersion(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{owner: "owner", data: encoded.Bytes(), mimeType: "image/png"}
	overview, err := mediaTestCall(t, d, "media.overview", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: "stale-or-guessed-version-token",
	})
	if err != nil {
		t.Fatalf("media.overview should ignore guessed expectedVersion instead of failing with stale_media_version: %v", err)
	}
	if overview.Source.Version == "" {
		t.Fatal("media.overview must return current version")
	}
}

func TestNativeMediaCheckSceneCutsDetectionAndBounds(t *testing.T) {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg unavailable")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe unavailable")
	}
	path := filepath.Join(t.TempDir(), "scenes.mp4")
	cmd := exec.Command(bin, "-nostdin", "-v", "error", "-y",
		"-f", "lavfi", "-i", "color=c=black:s=160x120:r=24:d=1",
		"-f", "lavfi", "-i", "color=c=white:s=160x120:r=24:d=1",
		"-f", "lavfi", "-i", "color=c=black:s=160x120:r=24:d=1",
		"-f", "lavfi", "-i", "color=c=white:s=160x120:r=24:d=1",
		"-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]",
		"-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", path,
	)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, out)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{owner: "owner", data: data, mimeType: "video/mp4"}
	overview, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node"})
	if err != nil {
		t.Fatal(err)
	}

	// Default detectScenes=false leaves sceneCutsMs & sceneDetection omitted.
	baseCheck, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(baseCheck.SceneCutsMs) != 0 || baseCheck.SceneDetection != nil {
		t.Fatalf("default check should skip scene detection: cuts=%v meta=%+v", baseCheck.SceneCutsMs, baseCheck.SceneDetection)
	}

	// Full-range scene detection finds cuts at ~1000ms, ~2000ms, ~3000ms.
	fullCheck, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
		DetectScenes:    true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if fullCheck.SceneDetection == nil || fullCheck.SceneDetection.Threshold != 0.15 || fullCheck.SceneDetection.TimestampKind != "source_time" {
		t.Fatalf("unexpected scene detection meta: %+v", fullCheck.SceneDetection)
	}
	wantFull := []int64{1000, 2000, 3000}
	if len(fullCheck.SceneCutsMs) != len(wantFull) {
		t.Fatalf("full sceneCutsMs = %v, want near %v", fullCheck.SceneCutsMs, wantFull)
	}
	for i, want := range wantFull {
		if fullCheck.SceneCutsMs[i] < want-60 || fullCheck.SceneCutsMs[i] > want+60 {
			t.Fatalf("cut[%d] = %d, want near %d (all=%v)", i, fullCheck.SceneCutsMs[i], want, fullCheck.SceneCutsMs)
		}
	}

	// Bounded sub-range [500, 2500] reports source timestamps only inside [500, 2500].
	thresh := 0.3
	boundedCheck, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
		StartMs:         500,
		EndMs:           2500,
		DetectScenes:    true,
		SceneThreshold:  &thresh,
	})
	if err != nil {
		t.Fatal(err)
	}
	if boundedCheck.SceneDetection == nil || boundedCheck.SceneDetection.Threshold != 0.3 {
		t.Fatalf("custom threshold not echoed: %+v", boundedCheck.SceneDetection)
	}
	wantBounded := []int64{1000, 2000}
	if len(boundedCheck.SceneCutsMs) != len(wantBounded) {
		t.Fatalf("bounded sceneCutsMs = %v, want near %v", boundedCheck.SceneCutsMs, wantBounded)
	}
	for i, want := range wantBounded {
		if boundedCheck.SceneCutsMs[i] < 500 || boundedCheck.SceneCutsMs[i] > 2500 || boundedCheck.SceneCutsMs[i] < want-60 || boundedCheck.SceneCutsMs[i] > want+60 {
			t.Fatalf("bounded cut[%d] = %d, want near %d", i, boundedCheck.SceneCutsMs[i], want)
		}
	}

	// Static single-color clip with detectScenes=true succeeds cleanly with 0 cuts.
	staticDomain := &mediaDomain{owner: "owner", data: nativeMediaFixture(t, false, false), mimeType: "video/mp4"}
	staticOverview, err := mediaTestCall(t, staticDomain, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node"})
	if err != nil {
		t.Fatal(err)
	}
	highThresh := 0.9
	staticCheck, err := mediaTestCall(t, staticDomain, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: staticOverview.Source.Version,
		DetectScenes:    true,
		SceneThreshold:  &highThresh,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(staticCheck.SceneCutsMs) != 0 || staticCheck.SceneDetection == nil || staticCheck.SceneDetection.Threshold != 0.9 {
		t.Fatalf("static check = cuts:%v meta:%+v", staticCheck.SceneCutsMs, staticCheck.SceneDetection)
	}
}

func TestNativeMediaCheckCustomSilenceThresholds(t *testing.T) {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg unavailable")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe unavailable")
	}
	// Audio (3.0s):
	//   [0.0, 0.6]: loud speech tone (~-6 dB)
	//   [0.6, 1.3]: noisy room-tone pause (700ms at amplitude 0.04 ≈ -28 dB)
	//   [1.3, 2.0]: loud speech tone (~-6 dB)
	//   [2.0, 2.25]: dead silence (250ms at amplitude 0)
	//   [2.25, 3.0]: loud speech tone (~-6 dB)
	expr := "if(between(t,0.6,1.3),0.04*sin(2*PI*220*t),if(between(t,2.0,2.25),0,0.5*sin(2*PI*440*t)))"
	output := filepath.Join(t.TempDir(), "noisy_pause.wav")
	cmd := exec.Command(bin, "-nostdin", "-v", "error", "-f", "lavfi", "-i", "aevalsrc='"+expr+"':s=24000:d=3.0", "-c:a", "pcm_s16le", output)
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, raw)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{owner: "owner", data: data, mimeType: "audio/wav"}
	overview, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node"})
	if err != nil {
		t.Fatal(err)
	}

	// Default (-35dB, 120ms): ignores -28dB noisy pause, catches 250ms dead silence.
	defCheck, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(defCheck.SilenceIntervals) != 1 || defCheck.SilenceIntervals[0].StartMs < 1950 || defCheck.SilenceIntervals[0].EndMs > 2300 {
		t.Fatalf("default check intervals = %+v, want single interval near [2000,2250]", defCheck.SilenceIntervals)
	}

	// Custom (-20dB, 400ms): catches 700ms noisy pause [600,1300], ignores 250ms gap (< 400ms).
	noiseDB := -20.0
	minMs := 400
	tunedCheck, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
		SilenceNoiseDB:  &noiseDB,
		SilenceMinMs:    &minMs,
	})
	if err != nil {
		t.Fatal(err)
	}
	if tunedCheck.SilenceDetection == nil || tunedCheck.SilenceDetection.NoiseDB != -20 || tunedCheck.SilenceDetection.MinimumDurationMs != 400 {
		t.Fatalf("tuned silence detection meta = %+v", tunedCheck.SilenceDetection)
	}
	if len(tunedCheck.SilenceIntervals) != 1 || tunedCheck.SilenceIntervals[0].StartMs < 550 || tunedCheck.SilenceIntervals[0].StartMs > 650 || tunedCheck.SilenceIntervals[0].EndMs < 1250 || tunedCheck.SilenceIntervals[0].EndMs > 1350 {
		t.Fatalf("tuned check intervals = %+v, want single interval near [600,1300]", tunedCheck.SilenceIntervals)
	}
}

func TestMediaCheckOptionValidationAndSceneParserBounds(t *testing.T) {
	d := &mediaDomain{owner: "owner"}
	for _, tc := range []struct {
		op  string
		raw string
	}{
		{"media.overview", `{"canvasId":"canvas","nodeId":"node","detectScenes":true}`},
		{"media.inspect", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","silenceNoiseDb":-30}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","sceneThreshold":0.04}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","sceneThreshold":0.95}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","silenceNoiseDb":-65}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","silenceNoiseDb":0}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","silenceMinMs":50}`},
		{"media.check", `{"canvasId":"canvas","nodeId":"node","expectedVersion":"v","silenceMinMs":6000}`},
	} {
		if _, err := runMedia(&Context{Context: context.Background(), UserID: "owner", Domain: d}, tc.op, json.RawMessage(tc.raw)); AsError(err) == nil || AsError(err).Reason != "invalid_media_check" {
			t.Fatalf("%s %s: got %v, want invalid_media_check", tc.op, tc.raw, err)
		}
	}
	if d.opens != 0 {
		t.Fatalf("invalid media.check options opened source %d times", d.opens)
	}

	log := strings.Join([]string{
		"[Parsed_showinfo_3 @ 0x1] n:0 pts:1 pts_time:-0.1",
		"[Parsed_showinfo_3 @ 0x1] n:1 pts:2 pts_time:2.5",
		"[Parsed_showinfo_3 @ 0x1] n:2 pts:3 pts_time:1.0",
		"[Parsed_showinfo_3 @ 0x1] n:3 pts:4 pts_time:1.0",
		"[Parsed_showinfo_3 @ 0x1] n:4 pts:5 pts_time:1.75",
		"[Parsed_showinfo_3 @ 0x1] n:5 pts:6 pts_time:9.0",
		"unrelated pts_time:0.5",
	}, "\n")
	got := parseMediaSceneCuts(log, 1000, 4000, 2)
	want := []int64{2000, 2750}
	if !slices.Equal(got, want) {
		t.Fatalf("parseMediaSceneCuts = %v, want %v", got, want)
	}

	freezeLog := strings.Join([]string{
		"[Parsed_freezedetect_1 @ 0x1] lavfi.freezedetect.freeze_start: 0.3",
		"[Parsed_freezedetect_1 @ 0x1] lavfi.freezedetect.freeze_end: 2.5",
		"[Parsed_freezedetect_1 @ 0x1] lavfi.freezedetect.freeze_start: 5.0",
	}, "\n")
	freezes := parseMediaFreeze(freezeLog, 1000, 8000)
	if len(freezes) != 2 || freezes[0] != (MediaInterval{1300, 3500}) || freezes[1] != (MediaInterval{6000, 8000}) {
		t.Fatalf("parseMediaFreeze = %+v, want [{1300 3500} {6000 8000}]", freezes)
	}

	loudLog := "Summary:\n  Integrated loudness:\n    I:         -23.6 LUFS\n  True peak:\n    Peak:       -8.4 dBFS\n"
	lufs, peak := parseMediaLoudness(loudLog)
	if lufs == nil || *lufs != -23.6 || peak == nil || *peak != -8.4 {
		t.Fatalf("parseMediaLoudness = (%v, %v), want (-23.6, -8.4)", lufs, peak)
	}
}

func TestMediaCheckDetectsFreezeAndIntegratedLoudness(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg required")
	}
	output := filepath.Join(t.TempDir(), "static-av.mp4")
	cmd := exec.Command("ffmpeg", "-v", "error", "-y",
		"-f", "lavfi", "-i", "color=c=navy:s=160x90:r=10:d=3",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=3",
		"-c:v", "libx264", "-c:a", "aac", output)
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, raw)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{owner: "owner", data: data, mimeType: "video/mp4"}
	overview, err := mediaTestCall(t, d, "media.overview", mediaArgs{CanvasID: "canvas", NodeID: "node"})
	if err != nil {
		t.Fatal(err)
	}
	checked, err := mediaTestCall(t, d, "media.check", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: overview.Source.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(checked.FreezeIntervals) == 0 || (checked.FreezeIntervals[0].EndMs-checked.FreezeIntervals[0].StartMs) < 1500 {
		t.Fatalf("expected freeze interval on static 3s video, got %+v", checked.FreezeIntervals)
	}
	if checked.LoudnessLUFS == nil || *checked.LoudnessLUFS > -12 || *checked.LoudnessLUFS < -30 {
		val := 0.0
		if checked.LoudnessLUFS != nil {
			val = *checked.LoudnessLUFS
		}
		t.Fatalf("expected finite integrated loudness LUFS near -22, got ptr=%v val=%.2f", checked.LoudnessLUFS, val)
	}
	if checked.TruePeakDBFS == nil {
		t.Fatalf("expected truePeakDbfs populated")
	}

	// Verify media.overview with evidence.checks=true also preserves freezeIntervals & loudness fields.
	startMs := int64(0)
	endMs := int64(3000)
	bundled, err := mediaTestCall(t, d, "media.overview", mediaArgs{
		CanvasID: "canvas",
		NodeID:   "node",
		Evidence: &mediaEvidenceRequest{
			StartMs: &startMs,
			EndMs:   &endMs,
			Modes:   []string{"frames"},
			Checks:  true,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(bundled.FreezeIntervals) == 0 || bundled.LoudnessLUFS == nil || bundled.TruePeakDBFS == nil {
		t.Fatalf("expected media.overview(evidence.checks=true) to preserve freezeIntervals & loudness, got freezes=%+v lufs=%v peak=%v", bundled.FreezeIntervals, bundled.LoudnessLUFS, bundled.TruePeakDBFS)
	}
}

func TestResolveMediaResourceSupportsAllNodeTypesAndVideoAuxiliaryFields(t *testing.T) {
	doc := json.RawMessage(`{"nodes":[
		{"id":"vid-full","type":"video","metadata":{
			"storageKey":"resource:res-vid",
			"content":"/api/resources/res-vid/file",
			"videoPreview":{"storageKey":"resource:res-poster","content":"/api/resources/res-poster/file"},
			"lastFrameStorageKey":"resource:res-last",
			"videoTrimSource":{"storageKey":"resource:res-trim-orig","content":"/api/resources/res-trim-orig/file"}
		}},
		{"id":"char-cover-only","type":"text","metadata":{
			"workflowKind":"character","characterAssetId":"ent-1",
			"characterCoverUrl":"/api/resources/res-cover/file"
		}},
		{"id":"conv-done","type":"media-conversion","metadata":{
			"mediaConversion":{"operation":"lineart","status":"completed","outputKind":"image","resultStorageKey":"resource:res-conv"}
		}},
		{"id":"draw-preview","type":"drawing","metadata":{
			"drawingId":"d-1","drawingPreviewStorageKey":"resource:res-draw","drawingPreviewUrl":"/api/resources/res-draw/file"
		}}
	]}`)
	d := &mediaDomain{
		owner:        "owner",
		document:     doc,
		assetPayload: `{"id":"asset","kind":"entity","data":{"representations":[{"resourceId":"res-rep1","storageKey":"resource:res-rep1"}],"voice":{"sampleResourceId":"res-voice","sampleStorageKey":"resource:res-voice"}}}`,
	}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}

	// Video with videoPreview + lastFrame + videoTrimSource resolves cleanly to primary video resource;
	// explicit resourceId can still inspect the auxiliary poster / last frame / trim source.
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "vid-full"}); err != nil || id != "res-vid" {
		t.Fatalf("vid-full primary = %q err=%v, want res-vid", id, err)
	}
	for _, auxID := range []string{"res-poster", "res-last", "res-trim-orig"} {
		if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "vid-full", ResourceID: auxID}); err != nil || id != auxID {
			t.Fatalf("vid-full explicit %s = %q err=%v", auxID, id, err)
		}
	}
	// Character card with only characterCoverUrl, completed media-conversion, and drawing preview all resolve cleanly.
	for nodeID, wantID := range map[string]string{
		"char-cover-only": "res-cover",
		"conv-done":       "res-conv",
		"draw-preview":    "res-draw",
	} {
		if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: nodeID}); err != nil || id != wantID {
			t.Fatalf("%s resolved = %q err=%v, want %q", nodeID, id, err, wantID)
		}
	}
	// Entity asset with visual rep + voice sample supports explicit resourceId for both image and voice sample.
	for _, rid := range []string{"res-rep1", "res-voice"} {
		if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", AssetID: "asset", ResourceID: rid}); err != nil || id != rid {
			t.Fatalf("entity asset explicit %s = %q err=%v", rid, id, err)
		}
	}
}

type drawingMediaDomain struct {
	*mediaDomain
	drawings map[string]canvas.CanvasDrawingDocument
}

func (d *drawingMediaDomain) UserCanvasDrawing(_, _, drawingID string) (canvas.CanvasDrawingDocument, error) {
	if doc, ok := d.drawings[drawingID]; ok {
		return doc, nil
	}
	return canvas.CanvasDrawingDocument{}, NotFound("drawing_not_found", "drawing not found")
}

func (d *drawingMediaDomain) UserCanvasDrawings(_, _ string) ([]canvas.CanvasDrawingDocument, error) {
	out := make([]canvas.CanvasDrawingDocument, 0, len(d.drawings))
	for _, doc := range d.drawings {
		out = append(out, doc)
	}
	return out, nil
}

func TestResolveMediaResourceSupportsCanonicalDrawingAndUnifiedAssetFields(t *testing.T) {
	doc := json.RawMessage(`{"nodes":[
		{"id":"draw-real","type":"drawing","metadata":{"drawingId":"d-real","drawingEngine":"excalidraw","drawingShapeCount":4}},
		{"id":"preview-only","type":"image","metadata":{"previewContent":"/api/resources/res-prev/file"}},
		{"id":"masked-img","type":"image","metadata":{"storageKey":"resource:res-main","maskEdit":{"maskStorageKey":"resource:res-mask"}}},
		{"id":"dir-stage","type":"director","metadata":{"directorStage":{"stage":{"depthMapResourceId":"res-depth"},"props":[{"glbResourceId":"res-glb"}]}}}
	]}`)
	d := &drawingMediaDomain{
		mediaDomain: &mediaDomain{owner: "owner", document: doc},
		drawings: map[string]canvas.CanvasDrawingDocument{
			"d-real": {
				DrawingID:         "d-real",
				PreviewResourceID: "res-draw-preview",
				Render:            &canvas.CanvasDrawingRender{ResourceID: "res-draw-render"},
			},
		},
	}
	ctx := &Context{Context: context.Background(), UserID: "owner", Domain: d}

	// Real UI drawing node (drawingId only, no inline preview field) prefers canonical Render -> Preview, and explicit Preview works too.
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "draw-real"}); err != nil || id != "res-draw-render" {
		t.Fatalf("draw-real primary = %q err=%v, want res-draw-render", id, err)
	}
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "draw-real", ResourceID: "res-draw-preview"}); err != nil || id != "res-draw-preview" {
		t.Fatalf("draw-real explicit preview = %q err=%v, want res-draw-preview", id, err)
	}
	// previewContent-only node resolves cleanly; maskEdit node resolves primary and allows explicit mask inspection.
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "preview-only"}); err != nil || id != "res-prev" {
		t.Fatalf("preview-only = %q err=%v, want res-prev", id, err)
	}
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "masked-img"}); err != nil || id != "res-main" {
		t.Fatalf("masked-img primary = %q err=%v, want res-main", id, err)
	}
	if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "masked-img", ResourceID: "res-mask"}); err != nil || id != "res-mask" {
		t.Fatalf("masked-img explicit mask = %q err=%v, want res-mask", id, err)
	}
	// Director stage depthMapResourceId & glbResourceId are inspectable by explicit resourceId.
	for _, rid := range []string{"res-depth", "res-glb"} {
		if id, err := resolveMediaResource(ctx, mediaArgs{CanvasID: "canvas", NodeID: "dir-stage", ResourceID: rid}); err != nil || id != rid {
			t.Fatalf("dir-stage %s = %q err=%v", rid, id, err)
		}
	}
	// URL-only library assets (dataUrl / url / coverUrl) resolve via unified assets field table.
	for name, payload := range map[string]string{
		"image-dataUrl": `{"kind":"image","data":{"dataUrl":"/api/resources/res-dataurl/file"}}`,
		"video-url":     `{"kind":"video","data":{"url":"/api/resources/res-videourl/file"}}`,
		"entity-cover":  `{"kind":"entity","coverUrl":"/api/resources/res-coverurl/file"}`,
	} {
		ad := &mediaDomain{owner: "owner", document: doc, assetPayload: payload}
		actx := &Context{Context: context.Background(), UserID: "owner", Domain: ad}
		if id, err := resolveMediaResource(actx, mediaArgs{CanvasID: "canvas", AssetID: "asset"}); err != nil || id == "" {
			t.Fatalf("%s asset resolve failed: id=%q err=%v", name, id, err)
		}
	}

	// Regression: director.export.pack nodes permanently carry directorDraftFirstFrameResourceId / directorClayVideoResourceId.
	// Once generated (storageKey bound), nodeId must resolve to the generated primary output while explicit draft resourceId remains inspectable.
	directorDoc := json.RawMessage(`{"nodes":[
		{"id":"dir-hero","type":"image","metadata":{"storageKey":"resource:res-hero-final","directorDraftFirstFrameResourceId":"res-draft-frame","directorDraftFirstFrameUrl":"/api/resources/res-draft-frame/file"}},
		{"id":"dir-vid","type":"video","metadata":{"storageKey":"resource:res-vid-final","directorClayVideoResourceId":"res-clay-vid","directorClayVideoUrl":"/api/resources/res-clay-vid/file"}}
	]}`)
	dirCtx := &Context{Context: context.Background(), UserID: "owner", Domain: &mediaDomain{owner: "owner", document: directorDoc}}
	if id, err := resolveMediaResource(dirCtx, mediaArgs{CanvasID: "canvas", NodeID: "dir-hero"}); err != nil || id != "res-hero-final" {
		t.Fatalf("dir-hero primary = %q err=%v, want res-hero-final", id, err)
	}
	if id, err := resolveMediaResource(dirCtx, mediaArgs{CanvasID: "canvas", NodeID: "dir-hero", ResourceID: "res-draft-frame"}); err != nil || id != "res-draft-frame" {
		t.Fatalf("dir-hero explicit draft = %q err=%v, want res-draft-frame", id, err)
	}
	if id, err := resolveMediaResource(dirCtx, mediaArgs{CanvasID: "canvas", NodeID: "dir-vid"}); err != nil || id != "res-vid-final" {
		t.Fatalf("dir-vid primary = %q err=%v, want res-vid-final", id, err)
	}
	if id, err := resolveMediaResource(dirCtx, mediaArgs{CanvasID: "canvas", NodeID: "dir-vid", ResourceID: "res-clay-vid"}); err != nil || id != "res-clay-vid" {
		t.Fatalf("dir-vid explicit clay = %q err=%v, want res-clay-vid", id, err)
	}

	// Entity card nodeId + secondary representation resourceId works when caller is authorized,
	// stays denied when scope rejects asset.get (e.g. revoked ProjectAssetLink), and explains
	// external URL / blank drawing / multi-resource errors clearly.
	entityDoc := json.RawMessage(`{"nodes":[
		{"id":"char-node","type":"text","metadata":{"workflowKind":"character","characterAssetId":"asset","characterCoverUrl":"/api/resources/res-char-primary/file"}},
		{"id":"ext-node","type":"image","metadata":{"content":"https://example.com/external.png"}},
		{"id":"blank-draw","type":"drawing","metadata":{"drawingId":"missing-draw"}}
	]}`)
	entityPayload := `{"id":"asset","kind":"entity","category":"character","data":{"representations":[{"role":"primary","resourceId":"res-char-primary"},{"role":"turnaround_sheet","resourceId":"res-char-sheet"}]}}`
	entDom := &mediaDomain{owner: "owner", document: entityDoc, assetPayload: entityPayload}
	entCtx := &Context{Context: context.Background(), UserID: "owner", Domain: entDom}
	if id, err := resolveMediaResource(entCtx, mediaArgs{CanvasID: "canvas", NodeID: "char-node"}); err != nil || id != "res-char-primary" {
		t.Fatalf("char-node primary = %q err=%v", id, err)
	}
	if id, err := resolveMediaResource(entCtx, mediaArgs{CanvasID: "canvas", NodeID: "char-node", ResourceID: "res-char-sheet"}); err != nil || id != "res-char-sheet" {
		t.Fatalf("char-node secondary rep = %q err=%v, want res-char-sheet", id, err)
	}
	deniedScope := denyAllAssetScope{}
	deniedCtx := &Context{Context: context.Background(), UserID: "owner", Caller: Caller{Scope: deniedScope}, Domain: entDom}
	if _, err := resolveMediaResource(deniedCtx, mediaArgs{CanvasID: "canvas", NodeID: "char-node", ResourceID: "res-char-sheet"}); err == nil {
		t.Fatal("denied asset scope must not inspect secondary entity rep via nodeId+resourceId")
	}
	if _, err := resolveMediaResource(entCtx, mediaArgs{CanvasID: "canvas", AssetID: "asset"}); err == nil || !strings.Contains(err.Error(), "res-char-primary") || !strings.Contains(err.Error(), "res-char-sheet") {
		t.Fatalf("multi-rep asset error should list available resourceIds, got: %v", err)
	}
	if _, err := resolveMediaResource(entCtx, mediaArgs{CanvasID: "canvas", NodeID: "ext-node"}); err == nil || !strings.Contains(err.Error(), "外部链接") {
		t.Fatalf("external URL node error should mention external link, got: %v", err)
	}
	if _, err := resolveMediaResource(entCtx, mediaArgs{CanvasID: "canvas", NodeID: "blank-draw"}); err == nil || !strings.Contains(err.Error(), "画板") {
		t.Fatalf("blank drawing error should mention drawing preview, got: %v", err)
	}
}

type denyAllAssetScope struct{}

func (denyAllAssetScope) Visible(*Op) bool { return true }
func (denyAllAssetScope) Allows(*Op, json.RawMessage) error {
	return PermissionDenied("scope_denied", "denied")
}

func TestMediaInspectStaleVersionHintMentionsCurrentVersion(t *testing.T) {
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
		t.Fatal(err)
	}
	d := &mediaDomain{owner: "owner", data: encoded.Bytes(), mimeType: "image/png"}
	_, err := mediaTestCall(t, d, "media.inspect", mediaArgs{
		CanvasID:        "canvas",
		NodeID:          "node",
		ExpectedVersion: "wrong-version",
		Mode:            "frames",
	})
	if err == nil {
		t.Fatal("expected stale_media_version error")
	}
	opErr := AsError(err)
	if opErr.Code != CodeConflict || opErr.Reason != "stale_media_version" {
		t.Fatalf("unexpected error: %+v", opErr)
	}
	if !strings.Contains(opErr.Message, "details.currentVersion") || !strings.Contains(opErr.Message, "expectedVersion") {
		t.Fatalf("expected hint to mention details.currentVersion and expectedVersion, got %q", opErr.Message)
	}
	if cv, _ := opErr.Details["currentVersion"].(string); len(cv) != 64 {
		t.Fatalf("expected 64-char details.currentVersion, got %#v", opErr.Details)
	}
}
