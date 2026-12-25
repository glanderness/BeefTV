package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

type stubMediaStatePort struct {
	mu   sync.Mutex
	sent bool
}

func (p *stubMediaStatePort) Sent(context.Context) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sent, nil
}

func (p *stubMediaStatePort) Begin(*http.Request) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sent {
		return true, nil
	}
	p.sent = true
	return false, nil
}

func TestMediaClientRequireManagedDeliveryHeaders(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	cases := []struct {
		name         string
		mediaType    string
		requireMgd   bool
		wantImageHdr string
		wantVideoHdr string
	}{
		{name: "image managed", mediaType: "image", requireMgd: true, wantImageHdr: "managed"},
		{name: "video managed", mediaType: "video", requireMgd: true, wantVideoHdr: "managed"},
		{name: "audio managed", mediaType: "audio", requireMgd: true, wantVideoHdr: "managed"},
		{name: "image desktop default", mediaType: "image", requireMgd: false},
		{name: "video desktop default", mediaType: "video", requireMgd: false},
		{name: "audio desktop default", mediaType: "audio", requireMgd: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var gotImageHdr, gotVideoHdr string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/v1/models":
					w.Header().Set(MediaProtocolHeader, MediaProtocolVersion)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"media_protocol": MediaDiscovery{
							Version:              MediaProtocolVersion,
							SupportedMediaTypes:  []string{"image", "video", "audio"},
							TaskSubmitURL:        "/v1/media/tasks",
							TaskQueryURLTemplate: "/v1/media/tasks/{task_ref}",
							UploadsURL:           "/v1/media/uploads",
						},
						"data": []any{
							map[string]any{
								"id":                         "test-model",
								"media_capabilities_version": "v1",
								"media_capabilities": map[string]any{
									tc.mediaType: map[string]any{
										"operations":     []string{"generate"},
										"options":        []string{},
										"max_outputs":    1,
										"output_formats": []string{"png"},
									},
								},
							},
						},
					})
				case r.Method == http.MethodPost && r.URL.Path == "/v1/media/tasks":
					gotImageHdr = r.Header.Get("X-Beeftv-Image-Delivery")
					gotVideoHdr = r.Header.Get("X-Beeftv-Video-Delivery")
					_ = json.NewEncoder(w).Encode(MediaTask{
						TaskRef:   "ref-1",
						MediaType: tc.mediaType,
						Status:    "completed",
						Outputs:   []MediaOutput{{Kind: tc.mediaType, URL: "http://" + r.Host + "/out"}},
					})
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()

			client := &MediaClient{
				BaseURL:                srv.URL,
				APIKey:                 "sk-test",
				AllowHTTPTest:          true,
				RequireManagedDelivery: tc.requireMgd,
				State:                  &stubMediaStatePort{},
			}
			_, err := client.Execute(context.Background(), MediaRequest{
				TaskRef:   "ref-1",
				MediaType: tc.mediaType,
				Model:     "test-model",
				Operation: "generate",
			}, nil)
			if err != nil {
				t.Fatalf("Execute failed: %v", err)
			}
			if gotImageHdr != tc.wantImageHdr {
				t.Fatalf("X-Beeftv-Image-Delivery = %q, want %q", gotImageHdr, tc.wantImageHdr)
			}
			if gotVideoHdr != tc.wantVideoHdr {
				t.Fatalf("X-Beeftv-Video-Delivery = %q, want %q", gotVideoHdr, tc.wantVideoHdr)
			}
		})
	}
}
