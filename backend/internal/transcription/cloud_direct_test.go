package transcription

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

type staticMediaOpener struct {
	mime string
	data []byte
}

func (o staticMediaOpener) Open(_ context.Context, _ string) (Media, io.ReadCloser, error) {
	return Media{MimeType: o.mime}, io.NopCloser(bytes.NewReader(o.data)), nil
}

func TestIsDirectCloudAudioMIME(t *testing.T) {
	for _, mime := range []string{"audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/ogg", "audio/opus", "audio/mpeg; charset=binary"} {
		if !IsDirectCloudAudioMIME(mime) {
			t.Fatalf("expected %q to be direct cloud audio MIME", mime)
		}
	}
	for _, mime := range []string{"video/mp4", "video/quicktime", "audio/flac", "audio/m4a", ""} {
		if IsDirectCloudAudioMIME(mime) {
			t.Fatalf("expected %q NOT to be direct cloud audio MIME", mime)
		}
	}
}

func TestExecutorDirectCloudAudioWithoutFFmpeg(t *testing.T) {
	t.Setenv("PATH", "")
	t.Setenv("BEEFTV_FFMPEG_PATH", "")

	var gotModel, gotFileName string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		gotModel = r.FormValue("model")
		if files := r.MultipartForm.File["file"]; len(files) > 0 {
			gotFileName = files[0].Filename
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"language":"en","segments":[{"start":0,"end":2.5,"text":"Hello cloud ASR"}]}`))
	}))
	defer srv.Close()

	client := NewClient(srv.URL)
	client.Model = "hy-asr-3.0-preview"
	client.APIKey = "sk-test"
	exec := &Executor{
		Media:  staticMediaOpener{mime: "audio/mpeg", data: []byte("fake-mp3-bytes")},
		Client: client,
	}
	res, err := exec.Run(context.Background(), "res-1", "en", nil)
	if err != nil {
		t.Fatalf("expected direct cloud audio run without ffmpeg to succeed, got: %v", err)
	}
	if gotModel != "hy-asr-3.0-preview" {
		t.Fatalf("model = %q, want hy-asr-3.0-preview", gotModel)
	}
	if !strings.HasSuffix(gotFileName, ".mp3") {
		t.Fatalf("uploaded filename = %q, want .mp3 suffix", gotFileName)
	}
	if len(res.Segments) != 1 || res.Segments[0].Text != "Hello cloud ASR" {
		t.Fatalf("unexpected segments: %+v", res.Segments)
	}
}

func TestCloudTranscribePreservesUpstreamErrorWithoutQuotaMisclassification(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream TokenHub timeout"}}`))
	}))
	defer srv.Close()

	tmp, err := os.CreateTemp(t.TempDir(), "clip-*.mp3")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = tmp.WriteString("audio")
	_ = tmp.Close()

	client := NewClient(srv.URL)
	client.Model = "hy-asr-3.0-preview"
	client.APIKey = "sk-test"
	_, err = client.Transcribe(context.Background(), tmp.Name(), "en")
	if err == nil {
		t.Fatal("expected error for HTTP 502")
	}
	msg := err.Error()
	if strings.Contains(msg, "余额") {
		t.Fatalf("non-402 error must not mention 余额 (would misclassify as quota): %q", msg)
	}
	if !strings.Contains(msg, "HTTP 502") || !strings.Contains(msg, "upstream TokenHub timeout") {
		t.Fatalf("expected HTTP 502 + upstream detail in %q", msg)
	}
	if ExtForMIME("audio/opus") != ".opus" {
		t.Fatalf("ExtForMIME(audio/opus) = %q, want .opus", ExtForMIME("audio/opus"))
	}
	redacted := extractUpstreamErrorDetail([]byte(`{"error":{"message":"bad key sk-1234567890abcdef and Bearer tok_abcdefghij1234"}}`))
	if strings.Contains(redacted, "1234567890") || strings.Contains(redacted, "tok_abcdefghij") {
		t.Fatalf("expected secrets to be redacted, got %q", redacted)
	}
	if got := extractUpstreamErrorDetail([]byte(`<!DOCTYPE html><html><body>502 Bad Gateway</body></html>`)); got != "" {
		t.Fatalf("expected HTML body to be suppressed, got %q", got)
	}
}

func TestCloudTranscribe402ReportsQuota(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = w.Write([]byte(`{"error":{"message":"insufficient funds"}}`))
	}))
	defer srv.Close()

	tmp, err := os.CreateTemp(t.TempDir(), "clip-*.mp3")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = tmp.WriteString("audio")
	_ = tmp.Close()

	client := NewClient(srv.URL)
	client.Model = "hy-asr-3.0-preview"
	client.APIKey = "sk-test"
	_, err = client.Transcribe(context.Background(), tmp.Name(), "en")
	if err == nil || !strings.Contains(err.Error(), "额度不足") || !strings.Contains(err.Error(), "insufficient funds") {
		t.Fatalf("expected 402 quota error with detail, got: %v", err)
	}
}
