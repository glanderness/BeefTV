package modelcatalog

import (
	"context"
	"encoding/json"
	"sync"
)

// ParseAssistantConfigSnapshot decodes a raw local provider config JSON payload
// into an AssistantConfigSnapshot carrying the snapshot revision.
func ParseAssistantConfigSnapshot(body []byte, revision int64) (AssistantConfigSnapshot, error) {
	var snapshot AssistantConfigSnapshot
	if err := json.Unmarshal(body, &snapshot); err != nil {
		return snapshot, AssistantUnavailable(AssistantReasonModelNotConfigured, "本地模型配置无法解析")
	}
	snapshot.Revision = revision
	return snapshot, nil
}

// SessionConfigCache caches local/web provider config bytes, decoded assistant
// snapshots, and sanitized public model catalogs for the lifetime of a single
// operation session so batch proposals and confirmations avoid N+1 disk reads
// or repeated catalog builds.
type SessionConfigCache struct {
	mu                   sync.Mutex
	localConfigLoaded    bool
	localConfigBody      []byte
	localConfigRevision  int64
	webConfigLoaded      bool
	webConfigUserID      string
	webConfigBody        []byte
	assistantSnapLoaded  bool
	assistantSnapWebMode bool
	assistantSnapUserID  string
	assistantSnap        AssistantConfigSnapshot
	catalogLoaded        bool
	catalogLocalMode     bool
	catalog              *CatalogResponse
}

func (c *SessionConfigCache) loadLocalLocked(load func() ([]byte, int64, error)) ([]byte, int64, error) {
	if c.localConfigLoaded {
		return c.localConfigBody, c.localConfigRevision, nil
	}
	body, revision, err := load()
	if err != nil {
		return nil, 0, err
	}
	c.localConfigBody = body
	c.localConfigRevision = revision
	c.localConfigLoaded = true
	return body, revision, nil
}

// LocalConfig returns the cached raw local provider config JSON, invoking load
// at most once per cache instance on success.
func (c *SessionConfigCache) LocalConfig(load func() ([]byte, int64, error)) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	body, _, err := c.loadLocalLocked(load)
	return body, err
}

// WebConfig returns the cached web-mode provider config JSON for userID.
func (c *SessionConfigCache) WebConfig(ctx context.Context, userID string, load func(context.Context, string) ([]byte, error)) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.webConfigLoaded && c.webConfigUserID == userID {
		return c.webConfigBody, nil
	}
	body, err := load(ctx, userID)
	if err != nil {
		return nil, err
	}
	c.webConfigBody = body
	c.webConfigUserID = userID
	c.webConfigLoaded = true
	return body, nil
}

// AssistantSnapshot returns the cached AssistantConfigSnapshot for desktop or
// web mode. In desktop mode it reuses the cached raw local config bytes without
// re-reading disk.
func (c *SessionConfigCache) AssistantSnapshot(
	ctx context.Context,
	userID string,
	webMode bool,
	loadWeb func(context.Context, string) (AssistantConfigSnapshot, error),
	loadLocal func() ([]byte, int64, error),
) (AssistantConfigSnapshot, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.assistantSnapLoaded && c.assistantSnapWebMode == webMode && c.assistantSnapUserID == userID {
		return c.assistantSnap, nil
	}
	if webMode {
		snapshot, err := loadWeb(ctx, userID)
		if err != nil {
			return snapshot, err
		}
		c.assistantSnap = snapshot
		c.assistantSnapWebMode = true
		c.assistantSnapUserID = userID
		c.assistantSnapLoaded = true
		return snapshot, nil
	}
	body, revision, err := c.loadLocalLocked(loadLocal)
	if err != nil {
		return AssistantConfigSnapshot{}, AssistantUnavailable(AssistantReasonModelNotConfigured, "本地模型配置不可读")
	}
	snapshot, err := ParseAssistantConfigSnapshot(body, revision)
	if err != nil {
		return snapshot, err
	}
	c.assistantSnap = snapshot
	c.assistantSnapWebMode = false
	c.assistantSnapUserID = userID
	c.assistantSnapLoaded = true
	return snapshot, nil
}

// Catalog returns the cached sanitized model catalog for either local desktop
// mode (built from the cached local provider snapshot) or hosted/web mode.
func (c *SessionConfigCache) Catalog(
	localMode bool,
	loadLocal func() ([]byte, int64, error),
	lookupWorkflow WorkflowLookup,
	loadHosted func() (*CatalogResponse, error),
) (*CatalogResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.catalogLoaded && c.catalogLocalMode == localMode {
		return c.catalog, nil
	}
	var (
		catalog *CatalogResponse
		err     error
	)
	if localMode {
		body, _, loadErr := c.loadLocalLocked(loadLocal)
		if loadErr != nil {
			return nil, loadErr
		}
		catalog, err = PublicCatalogFromLocalSnapshot(body, lookupWorkflow)
	} else {
		catalog, err = loadHosted()
	}
	if err != nil {
		return nil, err
	}
	c.catalog = catalog
	c.catalogLocalMode = localMode
	c.catalogLoaded = true
	return catalog, nil
}

// ResolveAssistantGenerationModel resolves a generation model choice using the
// session-cached assistant config snapshot.
func (c *SessionConfigCache) ResolveAssistantGenerationModel(
	ctx context.Context,
	userID string,
	webMode bool,
	kind string,
	selectedModel string,
	loadWeb func(context.Context, string) (AssistantConfigSnapshot, error),
	loadLocal func() ([]byte, int64, error),
) (display, modelKey string, revision int64, kindMismatch bool, err error) {
	snapshot, err := c.AssistantSnapshot(ctx, userID, webMode, loadWeb, loadLocal)
	if err != nil {
		return "", "", 0, false, err
	}
	choice := ResolveAssistantGenerationModel(snapshot, kind, selectedModel)
	return choice.Display, choice.ModelKey, snapshot.Revision, choice.KindMismatch, nil
}
