package transcription

import (
	"bytes"
	"context"
	"encoding/binary"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func firstAudibleSampleTimeSec(t *testing.T, wavPath string) float64 {
	t.Helper()
	raw, err := os.ReadFile(wavPath)
	if err != nil {
		t.Fatalf("read wav: %v", err)
	}
	// Locate RIFF "data" chunk.
	idx := bytes.Index(raw, []byte("data"))
	if idx < 0 || idx+8 > len(raw) {
		t.Fatalf("wav missing data chunk")
	}
	pcm := raw[idx+8:]
	const sampleRate = 16000.0
	for i := 0; i+1 < len(pcm); i += 2 {
		sample := int16(binary.LittleEndian.Uint16(pcm[i : i+2]))
		if sample > 200 || sample < -200 {
			return float64(i/2) / sampleRate
		}
	}
	return -1
}

func TestPrepareWAVPreservesDelayedAudioStartOffset(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	dir := t.TempDir()
	src := filepath.Join(dir, "delayed-audio.mp4")
	// Video starts at 0.0s (4s), audio tone starts at 1.0s (2s).
	cmd := exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-y",
		"-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=4",
		"-itsoffset", "1.0",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("fixture: %v %s", err, out)
	}
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	wavPath, cleanup, err := PrepareWAV(ctx, bytes.NewReader(data), "video/mp4")
	if cleanup != nil {
		defer cleanup()
	}
	if err != nil {
		t.Fatalf("PrepareWAV: %v", err)
	}
	gotSec := firstAudibleSampleTimeSec(t, wavPath)
	if math.Abs(gotSec-1.0) > 0.12 {
		t.Fatalf("delayed audio first audible sample = %.3fs, want ~1.000s (offset stripped causes subtitle drift)", gotSec)
	}
}

func TestDecodeVerboseJSONTightensSegmentsWithWordTimestamps(t *testing.T) {
	// Whisper often reports a coarse segment starting at 0.0s through leading
	// silence and ending late into trailing silence while word timestamps track
	// actual speech (1.40s -> 3.10s).
	payload := []byte(`{
		"language": "zh",
		"segments": [
			{"start": 0.0, "end": 6.0, "text": "你好世界"}
		],
		"words": [
			{"word": "你好", "start": 1.40, "end": 2.00},
			{"word": "世界", "start": 2.15, "end": 3.10}
		]
	}`)
	tr, err := DecodeVerboseJSON(payload)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(tr.Segments) != 1 {
		t.Fatalf("segments = %+v, want 1", tr.Segments)
	}
	if tr.Segments[0].StartMs != 1400 || tr.Segments[0].EndMs != 3100 {
		t.Fatalf("segment bounds = %d..%d, want tightened 1400..3100 from word timestamps", tr.Segments[0].StartMs, tr.Segments[0].EndMs)
	}
}

func TestDecodeVerboseJSONSplitsSegmentAcrossLongSpeechPauseUsingWords(t *testing.T) {
	// A single coarse Whisper segment spanning a 2-second silence gap between
	// two clauses should split along real word timestamps so subtitles track dialogue.
	payload := []byte(`{
		"language": "zh",
		"segments": [
			{"start": 0.0, "end": 9.0, "text": "第一句话。第二句话。"}
		],
		"words": [
			{"word": "第一句话。", "start": 0.50, "end": 2.00},
			{"word": "第二句话。", "start": 4.20, "end": 5.80}
		]
	}`)
	tr, err := DecodeVerboseJSON(payload)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(tr.Segments) != 2 {
		t.Fatalf("segments = %+v, want 2 split across pause", tr.Segments)
	}
	if tr.Segments[0] != (Segment{StartMs: 500, EndMs: 2000, Text: "第一句话。"}) {
		t.Fatalf("seg0 = %+v, want 500..2000 第一句话。", tr.Segments[0])
	}
	if tr.Segments[1] != (Segment{StartMs: 4200, EndMs: 5800, Text: "第二句话。"}) {
		t.Fatalf("seg1 = %+v, want 4200..5800 第二句话。", tr.Segments[1])
	}
}

func TestDecodeVerboseJSONSynthesizesSegmentsWhenOnlyWordsReturned(t *testing.T) {
	payload := []byte(`{
		"language": "en",
		"segments": [],
		"words": [
			{"word": "Hello", "start": 0.80, "end": 1.20},
			{"word": "world.", "start": 1.25, "end": 1.80},
			{"word": "Next", "start": 3.00, "end": 3.40},
			{"word": "line.", "start": 3.45, "end": 3.90}
		]
	}`)
	tr, err := DecodeVerboseJSON(payload)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(tr.Segments) != 2 {
		t.Fatalf("segments = %+v, want 2 synthesized from words", tr.Segments)
	}
	if tr.Segments[0].StartMs != 800 || tr.Segments[0].EndMs != 1800 {
		t.Fatalf("seg0 = %+v, want 800..1800", tr.Segments[0])
	}
	if tr.Segments[1].StartMs != 3000 || tr.Segments[1].EndMs != 3900 {
		t.Fatalf("seg1 = %+v, want 3000..3900", tr.Segments[1])
	}
}

func TestWhisperClientWordTimestampsFallbackOnUnsupportedError(t *testing.T) {
	var seenGranularities [][]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			t.Fatalf("parse multipart: %v", err)
		}
		gran := append([]string(nil), r.MultipartForm.Value["timestamp_granularities[]"]...)
		seenGranularities = append(seenGranularities, gran)
		if len(gran) > 0 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"parameter unsupported for this model"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"language":"zh","segments":[{"start":1.0,"end":2.5,"text":"你好"}]}`))
	}))
	defer srv.Close()

	wavPath := filepath.Join(t.TempDir(), "sample.wav")
	if err := os.WriteFile(wavPath, []byte("RIFF0000WAVE"), 0o600); err != nil {
		t.Fatal(err)
	}
	client := &Client{
		BaseURL:        srv.URL,
		APIKey:         "test-key",
		Model:          "whisper-1",
		WordTimestamps: true,
		HTTP:           srv.Client(),
	}
	tr, err := client.Transcribe(context.Background(), wavPath, "zh")
	if err != nil {
		t.Fatalf("Transcribe fallback failed: %v", err)
	}
	if len(seenGranularities) != 2 {
		t.Fatalf("requests = %d, want 2 (initial with word granularity + fallback)", len(seenGranularities))
	}
	if !strings.Contains(strings.Join(seenGranularities[0], ","), "word") {
		t.Fatalf("first request granularities = %v, want word", seenGranularities[0])
	}
	if len(seenGranularities[1]) != 0 {
		t.Fatalf("fallback request granularities = %v, want empty", seenGranularities[1])
	}
	if len(tr.Segments) != 1 || tr.Segments[0].Text != "你好" {
		t.Fatalf("segments = %+v, want [你好]", tr.Segments)
	}
}
