package beeftv

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"infinite-canvas/backend/internal/channelurl"
	"infinite-canvas/backend/internal/modelcatalog"
)

const webCatalogCacheTTL = 2 * time.Minute

type cachedWebCatalog struct {
	fetchedAt time.Time
	list      []CatalogModel
	models    map[string]CatalogModel
}

type requestCredentialContextKey struct{}

// WebOptions configures a stateless multi-tenant BeefTV Service for ProfileWeb.
// It never loads or mutates local disk state (beeftv-connection.json or
// local-model-config.json) and resolves credentials exclusively from ctx.
type WebOptions struct {
	Origin                string
	HTTPClient            *http.Client
	ClientVersion         string
	ResolveUserCredential func(ctx context.Context, userID, teamID string) (Credential, error)
}

// NewWebService creates a stateless BeefTV Service bound to ProfileWeb.
func NewWebService(opts WebOptions) (*Service, error) {
	origin, err := CanonicalOrigin(opts.Origin)
	if err != nil {
		return nil, err
	}
	hostname, _ := os.Hostname()
	if strings.TrimSpace(hostname) == "" {
		hostname = "BeefTV-Web"
	}
	clientVersion := strings.TrimSpace(opts.ClientVersion)
	if clientVersion == "" {
		clientVersion = "web"
	}
	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = defaultHTTPClient(nil)
	}
	lifecycle, shutdown := context.WithCancel(context.Background())
	return &Service{
		webMode:         true,
		resolveUserCred: opts.ResolveUserCredential,
		origin:          origin,
		httpClient:    httpClient,
		now:           time.Now,
		clientVersion: clientVersion,
		hostname:      hostname,
		lifecycle:     lifecycle,
		shutdown:      shutdown,
		state: persistedState{
			SchemaVersion:       connectionSchema,
			Status:              StateConnected,
			AuthorizationOrigin: origin,
			ProviderBaseURL:     origin,
		},
	}, nil
}

// IsWebMode reports whether this Service operates in stateless per-request ProfileWeb mode.
func (s *Service) IsWebMode() bool {
	return s != nil && s.webMode
}

// WithRequestCredential attaches a per-request tenant credential to ctx.
func WithRequestCredential(ctx context.Context, cred Credential) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	cred.APIKey = strings.TrimSpace(cred.APIKey)
	cred.BaseURL = strings.TrimSpace(cred.BaseURL)
	cred.ActiveTeamID = strings.TrimSpace(cred.ActiveTeamID)
	return context.WithValue(ctx, requestCredentialContextKey{}, cred)
}

// RequestCredentialFromContext returns the per-request tenant credential attached to ctx.
func RequestCredentialFromContext(ctx context.Context) (Credential, bool) {
	if ctx == nil {
		return Credential{}, false
	}
	cred, ok := ctx.Value(requestCredentialContextKey{}).(Credential)
	if !ok || strings.TrimSpace(cred.APIKey) == "" {
		return Credential{}, false
	}
	if cred.BaseURL == "" {
		cred.BaseURL = ProductionOrigin
	}
	return cred, true
}

// ResolveContext resolves the caller credential for ctx first, falling back to the
// process-global desktop connection only when not running in webMode.
func (s *Service) ResolveContext(ctx context.Context) (Credential, error) {
	return s.ResolveForUser(ctx, "", "")
}

// ResolveForUser resolves request-scoped credentials from ctx first, then falls back
// to the injected ProfileWeb user credential resolver for background workers, or
// the desktop local connection when not in webMode.
func (s *Service) ResolveForUser(ctx context.Context, userID, teamID string) (Credential, error) {
	if cred, ok := RequestCredentialFromContext(ctx); ok {
		if cred.BaseURL == "" && s != nil && s.origin != "" {
			cred.BaseURL = s.origin
		}
		return cred, nil
	}
	if s == nil {
		return Credential{}, errNotConnected
	}
	if s.webMode {
		if s.resolveUserCred != nil && strings.TrimSpace(userID) != "" {
			cred, err := s.resolveUserCred(ctx, strings.TrimSpace(userID), strings.TrimSpace(teamID))
			if err == nil && strings.TrimSpace(cred.APIKey) != "" {
				if cred.BaseURL == "" {
					cred.BaseURL = s.origin
				}
				return cred, nil
			}
		}
		return Credential{}, errNotConnected
	}
	return s.Resolve()
}

// SetWebCredentialResolver attaches a background per-tenant credential lookup
// used by task/worker recovery in ProfileWeb.
func (s *Service) SetWebCredentialResolver(fn func(ctx context.Context, userID, teamID string) (Credential, error)) {
	if s == nil {
		return
	}
	s.resolveUserCred = fn
}

// WithResolvedUserCredential attaches the resolved user/team credential to ctx
// when ctx does not already carry one (used by background continuations in ProfileWeb).
func (s *Service) WithResolvedUserCredential(ctx context.Context, userID, teamID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if s == nil {
		return ctx
	}
	if _, ok := RequestCredentialFromContext(ctx); ok {
		return ctx
	}
	if cred, err := s.ResolveForUser(ctx, userID, teamID); err == nil {
		return WithRequestCredential(ctx, cred)
	}
	return ctx
}

// WebCatalogModels fetches or returns the cached per-(account, team) catalog in webMode.
func (s *Service) WebCatalogModels(ctx context.Context, userID, teamID string) ([]CatalogModel, Credential, error) {
	if s == nil || !s.webMode {
		return nil, Credential{}, errNotConnected
	}
	cred, err := s.ResolveForUser(ctx, userID, teamID)
	if err != nil {
		return nil, Credential{}, err
	}
	cacheKey := strings.TrimSpace(cred.AccountID) + "#" + strings.TrimSpace(cred.ActiveTeamID)
	if cacheKey == "#" {
		cacheKey = "anon"
	}
	now := s.now()
	s.webCatalogMu.Lock()
	if s.webCatalogByAccount != nil {
		if entry, ok := s.webCatalogByAccount[cacheKey]; ok && now.Sub(entry.fetchedAt) < webCatalogCacheTTL {
			out := append([]CatalogModel(nil), entry.list...)
			s.webCatalogMu.Unlock()
			return out, cred, nil
		}
	}
	s.webCatalogMu.Unlock()

	models, err := s.RefreshCatalog(WithRequestCredential(ctx, cred))
	if err != nil {
		return nil, cred, err
	}
	indexed := make(map[string]CatalogModel, len(models))
	for _, m := range models {
		if id := strings.TrimSpace(m.ID); id != "" {
			indexed[id] = m
		}
	}
	copied := append([]CatalogModel(nil), models...)
	s.webCatalogMu.Lock()
	if s.webCatalogByAccount == nil {
		s.webCatalogByAccount = map[string]cachedWebCatalog{}
	}
	s.webCatalogByAccount[cacheKey] = cachedWebCatalog{fetchedAt: s.now(), list: copied, models: indexed}
	s.webCatalogMu.Unlock()
	return models, cred, nil
}

// WebLocalModelConfigJSON synthesizes the ephemeral single-tenant BeefTV channel
// configuration JSON for the caller's web request or user/team context.
func (s *Service) WebLocalModelConfigJSON(ctx context.Context, userID, teamID string) ([]byte, error) {
	models, cred, err := s.WebCatalogModels(ctx, userID, teamID)
	if err != nil {
		return nil, err
	}
	nextModels, nextProfiles := buildManagedCatalogProfiles(models, nil)
	assistantModel, mediaReviewModel := resolveManagedCatalogDefaults(models, nil, true)
	baseURL := strings.TrimSpace(cred.BaseURL)
	if canonicalBase, ok := channelurl.CanonicalBeefTVOrigin(baseURL); ok {
		baseURL = canonicalBase
	}
	if baseURL == "" {
		baseURL = s.Origin()
	}
	cfg := map[string]any{
		"channels": []any{
			map[string]any{
				"id":            ChannelID,
				"name":          "BeefTV",
				"baseUrl":       baseURL,
				"apiKey":        "",
				"credentialRef": CredentialRef,
				"enabled":       true,
				"models":        nextModels,
				"modelProfiles": nextProfiles,
			},
		},
	}
	if assistantModel != "" {
		cfg["assistantModel"] = assistantModel
	}
	if mediaReviewModel != "" {
		cfg["mediaReviewModel"] = mediaReviewModel
	}
	if prefs := s.resolveWebModelPreferences(ctx, userID); prefs != nil {
		applyWebModelPreferences(cfg, models, prefs)
	}
	return json.Marshal(cfg)
}

// WebAssistantConfigSnapshot projects the tenant's live BeefTV catalog into a
// modelcatalog.AssistantConfigSnapshot without touching local disk state.
func (s *Service) WebAssistantConfigSnapshot(ctx context.Context, userID, teamID string) (modelcatalog.AssistantConfigSnapshot, error) {
	var snapshot modelcatalog.AssistantConfigSnapshot
	body, err := s.WebLocalModelConfigJSON(ctx, userID, teamID)
	if err != nil {
		return snapshot, err
	}
	if err := json.Unmarshal(body, &snapshot); err != nil {
		return snapshot, err
	}
	return snapshot, nil
}

// LookupWebModel returns a catalog model snapshot fetched using the caller's
// request credential (cached per account/team briefly to avoid repeated /v1/models calls).
func (s *Service) LookupWebModel(ctx context.Context, modelID string) (*CatalogModel, bool) {
	cleanID := strings.TrimSpace(modelID)
	if s == nil || !s.webMode || cleanID == "" {
		return nil, false
	}
	models, cred, err := s.WebCatalogModels(ctx, "", "")
	if err != nil {
		return nil, false
	}
	cacheKey := strings.TrimSpace(cred.AccountID) + "#" + strings.TrimSpace(cred.ActiveTeamID)
	if cacheKey == "#" {
		cacheKey = "anon"
	}
	s.webCatalogMu.Lock()
	if s.webCatalogByAccount != nil {
		if entry, ok := s.webCatalogByAccount[cacheKey]; ok {
			if m, found := entry.models[cleanID]; found {
				copyModel := m
				s.webCatalogMu.Unlock()
				return &copyModel, true
			}
			s.webCatalogMu.Unlock()
			return nil, false
		}
	}
	s.webCatalogMu.Unlock()
	for _, m := range models {
		if strings.TrimSpace(m.ID) == cleanID {
			copyModel := m
			return &copyModel, true
		}
	}
	return nil, false
}

// ActiveTeamIDContext returns the request's active team public ID if present in ctx,
// falling back to process-global ActiveTeamID only when not running in webMode.
func (s *Service) ActiveTeamIDContext(ctx context.Context) string {
	if cred, ok := RequestCredentialFromContext(ctx); ok {
		return strings.TrimSpace(cred.ActiveTeamID)
	}
	if s == nil || s.webMode {
		return ""
	}
	return s.ActiveTeamID()
}

// ManagedSearchCredentialContext returns the request-scoped managed search endpoint
// and bearer token, avoiding global state leaks in ProfileWeb.
func (s *Service) ManagedSearchCredentialContext(ctx context.Context) (string, string, error) {
	cred, err := s.ResolveContext(ctx)
	if err != nil {
		return "", "", err
	}
	return TokenBaseURL(cred.BaseURL), cred.APIKey, nil
}

// WebSummary constructs a per-session Summary snapshot without touching global state.
func (s *Service) WebSummary(beefUserID int, username, displayName, email, activeTeamID string, teams []TeamSpaceSummary) Summary {
	origin := ProductionOrigin
	if s != nil && s.origin != "" {
		origin = s.origin
	}
	acct := &Account{
		ID:          wireID(strconv.Itoa(beefUserID)),
		Username:    strings.TrimSpace(username),
		DisplayName: strings.TrimSpace(displayName),
		Email:       strings.TrimSpace(email),
	}
	summary := Summary{
		State:         StateConnected,
		Account:       acct,
		WalletURL:     WalletURL(origin),
		CredentialRef: CredentialRef,
		HasCredential: true,
		ActiveTeamID:  strings.TrimSpace(activeTeamID),
		Teams:         teams,
	}
	if IsGlobalOrigin(origin) {
		summary.Market = "global"
		summary.Currency = "USD"
	}
	for _, tm := range teams {
		if tm.ID == summary.ActiveTeamID && summary.ActiveTeamID != "" {
			summary.ActiveTeamName = tm.Name
			break
		}
	}
	return summary
}

func summaryFromConnectionView(origin string, view connectionView, cred Credential) Summary {
	currency := strings.ToUpper(strings.TrimSpace(view.Currency))
	if currency == "" && strings.EqualFold(strings.TrimSpace(view.Market), "global") {
		currency = "USD"
	}
	rawBal := view.BalanceCNY
	if currency == "USD" && strings.TrimSpace(view.BalanceUSD) != "" {
		rawBal = view.BalanceUSD
	}
	balState, normBal := normalizeRemoteBalance(rawBal, view.Quota, "", "")
	teams := normalizeConnectionTeams(view.Teams, view.QuotaPerUnit)
	account := view.Account
	summary := Summary{
		State:         StateConnected,
		Market:        strings.TrimSpace(view.Market),
		Currency:      currency,
		KeyName:       strings.TrimSpace(view.KeyName),
		TokenID:       strings.TrimSpace(view.TokenID.String()),
		Balance:       balState,
		WalletURL:     WalletURL(origin),
		Account:       &account,
		CredentialRef: CredentialRef,
		HasCredential: strings.TrimSpace(cred.APIKey) != "",
		Teams:         teams,
		ActiveTeamID:  strings.TrimSpace(cred.ActiveTeamID),
	}
	if currency == "USD" {
		summary.BalanceUSD = normBal
	} else {
		summary.BalanceCNY = normBal
	}
	for _, team := range teams {
		if team.ID == summary.ActiveTeamID && summary.ActiveTeamID != "" {
			summary.ActiveTeamName = team.Name
			break
		}
	}
	return summary
}
