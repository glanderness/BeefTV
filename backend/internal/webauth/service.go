package webauth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

var (
	ErrSessionNotFound     = errors.New("Web 登录会话不存在或已过期")
	ErrOAuthStateInvalid   = errors.New("登录状态校验失败，请重新发起登录")
	ErrTeamAccessDenied    = errors.New("无权访问目标团队空间或该空间已不可用")
	ErrInvalidActiveTeamID = errors.New("目标团队空间无效")
)

type LoginStartResult struct {
	AuthorizeURL string
	State        string
	TxToken      string
}

type SessionView struct {
	UserID               string          `json:"userId"`
	BeefTVUserID         int             `json:"beeftvUserId"`
	Username             string          `json:"username"`
	DisplayName          string          `json:"displayName"`
	AccountEmail         string          `json:"accountEmail,omitempty"`
	PlanCode             string          `json:"planCode"`
	PlanName             string          `json:"planName"`
	PlanStatus           string          `json:"planStatus"`
	WebAccessEnabled     bool            `json:"webAccessEnabled"`
	MonthlyExportMinutes float64         `json:"monthlyExportMinutes"`
	ActiveTeamID         string          `json:"activeTeamId"`
	Spaces               []SpaceSummary  `json:"spaces"`
	ExpiresAt            int64           `json:"expiresAt"`
}

type AuthenticatedSession struct {
	SessionID   string
	UserID      string
	BeefUserID  int
	AccessToken string
	TokenID     int
	View        SessionView
	ReturnTo    string
}

const (
	defaultRefreshTimeout       = 3 * time.Second
	defaultRefreshErrorBackoff  = 30 * time.Second
	internalCallbackTokenTTL    = 15 * time.Minute
)

type InternalTenantAuth struct {
	SessionID     string
	UserID        string
	TeamID        string
	TenantKey     string
	CallbackToken string
	Credential    beeftv.Credential
}

type refreshCall struct {
	done   chan struct{}
	mem    *MembershipSummary
	spaces []SpaceSummary
	err    error
}

type Service struct {
	db              *gorm.DB
	cfg             Config
	oauth           *oauthClient
	now             func() time.Time
	refreshMu       sync.Mutex
	refreshInFlight map[string]*refreshCall
	refreshBackoff  map[string]time.Time
}

func NewService(db *gorm.DB, cfg Config, httpClient *http.Client) (*Service, error) {
	if db == nil {
		return nil, errors.New("webauth 需要数据库连接")
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = DefaultSessionTTL
	}
	if cfg.StateTTL <= 0 {
		cfg.StateTTL = DefaultStateTTL
	}
	if cfg.MembershipCacheTTL <= 0 {
		cfg.MembershipCacheTTL = DefaultMembershipCache
	}
	return &Service{
		db:              db,
		cfg:             cfg,
		oauth:           newOAuthClient(cfg, httpClient),
		now:             func() time.Time { return time.Now().UTC() },
		refreshInFlight: map[string]*refreshCall{},
		refreshBackoff:  map[string]time.Time{},
	}, nil
}

func (s *Service) Config() Config {
	return s.cfg
}

func (s *Service) StartLogin(ctx context.Context, returnTo string) (*LoginStartResult, error) {
	verifier, err := GenerateRandomToken(48)
	if err != nil {
		return nil, err
	}
	state, err := GenerateRandomToken(32)
	if err != nil {
		return nil, err
	}
	stateHash := HashToken(state)
	encVerifier, err := encryptWithAAD(s.cfg.SessionKey, verifier, "oauth_state:"+stateHash)
	if err != nil {
		return nil, err
	}
	now := s.now()
	rec := model.WebOAuthState{
		StateHash:       stateHash,
		CodeVerifierEnc: encVerifier,
		ReturnTo:        SanitizeReturnTo(returnTo),
		ExpiresAt:       now.Add(s.cfg.StateTTL),
		CreatedAt:       now,
	}
	_ = s.db.WithContext(ctx).Where("expires_at < ?", now.Add(-1*time.Hour)).Delete(&model.WebOAuthState{}).Error
	if err := s.db.WithContext(ctx).Create(&rec).Error; err != nil {
		return nil, err
	}
	challenge := computePKCES256Challenge(verifier)
	return &LoginStartResult{
		AuthorizeURL: s.oauth.BuildAuthorizeURL(s.cfg.RedirectURI(), challenge, state),
		State:        state,
		TxToken:      state,
	}, nil
}

// SanitizeReturnTo keeps only safe same-origin relative paths starting with "/".
func SanitizeReturnTo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") || strings.ContainsAny(trimmed, "\r\n\x00\\") {
		return "/"
	}
	return trimmed
}

func (s *Service) CompleteCallback(ctx context.Context, code, state, txToken string) (sessionToken string, auth *AuthenticatedSession, err error) {
	cleanCode := strings.TrimSpace(code)
	cleanState := strings.TrimSpace(state)
	cleanTx := strings.TrimSpace(txToken)
	if cleanCode == "" || cleanState == "" || cleanTx == "" || !ConstantTimeEqual(cleanState, cleanTx) {
		return "", nil, ErrOAuthStateInvalid
	}
	now := s.now()
	stateHash := HashToken(cleanState)

	var st model.WebOAuthState
	consumeErr := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("state_hash = ? AND consumed_at IS NULL AND expires_at > ?", stateHash, now).First(&st).Error; err != nil {
			return ErrOAuthStateInvalid
		}
		res := tx.Model(&model.WebOAuthState{}).
			Where("state_hash = ? AND consumed_at IS NULL AND expires_at > ?", stateHash, now).
			Update("consumed_at", now)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrOAuthStateInvalid
		}
		return nil
	})
	if consumeErr != nil {
		return "", nil, consumeErr
	}

	verifier, err := decryptWithAAD(s.cfg.SessionKey, st.CodeVerifierEnc, "oauth_state:"+stateHash)
	if err != nil {
		return "", nil, ErrOAuthStateInvalid
	}

	exchanged, err := s.oauth.ExchangeCode(ctx, cleanCode, s.cfg.RedirectURI(), verifier)
	if err != nil {
		return "", nil, err
	}
	if !s.cfg.IsUserAllowed(exchanged.User.ID) {
		_ = s.oauth.RevokeToken(ctx, exchanged.AccessToken, exchanged.TokenID, exchanged.User.ID)
		return "", nil, ErrWebBetaInviteOnly
	}
	effective := resolveEffectiveWebEntitlement(&exchanged.Membership, exchanged.Spaces)
	if !effective.WebAccessEnabled {
		_ = s.oauth.RevokeToken(ctx, exchanged.AccessToken, exchanged.TokenID, exchanged.User.ID)
		return "", nil, ErrWebMembershipRequired
	}
	return s.persistAuthenticatedSession(ctx, now, exchanged, st.ReturnTo)
}

func (s *Service) GetLoginMethods(ctx context.Context) LoginMethods {
	methods, err := s.oauth.GetLoginMethods(ctx)
	if err != nil || methods == nil {
		return LoginMethods{PasswordEnabled: true}
	}
	return *methods
}

func (s *Service) DirectLogin(ctx context.Context, input DirectLoginInput) (string, *AuthenticatedSession, error) {
	exchanged, err := s.oauth.DirectLogin(ctx, input)
	if err != nil {
		return "", nil, err
	}
	if !s.cfg.IsUserAllowed(exchanged.User.ID) {
		_ = s.oauth.RevokeToken(ctx, exchanged.AccessToken, exchanged.TokenID, exchanged.User.ID)
		return "", nil, ErrWebBetaInviteOnly
	}
	return s.persistAuthenticatedSession(ctx, s.now(), exchanged, "/")
}

func (s *Service) persistAuthenticatedSession(
	ctx context.Context,
	now time.Time,
	exchanged *OAuthTokenExchangeResult,
	returnTo string,
) (string, *AuthenticatedSession, error) {
	effective := resolveEffectiveWebEntitlement(&exchanged.Membership, exchanged.Spaces)
	rawToken, err := GenerateRandomToken(32)
	if err != nil {
		return "", nil, err
	}
	sessionID := HashToken(rawToken)
	userID := WebUserID(exchanged.User.ID)
	encAccess, err := encryptWithAAD(s.cfg.SessionKey, exchanged.AccessToken, sessionAAD(sessionID, userID))
	if err != nil {
		return "", nil, err
	}
	spacesBytes, err := json.Marshal(exchanged.Spaces)
	if err != nil {
		spacesBytes = []byte("[]")
	}
	expiresAt := now.Add(s.cfg.SessionTTL)
	row := model.WebAuthSession{
		SessionID:            sessionID,
		UserID:               userID,
		BeefTVUserID:         exchanged.User.ID,
		Username:             exchanged.User.Username,
		DisplayName:          exchanged.User.DisplayName,
		AccountEmail:         exchanged.User.Email,
		AccessTokenEnc:       encAccess,
		BeefTVTokenID:        exchanged.TokenID,
		PlanCode:             effective.PlanCode,
		PlanName:             effective.PlanName,
		PlanStatus:           effective.Status,
		WebAccessEnabled:     effective.WebAccessEnabled,
		MonthlyExportMinutes: effective.MonthlyCloudExportMinutes,
		ActiveTeamID:         "",
		SpacesJSON:           string(spacesBytes),
		MembershipCheckedAt:  now,
		ExpiresAt:            expiresAt,
		CreatedAt:            now,
		UpdatedAt:            now,
	}
	if err := s.db.WithContext(ctx).Create(&row).Error; err != nil {
		return "", nil, err
	}
	view := viewFromRow(&row, exchanged.Spaces)
	return rawToken, &AuthenticatedSession{
		SessionID:   sessionID,
		UserID:      userID,
		BeefUserID:  row.BeefTVUserID,
		AccessToken: exchanged.AccessToken,
		TokenID:     row.BeefTVTokenID,
		View:        view,
		ReturnTo:    SanitizeReturnTo(returnTo),
	}, nil
}

func (s *Service) AuthenticateSession(ctx context.Context, rawToken string, forceRefresh bool) (*AuthenticatedSession, error) {
	clean := strings.TrimSpace(rawToken)
	if clean == "" {
		return nil, ErrSessionNotFound
	}
	sessionID := HashToken(clean)
	now := s.now()

	var row model.WebAuthSession
	if err := s.db.WithContext(ctx).
		Where("session_id = ? AND revoked_at IS NULL AND expires_at > ?", sessionID, now).
		First(&row).Error; err != nil {
		return nil, ErrSessionNotFound
	}
	accessToken, err := decryptWithAAD(s.cfg.SessionKey, row.AccessTokenEnc, sessionAAD(row.SessionID, row.UserID))
	if err != nil || strings.TrimSpace(accessToken) == "" {
		return nil, ErrSessionNotFound
	}
	if !s.cfg.IsUserAllowed(row.BeefTVUserID) {
		_ = s.db.WithContext(ctx).Model(&model.WebAuthSession{}).
			Where("session_id = ? AND revoked_at IS NULL", row.SessionID).
			Updates(map[string]any{"revoked_at": &now, "updated_at": now}).Error
		return nil, ErrWebBetaInviteOnly
	}

	spaces := decodeSpaces(row.SpacesJSON)
	if forceRefresh || now.Sub(row.MembershipCheckedAt) >= s.cfg.MembershipCacheTTL {
		mem, refreshedSpaces, attempted, refErr := s.coalescedRefreshStatus(ctx, row.SessionID, accessToken, forceRefresh)
		if attempted && refErr != nil {
			if errors.Is(refErr, ErrWebUnauthorized) {
				revAt := s.now()
				_ = s.db.WithContext(ctx).Model(&model.WebAuthSession{}).
					Where("session_id = ? AND revoked_at IS NULL", row.SessionID).
					Updates(map[string]any{"revoked_at": &revAt, "updated_at": revAt}).Error
				return nil, ErrWebUnauthorized
			}
			// Transient network glitch returns cached state if non-expired, unless caller forced refresh.
			if forceRefresh {
				return nil, refErr
			}
		} else if attempted && refErr == nil {
			if mem != nil || len(refreshedSpaces) > 0 {
				effective := resolveEffectiveWebEntitlement(mem, refreshedSpaces)
				row.PlanCode = effective.PlanCode
				row.PlanName = effective.PlanName
				row.PlanStatus = effective.Status
				row.WebAccessEnabled = effective.WebAccessEnabled
				row.MonthlyExportMinutes = effective.MonthlyCloudExportMinutes
			}
			spaces = refreshedSpaces
			if strings.TrimSpace(row.ActiveTeamID) != "" {
				if sp := findSpace(spaces, strings.TrimSpace(row.ActiveTeamID)); sp == nil || !sp.CanWrite {
					row.ActiveTeamID = ""
				}
			}
			rawSpaces, _ := json.Marshal(spaces)
			row.SpacesJSON = string(rawSpaces)
			row.MembershipCheckedAt = now
			row.UpdatedAt = now
			_ = s.db.WithContext(ctx).Model(&model.WebAuthSession{}).
				Where("session_id = ?", row.SessionID).
				Updates(map[string]any{
					"plan_code":              row.PlanCode,
					"plan_name":              row.PlanName,
					"plan_status":            row.PlanStatus,
					"web_access_enabled":     row.WebAccessEnabled,
					"monthly_export_minutes": row.MonthlyExportMinutes,
					"active_team_id":         row.ActiveTeamID,
					"spaces_json":            row.SpacesJSON,
					"membership_checked_at":  row.MembershipCheckedAt,
					"updated_at":             row.UpdatedAt,
				}).Error
		}
	}

	return &AuthenticatedSession{
		SessionID:   row.SessionID,
		UserID:      row.UserID,
		BeefUserID:  row.BeefTVUserID,
		AccessToken: accessToken,
		TokenID:     row.BeefTVTokenID,
		View:        viewFromRow(&row, spaces),
	}, nil
}

func (s *Service) coalescedRefreshStatus(ctx context.Context, sessionID, accessToken string, forceRefresh bool) (*MembershipSummary, []SpaceSummary, bool, error) {
	now := s.now()
	s.refreshMu.Lock()
	if !forceRefresh {
		if until, ok := s.refreshBackoff[sessionID]; ok && now.Before(until) {
			s.refreshMu.Unlock()
			return nil, nil, false, nil
		}
	}
	if existing, ok := s.refreshInFlight[sessionID]; ok {
		s.refreshMu.Unlock()
		select {
		case <-existing.done:
			return existing.mem, existing.spaces, true, existing.err
		case <-ctx.Done():
			return nil, nil, true, ctx.Err()
		}
	}
	call := &refreshCall{done: make(chan struct{})}
	s.refreshInFlight[sessionID] = call
	s.refreshMu.Unlock()

	callCtx := ctx
	var cancel context.CancelFunc
	if !forceRefresh {
		callCtx, cancel = context.WithTimeout(ctx, defaultRefreshTimeout)
	}
	mem, spaces, err := s.oauth.RefreshStatus(callCtx, accessToken)
	if cancel != nil {
		cancel()
	}

	s.refreshMu.Lock()
	if s.refreshInFlight[sessionID] == call {
		delete(s.refreshInFlight, sessionID)
	}
	if err == nil || errors.Is(err, ErrWebUnauthorized) {
		delete(s.refreshBackoff, sessionID)
	} else {
		s.refreshBackoff[sessionID] = s.now().Add(defaultRefreshErrorBackoff)
	}
	call.mem = mem
	call.spaces = spaces
	call.err = err
	close(call.done)
	s.refreshMu.Unlock()
	return mem, spaces, true, err
}

// AuthenticateCallbackToken verifies either a short-lived signed internal delegation
// token ("int1.*") or a standard browser session token for agent-host callbacks.
func (s *Service) AuthenticateCallbackToken(ctx context.Context, rawToken string) (*AuthenticatedSession, error) {
	clean := strings.TrimSpace(rawToken)
	if clean == "" {
		return nil, ErrSessionNotFound
	}
	if !strings.HasPrefix(clean, internalTokenPrefix) {
		return s.AuthenticateSession(ctx, clean, false)
	}
	now := s.now()
	claims, err := verifyInternalCallbackToken(s.cfg.SessionKey, clean, now)
	if err != nil {
		return nil, err
	}
	var row model.WebAuthSession
	if err := s.db.WithContext(ctx).
		Where("session_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?", claims.SessionID, claims.UserID, now).
		First(&row).Error; err != nil {
		return nil, ErrSessionNotFound
	}
	if !s.cfg.IsUserAllowed(row.BeefTVUserID) {
		return nil, ErrWebBetaInviteOnly
	}
	accessToken, err := decryptWithAAD(s.cfg.SessionKey, row.AccessTokenEnc, sessionAAD(row.SessionID, row.UserID))
	if err != nil || strings.TrimSpace(accessToken) == "" {
		return nil, ErrSessionNotFound
	}
	spaces := decodeSpaces(row.SpacesJSON)
	return &AuthenticatedSession{
		SessionID:   row.SessionID,
		UserID:      row.UserID,
		BeefUserID:  row.BeefTVUserID,
		AccessToken: accessToken,
		TokenID:     row.BeefTVTokenID,
		View:        viewFromRow(&row, spaces),
	}, nil
}

// ResolveActiveTenantAuth resolves fresh credentials and a short-lived internal
// delegation token for background workers and durable /signals wakeups without
// storing raw session secrets in background tables.
func (s *Service) ResolveActiveTenantAuth(ctx context.Context, userID, teamID string) (*InternalTenantAuth, error) {
	cleanUser := strings.TrimSpace(userID)
	if cleanUser == "" {
		return nil, ErrSessionNotFound
	}
	now := s.now()
	var rows []model.WebAuthSession
	if err := s.db.WithContext(ctx).
		Where("user_id = ? AND revoked_at IS NULL AND expires_at > ? AND web_access_enabled = ?", cleanUser, now, true).
		Order("updated_at DESC").
		Limit(4).
		Find(&rows).Error; err != nil || len(rows) == 0 {
		return nil, ErrSessionNotFound
	}
	cleanTeam := strings.TrimSpace(teamID)
	for _, row := range rows {
		if !s.cfg.IsUserAllowed(row.BeefTVUserID) {
			return nil, ErrWebBetaInviteOnly
		}
		accessToken, err := decryptWithAAD(s.cfg.SessionKey, row.AccessTokenEnc, sessionAAD(row.SessionID, row.UserID))
		if err != nil || strings.TrimSpace(accessToken) == "" {
			continue
		}
		spaces := decodeSpaces(row.SpacesJSON)
		if cleanTeam != "" {
			sp := findSpace(spaces, cleanTeam)
			if sp == nil || !sp.CanWrite {
				continue
			}
		}
		tok, err := signInternalCallbackToken(s.cfg.SessionKey, internalTokenClaims{
			SessionID: row.SessionID,
			UserID:    row.UserID,
			TeamID:    cleanTeam,
			ExpiresAt: now.Add(internalCallbackTokenTTL).Unix(),
		})
		if err != nil {
			return nil, err
		}
		return &InternalTenantAuth{
			SessionID:     row.SessionID,
			UserID:        row.UserID,
			TeamID:        cleanTeam,
			TenantKey:     EffectiveTenantKey(row.UserID, cleanTeam),
			CallbackToken: tok,
			Credential: beeftv.Credential{
				APIKey:       accessToken,
				BaseURL:      strings.TrimRight(strings.TrimSpace(s.cfg.BeefTVOrigin), "/"),
				AccountID:    row.UserID,
				AccountEmail: row.AccountEmail,
				TokenID:      CredentialTokenID(row.BeefTVTokenID, row.UserID),
				ActiveTeamID: cleanTeam,
			},
		}, nil
	}
	return nil, ErrSessionNotFound
}

// CredentialTokenID returns a stable non-empty TokenID for managed BeefTV credentials,
// falling back to a user-scoped identifier if OAuth token exchange omitted a numeric ID.
func CredentialTokenID(beefTVTokenID int, userID string) string {
	if beefTVTokenID > 0 {
		return strconv.Itoa(beefTVTokenID)
	}
	if trimmed := strings.TrimSpace(userID); trimmed != "" {
		return "web:" + trimmed
	}
	return ""
}

func (s *Service) Logout(ctx context.Context, rawToken string) error {
	clean := strings.TrimSpace(rawToken)
	if clean == "" {
		return nil
	}
	sessionID := HashToken(clean)
	now := s.now()
	var row model.WebAuthSession
	if err := s.db.WithContext(ctx).Where("session_id = ?", sessionID).First(&row).Error; err == nil {
		if accessToken, decErr := decryptWithAAD(s.cfg.SessionKey, row.AccessTokenEnc, sessionAAD(row.SessionID, row.UserID)); decErr == nil && accessToken != "" {
			_ = s.oauth.RevokeToken(ctx, accessToken, row.BeefTVTokenID, row.BeefTVUserID)
		}
	}
	return s.db.WithContext(ctx).Model(&model.WebAuthSession{}).
		Where("session_id = ? AND revoked_at IS NULL", sessionID).
		Updates(map[string]any{"revoked_at": &now, "updated_at": now}).Error
}

func (s *Service) SetActiveSpace(ctx context.Context, rawToken, teamID string) (SessionView, error) {
	trimmedTeam := strings.TrimSpace(teamID)
	auth, err := s.AuthenticateSession(ctx, rawToken, false)
	if err != nil {
		return SessionView{}, err
	}
	if trimmedTeam != "" {
		found := findSpace(auth.View.Spaces, trimmedTeam)
		if found == nil {
			auth, err = s.AuthenticateSession(ctx, rawToken, true)
			if err != nil {
				return SessionView{}, err
			}
			found = findSpace(auth.View.Spaces, trimmedTeam)
		}
		if found == nil || !found.CanWrite {
			return SessionView{}, ErrTeamAccessDenied
		}
	}
	now := s.now()
	if err := s.db.WithContext(ctx).Model(&model.WebAuthSession{}).
		Where("session_id = ? AND revoked_at IS NULL", auth.SessionID).
		Updates(map[string]any{"active_team_id": trimmedTeam, "updated_at": now}).Error; err != nil {
		return SessionView{}, err
	}
	auth.View.ActiveTeamID = trimmedTeam
	return auth.View, nil
}

// ResolveEffectiveTeamID validates an optional per-request X-BeefTV-Team-ID override
// against the authenticated user's authorized Studio team spaces.
func (s *Service) ResolveEffectiveTeamID(auth *AuthenticatedSession, headerTeamID string) (string, error) {
	if auth == nil {
		return "", ErrSessionNotFound
	}
	explicit := strings.TrimSpace(headerTeamID)
	if explicit != "" {
		sp := findSpace(auth.View.Spaces, explicit)
		if sp == nil || !sp.CanWrite {
			return "", ErrTeamAccessDenied
		}
		return sp.TeamID, nil
	}
	persisted := strings.TrimSpace(auth.View.ActiveTeamID)
	if persisted == "" {
		return "", nil
	}
	if sp := findSpace(auth.View.Spaces, persisted); sp != nil && sp.CanWrite {
		return sp.TeamID, nil
	}
	return "", nil
}

func WebUserID(beefUserID int) string {
	return "beeftv:" + strconv.Itoa(beefUserID)
}

func sessionAAD(sessionID, userID string) string {
	return "web_session:" + sessionID + ":" + userID
}

func decodeSpaces(raw string) []SpaceSummary {
	var spaces []SpaceSummary
	if strings.TrimSpace(raw) == "" {
		return []SpaceSummary{}
	}
	if err := json.Unmarshal([]byte(raw), &spaces); err != nil || spaces == nil {
		return []SpaceSummary{}
	}
	return spaces
}

func findSpace(spaces []SpaceSummary, teamID string) *SpaceSummary {
	for i := range spaces {
		if strings.TrimSpace(spaces[i].TeamID) == teamID && strings.TrimSpace(teamID) != "" {
			return &spaces[i]
		}
	}
	return nil
}

func inferWebEntitlementFromSpaces(spaces []SpaceSummary) *SpaceSummary {
	for i := range spaces {
		if spaces[i].WebAccessEnabled {
			return &spaces[i]
		}
	}
	return nil
}

func resolveEffectiveWebEntitlement(mem *MembershipSummary, spaces []SpaceSummary) MembershipSummary {
	if mem != nil && mem.WebAccessEnabled {
		return *mem
	}
	if inferred := inferWebEntitlementFromSpaces(spaces); inferred != nil {
		return MembershipSummary{
			PlanCode:                  inferred.PlanCode,
			PlanName:                  inferred.PlanName,
			Status:                    inferred.PlanStatus,
			WebAccessEnabled:          true,
			MonthlyCloudExportMinutes: inferred.MonthlyCloudExportMinutes,
		}
	}
	if mem != nil {
		out := *mem
		out.WebAccessEnabled = false
		out.MonthlyCloudExportMinutes = 0
		return out
	}
	for i := range spaces {
		if spaces[i].SpaceType == "personal" || strings.TrimSpace(spaces[i].TeamID) == "" {
			return MembershipSummary{
				PlanCode: spaces[i].PlanCode,
				PlanName: spaces[i].PlanName,
				Status:   spaces[i].PlanStatus,
			}
		}
	}
	return MembershipSummary{}
}

func viewFromRow(row *model.WebAuthSession, spaces []SpaceSummary) SessionView {
	if spaces == nil {
		spaces = []SpaceSummary{}
	}
	return SessionView{
		UserID:               row.UserID,
		BeefTVUserID:         row.BeefTVUserID,
		Username:             row.Username,
		DisplayName:          row.DisplayName,
		AccountEmail:         row.AccountEmail,
		PlanCode:             row.PlanCode,
		PlanName:             row.PlanName,
		PlanStatus:           row.PlanStatus,
		WebAccessEnabled:     row.WebAccessEnabled,
		MonthlyExportMinutes: row.MonthlyExportMinutes,
		ActiveTeamID:         strings.TrimSpace(row.ActiveTeamID),
		Spaces:               spaces,
		ExpiresAt:            row.ExpiresAt.Unix(),
	}
}

// EffectiveTenantKey computes a stable isolated tenant key for agent-host headers.
func EffectiveTenantKey(userID, teamID string) string {
	u := strings.TrimSpace(userID)
	t := strings.TrimSpace(teamID)
	if t == "" {
		return u
	}
	return u + "#team:" + t
}

func HTTPStatusForError(err error) int {
	switch {
	case errors.Is(err, ErrWebMembershipRequired), errors.Is(err, ErrWebBetaInviteOnly), errors.Is(err, ErrWebUserDisabled), errors.Is(err, ErrTeamAccessDenied), errors.Is(err, ErrWebTwoFARequired):
		return http.StatusForbidden
	case errors.Is(err, ErrSessionNotFound), errors.Is(err, ErrWebUnauthorized), errors.Is(err, ErrWebInvalidCredentials):
		return http.StatusUnauthorized
	case errors.Is(err, ErrOAuthStateInvalid), errors.Is(err, ErrWebInvalidGrant), errors.Is(err, ErrInvalidActiveTeamID), errors.Is(err, ErrWebLoginMethodDisabled):
		return http.StatusBadRequest
	default:
		return http.StatusBadGateway
	}
}
