package topaz

import "testing"

func TestOfficialUpscaleParameters(t *testing.T) {
	modes := Modes()
	for _, mode := range modes {
		r := Request{ResourceID: "owned", ChannelID: "beeftv", Mode: mode.Mode, Model: mode.Models[0], Scale: 2, OutputFormat: mode.OutputFormats[0]}
		if _, err := ResolveModelID(r, mode.MediaType, modes); err != nil {
			t.Fatal(err)
		}
		if ModelID(r.Model) == "" {
			t.Fatal("missing official model mapping")
		}
		r.ChannelID = "fal"
		if _, err := ResolveModelID(r, mode.MediaType, modes); err == nil {
			t.Fatal("direct provider credential accepted")
		}
		r.ChannelID, r.Scale = "beeftv", 1.5
		if _, err := ResolveModelID(r, mode.MediaType, modes); err == nil {
			t.Fatal("unsupported fractional scale accepted")
		}
	}
}

func TestValidateWithModesTargetShortEdgeByBillingMode(t *testing.T) {
	modes := []Mode{
		{
			MediaType:     "video",
			Mode:          "generative",
			Models:        []string{"selfhosted-video", "mps-video", "invoice-video"},
			ModelOptions: []ModelOption{
				{ID: "selfhosted-video", Label: "Self-Hosted Video", BillingMode: "selfhosted_fixed_cny"},
				{ID: "mps-video", Label: "MPS Video", BillingMode: "mps_video_seconds"},
				{ID: "invoice-video", Label: "Invoice Video", BillingMode: "fal_invoice_cny"},
			},
			Scales:        []int{1, 2, 3, 4},
			OutputFormats: []string{"mp4"},
		},
		{
			MediaType:     "image",
			Mode:          "generative",
			Models:        []string{"selfhosted-image"},
			ModelOptions:  []ModelOption{{ID: "selfhosted-image", Label: "Self-Hosted Image", BillingMode: "selfhosted_fixed_cny"}},
			Scales:        []int{1, 2, 3, 4},
			OutputFormats: []string{"png"},
		},
	}

	for _, tc := range []struct {
		name    string
		kind    string
		model   string
		target  int
		wantErr bool
	}{
		{name: "selfhosted video accepts 1080p target", kind: "video", model: "selfhosted-video", target: 1080},
		{name: "selfhosted video accepts 4k target", kind: "video", model: "selfhosted-video", target: 2160},
		{name: "mps video accepts 2k target", kind: "video", model: "mps-video", target: 1440},
		{name: "invoice video rejects targetShortEdge", kind: "video", model: "invoice-video", target: 1080, wantErr: true},
		{name: "selfhosted image rejects targetShortEdge", kind: "image", model: "selfhosted-image", target: 1080, wantErr: true},
		{name: "selfhosted image without targetShortEdge succeeds", kind: "image", model: "selfhosted-image", target: 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := Request{
				ResourceID:      "owned",
				ChannelID:       "beeftv",
				Mode:            "generative",
				Model:           tc.model,
				Scale:           2,
				TargetShortEdge: tc.target,
			}
			resolved, err := ResolveModelID(req, tc.kind, modes)
			if (err != nil) != tc.wantErr {
				t.Fatalf("ResolveModelID() err = %v, wantErr %v", err, tc.wantErr)
			}
			if !tc.wantErr && resolved != tc.model {
				t.Fatalf("resolved = %q, want %q", resolved, tc.model)
			}
		})
	}
}

func TestModesFromUpstreamForwardsPerModelMaxVideoSeconds(t *testing.T) {
	modes := ModesFromUpstream([]UpstreamModel{
		{ID: "short-model", Label: "Short", MediaType: "video", Mode: "generative", BillingMode: "selfhosted_fixed_cny", MaxVideoSeconds: 60},
		{ID: "long-model", Label: "Long", MediaType: "video", Mode: "generative", BillingMode: "mps_video_seconds", MaxVideoSeconds: 600},
		{ID: "negative-model", Label: "Neg", MediaType: "video", Mode: "precision", MaxVideoSeconds: -10},
	})
	if len(modes) != 2 {
		t.Fatalf("modes len = %d, want 2", len(modes))
	}
	if modes[0].ModelOptions[0].MaxVideoSeconds != 0 {
		t.Fatalf("negative MaxVideoSeconds was not clamped to 0: %+v", modes[0].ModelOptions[0])
	}
	if modes[1].ModelOptions[0].MaxVideoSeconds != 60 || modes[1].ModelOptions[1].MaxVideoSeconds != 600 {
		t.Fatalf("unexpected forwarded MaxVideoSeconds: %+v", modes[1].ModelOptions)
	}
}
