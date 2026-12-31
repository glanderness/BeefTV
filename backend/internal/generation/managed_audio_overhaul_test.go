package generation

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
)

func TestManagedAudioForwardsEmotionRefTextLanguageAndClampsPitch(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set(beeftv.MediaProtocolHeader, beeftv.MediaProtocolVersion)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"media_protocol":{"version":"managed-media-v1","supported_media_types":["audio"],"task_submit_url":"/v1/media/tasks","task_query_url_template":"/v1/media/tasks/{task_ref}","uploads_url":"/v1/media/uploads"},
				"data":[
					{
						"id":"minimax-speech-2.8-hd",
						"media_capabilities_version":"media-v1",
						"media_capabilities":{
							"audio":{
								"operations":["synthesize"],
								"options":["voice","speed","pitch","volume","emotion"],
								"reference_kinds":[],
								"max_outputs":1,
								"output_formats":["mp3"],
								"controls":{
									"voice":{"type":"string","enum":["male-qn-qingse","female-shaonv"],"default":"male-qn-qingse","required":true},
									"speed":{"type":"number","min":0.5,"max":2,"default":1},
									"pitch":{"type":"number","min":-12,"max":12,"default":0},
									"volume":{"type":"number","min":0.1,"max":10,"default":1},
									"emotion":{"type":"string","enum":["happy","calm","whisper"]}
								}
							}
						}
					},
					{
						"id":"qwen3-tts-beeftv",
						"media_capabilities_version":"media-v1",
						"media_capabilities":{
							"audio":{
								"operations":["synthesize"],
								"options":[],
								"reference_kinds":["audio"],
								"max_outputs":1,
								"output_formats":["mp3"],
								"controls":{
									"voice":{"type":"string","enum":["auto","vivian"],"default":"vivian"},
									"speed":{"type":"number","min":0.5,"max":2,"default":1},
									"instructions":{"type":"string","max_chars":500},
									"ref_text":{"type":"string","max_chars":500},
									"language":{"type":"string"}
								}
							}
						}
					}
				]
			}`))
		case "/v1/media/tasks":
			captured = map[string]any{}
			if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
				t.Fatalf("decode task body: %v", err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"task_ref":"` + captured["task_ref"].(string) + `","media_type":"audio","status":"completed","billing_state":"settled","outputs":[{"kind":"audio","url":"http://` + r.Host + `/audio.mp3","mime_type":"audio/mpeg"}]}`))
		default:
			if r.URL.Path == "/audio.mp3" {
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = w.Write([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"))
				return
			}
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	baseCtx := WithRuntime(context.Background(), Runtime{
		ManagedMedia: stubManagedMediaState{},
		Receipts:     &recordingReceipts{},
		Endpoints:    Endpoints{BeefTVVideoBaseURL: server.URL},
	})
	client := managedMediaClient(baseCtx, Config{BaseURL: server.URL, APIKey: "test-key"})

	// 1. MiniMax: forwards emotion, drops unsupported instructions, rounds pitch (1.6 -> 2), clamps volume (25 -> 10).
	ctxMinimax := WithSubmissionKey(baseCtx, "task-minimax-emotion")
	if _, err := runManagedAudioTask(ctxMinimax, client, Input{
		Mode:   "audio",
		Prompt: "今晚月色真美",
		Config: Config{
			BaseURL:           server.URL,
			APIKey:            "test-key",
			Model:             "minimax-speech-2.8-hd",
			AudioVoice:        "female-shaonv",
			AudioEmotion:      "whisper",
			AudioSpeed:        "3.0",
			AudioPitch:        "1.6",
			AudioVolume:       "25",
			AudioInstructions: "should be dropped for minimax",
		},
	}); err != nil {
		t.Fatalf("minimax runManagedAudioTask failed: %v", err)
	}
	opts, _ := captured["options"].(map[string]any)
	if opts["emotion"] != "whisper" {
		t.Fatalf("expected emotion=whisper, got %#v", opts)
	}
	if _, leaked := opts["instructions"]; leaked {
		t.Fatalf("instructions must be dropped when unsupported: %#v", opts)
	}
	if opts["pitch"] != float64(2) {
		t.Fatalf("expected pitch rounded to 2, got %#v", opts["pitch"])
	}
	if opts["speed"] != float64(2) || opts["volume"] != float64(10) {
		t.Fatalf("expected clamped speed=2 & volume=10, got %#v", opts)
	}

	// 2. Qwen3-TTS (controls-only declaration): forwards ref_text and language, drops unsupported emotion.
	ctxQwen := WithSubmissionKey(baseCtx, "task-qwen-reftext")
	if _, err := runManagedAudioTask(ctxQwen, client, Input{
		Mode:   "audio",
		Prompt: "你好，我是克隆声音",
		Config: Config{
			BaseURL:       server.URL,
			APIKey:        "test-key",
			Model:         "qwen3-tts-beeftv",
			AudioVoice:    "auto",
			AudioEmotion:  "happy",
			AudioRefText:  "这是参考音频原文",
			AudioLanguage: "Chinese",
		},
	}); err != nil {
		t.Fatalf("qwen3 runManagedAudioTask failed: %v", err)
	}
	optsQwen, _ := captured["options"].(map[string]any)
	if optsQwen["ref_text"] != "这是参考音频原文" || optsQwen["language"] != "Chinese" {
		t.Fatalf("expected ref_text & language forwarded, got %#v", optsQwen)
	}
	if _, leaked := optsQwen["emotion"]; leaked {
		t.Fatalf("emotion must be dropped on qwen3-tts: %#v", optsQwen)
	}
	if _, leaked := optsQwen["voice"]; leaked {
		t.Fatalf("voice=auto must normalize to omitted voice: %#v", optsQwen)
	}
}

func TestManagedAudioMurekaMusicV95ForwardsOptionsAndRejectsMultiRefs(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")

	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			w.Header().Set(beeftv.MediaProtocolHeader, beeftv.MediaProtocolVersion)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{
				"media_protocol":{"version":"managed-media-v1","supported_media_types":["audio"],"task_submit_url":"/v1/media/tasks","task_query_url_template":"/v1/media/tasks/{task_ref}","uploads_url":"/v1/media/uploads"},
				"data":[{
					"id":"mureka-music-v9.5",
					"media_capabilities_version":"media-v1",
					"media_capabilities":{
						"audio":{
							"operations":["generate"],
							"options":["lyrics","is_instrumental","gender","styles","duration","audio_start","audio_end"],
							"reference_kinds":["audio","image","video"],
							"max_outputs":1,
							"output_formats":["mp3"],
							"controls":{
								"lyrics":{"type":"string","max_chars":5000,"required_when":{"reference_kind":"audio"}},
								"is_instrumental":{"type":"boolean"},
								"gender":{"type":"string","enum":["female","male"]},
								"styles":{"type":"array","enum":["pop","rock","jazz"]},
								"duration":{"type":"number","min":120,"max":300},
								"audio_start":{"type":"number","min":0},
								"audio_end":{"type":"number","min":1},
								"audio_urls":{"type":"array","max":1},
								"image_urls":{"type":"array","max":1},
								"video_urls":{"type":"array","max":1}
							}
						}
					}
				}]
			}`))
		case "/v1/media/tasks":
			captured = map[string]any{}
			if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
				t.Fatalf("decode task body: %v", err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"task_ref":"` + captured["task_ref"].(string) + `","media_type":"audio","status":"completed","billing_state":"settled","outputs":[{"kind":"audio","url":"http://` + r.Host + `/audio.mp3","mime_type":"audio/mpeg"}]}`))
		default:
			if r.URL.Path == "/audio.mp3" {
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = w.Write([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"))
				return
			}
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	baseCtx := WithRuntime(context.Background(), Runtime{
		ManagedMedia: stubManagedMediaState{},
		Receipts:     &recordingReceipts{},
		Endpoints:    Endpoints{BeefTVVideoBaseURL: server.URL},
	})
	client := managedMediaClient(baseCtx, Config{BaseURL: server.URL, APIKey: "test-key"})

	ctx := WithSubmissionKey(baseCtx, "task-mureka-v95-options")
	if _, err := runManagedAudioTask(ctx, client, Input{
		Mode:   "audio",
		Prompt: "华语抒情流行，温暖男声",
		Config: Config{
			BaseURL: server.URL,
			APIKey:  "test-key",
			Model:   "mureka-music-v9.5",
		},
		Metadata: map[string]any{
			"audioOperation": "generate",
			"audioLyrics":    "[Verse]\n夜晚霓虹照亮街头",
			"audioGender":    "male",
			"audioDuration":  float64(180),
			"audioStyles":    []string{"pop"},
		},
	}); err != nil {
		t.Fatalf("mureka runManagedAudioTask failed: %v", err)
	}
	opts, _ := captured["options"].(map[string]any)
	if opts["lyrics"] != "[Verse]\n夜晚霓虹照亮街头" || opts["gender"] != "male" || opts["duration"] != float64(180) {
		t.Fatalf("expected lyrics/gender/duration forwarded, got %#v", opts)
	}

	// Reject out-of-range duration below capability control min (120) or above max (300)
	for _, badDur := range []any{float64(0), float64(-5), float64(30), float64(60), float64(119), float64(301), "abc", float64(150.5)} {
		ctxBadDur := WithSubmissionKey(baseCtx, "task-mureka-v95-bad-dur")
		_, err := runManagedAudioTask(ctxBadDur, client, Input{
			Mode:     "audio",
			Prompt:   "pop",
			Config:   Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
			Metadata: map[string]any{"audioOperation": "generate", "audioLyrics": "[Verse]\n星光", "audioDuration": badDur},
		})
		if err == nil {
			t.Fatalf("expected invalid duration error for %#v", badDur)
		}
		var userErr PreparationUserError
		if !errors.As(err, &userErr) || userErr.Category != CategoryInvalidParams {
			t.Fatalf("expected CategoryInvalidParams for %#v, got %#v", badDur, err)
		}
	}

	// Accept boundary durations (120, 300) and empty string (omitted -> auto)
	for _, okDur := range []any{float64(120), float64(300), ""} {
		ctxBoundary := WithSubmissionKey(baseCtx, "task-mureka-v95-boundary-dur")
		if _, err := runManagedAudioTask(ctxBoundary, client, Input{
			Mode:     "audio",
			Prompt:   "pop",
			Config:   Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
			Metadata: map[string]any{"audioOperation": "generate", "audioLyrics": "[Verse]\n星光", "audioDuration": okDur},
		}); err != nil {
			t.Fatalf("expected boundary duration %#v to pass, got %v", okDur, err)
		}
		bOpts, _ := captured["options"].(map[string]any)
		if okDur == "" {
			if _, exists := bOpts["duration"]; exists {
				t.Fatalf("expected empty duration to be omitted, got %#v", bOpts)
			}
		} else if bOpts["duration"] != okDur {
			t.Fatalf("expected duration %#v forwarded, got %#v", okDur, bOpts["duration"])
		}
	}

	// Reject missing lyrics on remix (reference_kind=audio matches required_when) before upload
	ctxMissingLyrics := WithSubmissionKey(baseCtx, "task-mureka-v95-missing-lyrics")
	if _, err := runManagedAudioTask(ctxMissingLyrics, client, Input{
		Mode:            "audio",
		Prompt:          "mandarin pop ballad",
		Config:          Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
		ReferenceAudios: []Media{{DataURL: "https://example.com/a.mp3"}},
		Metadata:        map[string]any{"audioOperation": "generate"},
	}); err == nil {
		t.Fatal("expected error when lyrics is empty in remix mode")
	} else {
		var userErr PreparationUserError
		if !errors.As(err, &userErr) || userErr.Category != CategoryInvalidParams || !strings.Contains(userErr.Reason, "新歌词") {
			t.Fatalf("expected invalid params missing lyrics error, got %#v", err)
		}
	}

	// Validate audioMusicMode against actual references and lyrics.
	for _, tc := range []struct {
		name      string
		metadata  map[string]any
		audios    []Media
		images    []Media
		wantError string
	}{
		{
			name:      "remix without audio ref",
			metadata:  map[string]any{"audioOperation": "generate", "audioMusicMode": "remix", "audioLyrics": "[Verse]\n新歌词"},
			wantError: "改词翻唱模式需要连接 1 段参考音频",
		},
		{
			name:      "soundtrack without visual ref",
			metadata:  map[string]any{"audioOperation": "generate", "audioMusicMode": "soundtrack"},
			wantError: "画面配乐模式需要连接 1 张图片或 1 段视频",
		},
		{
			name:      "instrumental with lyrics",
			metadata:  map[string]any{"audioOperation": "generate", "audioMusicMode": "instrumental", "audioLyrics": "[Verse]\n不该有词"},
			wantError: "纯音乐模式不支持填写歌词",
		},
		{
			name:      "invalid mode name",
			metadata:  map[string]any{"audioOperation": "generate", "audioMusicMode": "podcast"},
			wantError: "不支持的音乐模式",
		},
	} {
		ctxMode := WithSubmissionKey(baseCtx, "task-mureka-v95-mode-"+tc.name)
		_, err := runManagedAudioTask(ctxMode, client, Input{
			Mode:            "audio",
			Prompt:          "pop",
			Config:          Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
			ReferenceAudios: tc.audios,
			ReferenceImages: tc.images,
			Metadata:        tc.metadata,
		})
		if err == nil {
			t.Fatalf("%s: expected error containing %q", tc.name, tc.wantError)
		}
		var userErr PreparationUserError
		if !errors.As(err, &userErr) || userErr.Category != CategoryInvalidParams || !strings.Contains(userErr.Reason, tc.wantError) {
			t.Fatalf("%s: expected invalid params %q, got %#v", tc.name, tc.wantError, err)
		}
	}

	// Reject >1 mixed references on generate
	ctxMulti := WithSubmissionKey(baseCtx, "task-mureka-v95-multi-ref")
	if _, err := runManagedAudioTask(ctxMulti, client, Input{
		Mode:   "audio",
		Prompt: "pop",
		Config: Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
		ReferenceAudios: []Media{{DataURL: "https://example.com/a.mp3"}},
		ReferenceImages: []Media{{DataURL: "https://example.com/b.png"}},
		Metadata:        map[string]any{"audioOperation": "generate"},
	}); err == nil {
		t.Fatal("expected error when >1 reference is passed to mureka-music-v9.5 generate")
	}

	// Instrumental mode accepts trivial placeholder lyrics and omits lyrics upstream.
	for _, placeholder := range []string{"[Instrumental]", "instrumental", "(instrumental)", "no lyrics", "无", "纯音乐"} {
		captured = nil
		ctxPlaceholder := WithSubmissionKey(baseCtx, "task-mureka-v95-placeholder-"+placeholder)
		if _, err := runManagedAudioTask(ctxPlaceholder, client, Input{
			Mode:     "audio",
			Prompt:   "ambient synth score",
			Config:   Config{BaseURL: server.URL, APIKey: "test-key", Model: "mureka-music-v9.5"},
			Metadata: map[string]any{"audioOperation": "generate", "audioMusicMode": "instrumental", "audioLyrics": placeholder},
		}); err != nil {
			t.Fatalf("expected placeholder %q to be allowed in instrumental mode, got %v", placeholder, err)
		}
		if opts, ok := captured["options"].(map[string]any); ok {
			if _, hasLyrics := opts["lyrics"]; hasLyrics {
				t.Fatalf("expected lyrics omitted upstream for placeholder %q, got %#v", placeholder, opts)
			}
		}
	}
}
