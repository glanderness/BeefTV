package beeftv

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

const defaultShowcaseCacheTTL = 60 * time.Second

type ShowcaseReplacementHint struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Value string `json:"value"`
}

type ShowcaseAuthor struct {
	Handle      string `json:"handle,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
}

type ShowcaseStarterAsset struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
	URL   string `json:"url"`
	Role  string `json:"role,omitempty"`
}

type ShowcaseCase struct {
	ID                 string                    `json:"id"`
	Slug               string                    `json:"slug,omitempty"`
	Category           string                    `json:"category"`
	Source             string                    `json:"source,omitempty"`
	Author             *ShowcaseAuthor           `json:"author,omitempty"`
	Kind               string                    `json:"kind,omitempty"`
	Mode               string                    `json:"mode,omitempty"`
	Title              string                    `json:"title"`
	Subtitle           string                    `json:"subtitle"`
	Badge              string                    `json:"badge,omitempty"`
	DurationLabel      string                    `json:"durationLabel"`
	Aspect             string                    `json:"aspect"`
	CoverVariant       string                    `json:"coverVariant"`
	PosterURL          string                    `json:"posterUrl"`
	PreviewVideoURL    string                    `json:"previewVideoUrl"`
	ReferenceVideoURL  string                    `json:"referenceVideoUrl,omitempty"`
	TemplateBundleURL  string                    `json:"templateBundleUrl,omitempty"`
	DefaultImageModel  string                    `json:"defaultImageModel"`
	DefaultVideoModel  string                    `json:"defaultVideoModel"`
	FeaturedModels     []string                  `json:"featuredModels,omitempty"`
	SeedReferenceVideo *bool                     `json:"seedReferenceVideo,omitempty"`
	HasAudio           *bool                     `json:"hasAudio,omitempty"`
	WorkflowSummary    string                    `json:"workflowSummary,omitempty"`
	StarterAssets      []ShowcaseStarterAsset    `json:"starterAssets,omitempty"`
	SkillID            string                    `json:"skillId"`
	SlotPlaceholder    string                    `json:"slotPlaceholder"`
	SlotMediaKind      string                    `json:"slotMediaKind,omitempty"`
	SlotLabel          string                    `json:"slotLabel,omitempty"`
	PromptTemplate     string                    `json:"promptTemplate"`
	ReplacementHints   []ShowcaseReplacementHint `json:"replacementHints"`
	SortOrder          int                       `json:"sortOrder,omitempty"`
}

type ShowcaseCatalogResult struct {
	Source     string         `json:"source"`
	Revision   string         `json:"revision,omitempty"`
	Categories []string       `json:"categories,omitempty"`
	Cases      []ShowcaseCase `json:"cases"`
}

type upstreamShowcaseEnvelope struct {
	Success bool `json:"success"`
	Data    struct {
		Revision   string         `json:"revision"`
		Categories []string       `json:"categories"`
		Cases      []ShowcaseCase `json:"cases"`
	} `json:"data"`
}

// FetchShowcaseCatalog retrieves the public showcase catalog from BeefTV (with a
// short memory cache) and gracefully returns an empty "offline" result if
// unreachable so the UI can fall back to its built-in showcase seeds.
func (s *Service) FetchShowcaseCatalog(ctx context.Context, forceRefresh bool) ShowcaseCatalogResult {
	now := time.Now()
	if s != nil {
		if s.now != nil {
			now = s.now()
		}
		s.mu.Lock()
		if !forceRefresh && len(s.showcaseCache.Cases) > 0 && now.Sub(s.showcaseFetchedAt) < defaultShowcaseCacheTTL {
			cached := cloneShowcaseResult(s.showcaseCache)
			s.mu.Unlock()
			return cached
		}
		origin := s.origin
		client := s.httpClient
		s.mu.Unlock()

		res, ok := fetchShowcaseCatalogFromOrigin(ctx, client, origin)
		if ok {
			s.mu.Lock()
			s.showcaseCache = cloneShowcaseResult(res)
			s.showcaseFetchedAt = now
			s.mu.Unlock()
			return res
		}
		s.mu.Lock()
		if len(s.showcaseCache.Cases) > 0 {
			stale := cloneShowcaseResult(s.showcaseCache)
			s.mu.Unlock()
			return stale
		}
		s.mu.Unlock()
		return ShowcaseCatalogResult{Source: "offline", Cases: []ShowcaseCase{}}
	}

	origin, _ := CanonicalOrigin("")
	res, ok := fetchShowcaseCatalogFromOrigin(ctx, defaultHTTPClient(nil), origin)
	if !ok {
		return ShowcaseCatalogResult{Source: "offline", Cases: []ShowcaseCase{}}
	}
	return res
}

func cloneShowcaseResult(in ShowcaseCatalogResult) ShowcaseCatalogResult {
	out := ShowcaseCatalogResult{
		Source:   in.Source,
		Revision: in.Revision,
		Cases:    make([]ShowcaseCase, len(in.Cases)),
	}
	if len(in.Categories) > 0 {
		out.Categories = append([]string(nil), in.Categories...)
	}
	for i, c := range in.Cases {
		copyCase := c
		if c.Author != nil {
			authorCopy := *c.Author
			copyCase.Author = &authorCopy
		}
		if c.SeedReferenceVideo != nil {
			seedCopy := *c.SeedReferenceVideo
			copyCase.SeedReferenceVideo = &seedCopy
		}
		if c.HasAudio != nil {
			audioCopy := *c.HasAudio
			copyCase.HasAudio = &audioCopy
		}
		if len(c.FeaturedModels) > 0 {
			copyCase.FeaturedModels = append([]string(nil), c.FeaturedModels...)
		}
		if len(c.StarterAssets) > 0 {
			copyCase.StarterAssets = append([]ShowcaseStarterAsset(nil), c.StarterAssets...)
		}
		if len(c.ReplacementHints) > 0 {
			copyCase.ReplacementHints = append([]ShowcaseReplacementHint(nil), c.ReplacementHints...)
		} else {
			copyCase.ReplacementHints = []ShowcaseReplacementHint{}
		}
		out.Cases[i] = copyCase
	}
	return out
}

func fetchShowcaseCatalogFromOrigin(ctx context.Context, client *http.Client, origin string) (ShowcaseCatalogResult, bool) {
	base := ProviderBaseURL(origin)
	if base == "" {
		return ShowcaseCatalogResult{}, false
	}
	if client == nil {
		client = &http.Client{Timeout: 4 * time.Second}
	}
	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/beeftv/showcase", nil)
	if err != nil {
		return ShowcaseCatalogResult{}, false
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return ShowcaseCatalogResult{}, false
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ShowcaseCatalogResult{}, false
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return ShowcaseCatalogResult{}, false
	}
	var env upstreamShowcaseEnvelope
	if err := json.Unmarshal(body, &env); err != nil || !env.Success {
		return ShowcaseCatalogResult{}, false
	}
	cases := make([]ShowcaseCase, 0, len(env.Data.Cases))
	for _, item := range env.Data.Cases {
		if strings.TrimSpace(item.ID) == "" || strings.TrimSpace(item.Title) == "" || strings.TrimSpace(item.PreviewVideoURL) == "" {
			continue
		}
		if item.ReplacementHints == nil {
			item.ReplacementHints = []ShowcaseReplacementHint{}
		}
		cases = append(cases, item)
	}
	return ShowcaseCatalogResult{
		Source:     "server",
		Revision:   strings.TrimSpace(env.Data.Revision),
		Categories: env.Data.Categories,
		Cases:      cases,
	}, true
}
