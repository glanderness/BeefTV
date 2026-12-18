package generation

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
)

func happyWanPrime4KCapability() *modelcatalog.VideoCapabilityConfig {
	return &modelcatalog.VideoCapabilityConfig{
		Duration: modelcatalog.VideoDurationConfig{
			Selection: "enum",
			Values:    []int{-1, 2, 5, 10, 45},
			Default:   5,
		},
		Ratios:            []string{"adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"},
		DefaultRatio:      "16:9",
		Resolutions:       []string{"480p", "720p", "1080p", "4k"},
		DefaultResolution: "720p",
		Operations:        []string{"text_to_video", "image_to_video", "reference_to_video"},
		DefaultOperation:  "text_to_video",
		Controls: &modelcatalog.VideoGenerationControlsCapability{
			DynamicRange:            []string{"sdr", "hdr"},
			DynamicRangeResolutions: []string{"4k"},
			FourKRatios:             []string{"UHD", "DCI"},
		},
	}
}

func TestManagedVideoDynamicRangeForwarding(t *testing.T) {
	version := "cap-v1"
	capPrime := happyWanPrime4KCapability()

	input := Input{
		Mode:   "video",
		Prompt: "4K HDR 雪山日落",
		Config: Config{
			Model:                    "happywan-prime",
			Size:                     "UHD",
			VQuality:                 "4k",
			VideoSeconds:             "5",
			VideoDynamicRange:        "hdr",
			VideoCapabilitiesVersion: &version,
		},
		VideoCapability: capPrime,
	}
	intent := managedLegacyVideoInput(input)
	if intent.DynamicRange != "hdr" {
		t.Fatalf("expected DynamicRange=hdr, got %q", intent.DynamicRange)
	}
	body, err := beeftv.LegacyVideoBody(intent)
	if err != nil {
		t.Fatalf("LegacyVideoBody: %v", err)
	}
	if body["dynamic_range"] != "hdr" {
		t.Fatalf("expected wire dynamic_range=hdr, got %#v", body["dynamic_range"])
	}

	// Non-4k resolution must drop HDR AND sanitize UHD -> 16:9.
	input1080 := input
	input1080.Config.VQuality = "1080p"
	got1080 := managedLegacyVideoInput(input1080)
	if got1080.DynamicRange != "" || got1080.AspectRatio != "16:9" {
		t.Fatalf("expected HDR dropped and UHD->16:9 on 1080p, got dr=%q ratio=%q", got1080.DynamicRange, got1080.AspectRatio)
	}

	// Edit operation (extend) must sanitize DCI -> 16:9 even at 4k.
	inputExtend := input
	inputExtend.Config.Size = "DCI"
	inputExtend.Metadata = map[string]any{"videoEditOperation": "extend"}
	if got := managedLegacyVideoInput(inputExtend).AspectRatio; got != "16:9" {
		t.Fatalf("expected extend op to sanitize DCI->16:9, got %q", got)
	}

	// Explicit SDR overrides stale metadata.
	inputSDR := input
	inputSDR.Config.VideoDynamicRange = "sdr"
	inputSDR.Metadata = map[string]any{"videoDynamicRange": "hdr"}
	if got := managedLegacyVideoInput(inputSDR).DynamicRange; got != "" {
		t.Fatalf("expected explicit sdr to override metadata, got %q", got)
	}

	// Nil capability fails closed for both HDR and UHD.
	inputNilCap := input
	inputNilCap.VideoCapability = nil
	gotNil := managedLegacyVideoInput(inputNilCap)
	if gotNil.DynamicRange != "" || gotNil.AspectRatio != "16:9" {
		t.Fatalf("expected nil capability to fail closed, got dr=%q ratio=%q", gotNil.DynamicRange, gotNil.AspectRatio)
	}
}

type managedBeefTVWireConfigPort struct {
	profile *VideoCapabilityConfig
}

func (p managedBeefTVWireConfigPort) Resolve(cfg Config) (Config, error) { return cfg, nil }
func (p managedBeefTVWireConfigPort) ApplyCapabilities(_ context.Context, input *Input) error {
	input.VideoCapability = p.profile
	return nil
}
func (p managedBeefTVWireConfigPort) SyncArkPrivateAssets(context.Context, string, *Input) error {
	return nil
}

func TestRunManagedVideoTaskDynamicRangeAndFourKRatioWire(t *testing.T) {
	capPrime := happyWanPrime4KCapability()
	capPrime.Operations = append(capPrime.Operations, "extend")

	// Strict task parameter validation rejects UHD at 1080p and DCI on extend.
	for _, tc := range []struct {
		name string
		res  string
		size string
		op   string
	}{
		{"1080p rejects UHD", "1080p", "UHD", "text_to_video"},
		{"extend rejects DCI at 4k", "4k", "DCI", "extend"},
	} {
		err := validateVideoTaskParameters(capPrime, Input{
			Mode:     "video",
			Metadata: map[string]any{"videoEditOperation": tc.op},
			Config:   Config{Model: "happywan-prime", VQuality: tc.res, Size: tc.size, VideoSeconds: "5"},
		})
		if err == nil {
			t.Fatalf("%s: expected validateVideoTaskParameters error", tc.name)
		}
	}

	cases := []struct {
		name         string
		resolution   string
		ratio        string
		dynamicRange string
		operation    string
		wantDR       string
		wantRatio    string
	}{
		{name: "4k hdr uhd t2v", resolution: "4k", ratio: "UHD", dynamicRange: "hdr", wantDR: "hdr", wantRatio: "UHD"},
		{name: "4k sdr dci t2v", resolution: "4k", ratio: "DCI", dynamicRange: "sdr", wantDR: "", wantRatio: "DCI"},
		{name: "1080p strips hdr and uhd", resolution: "1080p", ratio: "UHD", dynamicRange: "hdr", wantDR: "", wantRatio: "16:9"},
		{name: "extend strips dci at 4k", resolution: "4k", ratio: "DCI", dynamicRange: "hdr", operation: "extend", wantDR: "hdr", wantRatio: "16:9"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotReq beeftv.MediaRequest
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/v1/models":
					w.Header().Set("Content-Type", "application/json")
					w.Header().Set(beeftv.MediaProtocolHeader, beeftv.MediaProtocolVersion)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"media_protocol": beeftv.MediaDiscovery{
							Version:              beeftv.MediaProtocolVersion,
							SupportedMediaTypes:  []string{"video"},
							TaskSubmitURL:        "/v1/media/tasks",
							TaskQueryURLTemplate: "/v1/media/tasks/{task_ref}",
							UploadsURL:           "/v1/media/uploads",
						},
						"data": []any{},
					})
				case r.Method == http.MethodPost && r.URL.Path == "/v1/media/tasks":
					if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
						t.Error(err)
					}
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"task_ref":      gotReq.TaskRef,
						"media_type":    "video",
						"status":        "completed",
						"outputs":       []any{map[string]any{"kind": "video", "url": "http://" + r.Host + "/out.mp4"}},
						"billing_state": "settled",
						"usage_state":   "completed",
					})
				case r.Method == http.MethodGet && r.URL.Path == "/out.mp4":
					w.Header().Set("Content-Type", "video/mp4")
					_, _ = w.Write([]byte("mp4-bytes"))
				default:
					http.NotFound(w, r)
				}
			}))
			defer server.Close()

			input := Input{
				Mode:     "video",
				Prompt:   "雪山湖面 4K 航拍",
				Metadata: map[string]any{},
				Config: Config{
					CredentialRef:        beeftv.CredentialRef,
					MediaProtocolVersion: beeftv.MediaProtocolVersion,
					BaseURL:              server.URL,
					APIKey:               "fixture",
					Model:                "happywan-prime",
					VQuality:             tc.resolution,
					Size:                 tc.ratio,
					VideoSeconds:         "5",
					VideoDynamicRange:    tc.dynamicRange,
				},
			}
			if tc.operation != "" {
				input.Metadata["videoEditOperation"] = tc.operation
			}
			ctx := WithSubmissionKey(WithEndpoints(context.Background(), Endpoints{BeefTVVideoBaseURL: server.URL}), "dr-wire-"+tc.name)
			ctx = WithRuntime(ctx, Runtime{
				Config:       managedBeefTVWireConfigPort{profile: capPrime},
				ManagedMedia: &managedVideoWireMediaPort{},
			})
			client := managedMediaClient(ctx, input.Config)
			if _, err := runManagedVideoTask(ctx, client, input); err != nil {
				t.Fatalf("runManagedVideoTask failed: %v", err)
			}
			rawDR, hasDR := gotReq.Options["dynamic_range"]
			if tc.wantDR == "" {
				if hasDR {
					t.Fatalf("expected dynamic_range omitted, got %#v", rawDR)
				}
			} else if rawDR != tc.wantDR {
				t.Fatalf("dynamic_range=%#v, want %q", rawDR, tc.wantDR)
			}
			if gotReq.Options["aspect_ratio"] != tc.wantRatio {
				t.Fatalf("aspect_ratio=%#v, want %q", gotReq.Options["aspect_ratio"], tc.wantRatio)
			}
		})
	}
}
