package webauth

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var (
	ErrWebMembershipRequired = errors.New("网页版仅对 Pro 个人版或 Studio 团队版会员开放，请先升级会员")
	ErrWebUserDisabled       = errors.New("账号已被禁用")
	ErrWebInvalidGrant       = errors.New("授权码无效、已过期或已使用")
	ErrWebUnauthorized       = errors.New("BeefTV 登录会话已失效，请重新登录")
	ErrWebUpstream           = errors.New("连接 BeefTV 认证服务失败")
)

type OAuthUser struct {
	ID          int    `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
}

type MembershipSummary struct {
	PlanCode                  string  `json:"plan_code"`
	PlanName                  string  `json:"plan_name"`
	Scope                     string  `json:"scope"`
	Status                    string  `json:"status"`
	WebAccessEnabled          bool    `json:"web_access_enabled"`
	MonthlyCloudExportMinutes float64 `json:"monthly_cloud_export_minutes"`
	IsFrozen                  bool    `json:"is_frozen,omitempty"`
}

type SpaceSummary struct {
	SpaceType                 string  `json:"space_type"`
	TeamID                    string  `json:"team_id"`
	Name                      string  `json:"name"`
	Role                      string  `json:"role"`
	PlanCode                  string  `json:"plan_code"`
	PlanName                  string  `json:"plan_name"`
	PlanStatus                string  `json:"plan_status"`
	WebAccessEnabled          bool    `json:"web_access_enabled"`
	MonthlyCloudExportMinutes float64 `json:"monthly_cloud_export_minutes"`
	QuotaBytes                int64   `json:"quota_bytes"`
	UsedBytes                 int64   `json:"used_bytes"`
	MonthlyDownloadLimitBytes int64   `json:"monthly_download_limit_bytes"`
	MonthlyDownloadUsedBytes  int64   `json:"monthly_download_used_bytes"`
	CanvasCount               int64   `json:"canvas_count"`
	CanWrite                  bool    `json:"can_write"`
	CanPurgeTrash             bool    `json:"can_purge_trash"`
}

type OAuthTokenExchangeResult struct {
	AccessToken string            `json:"access_token"`
	TokenID     int               `json:"token_id"`
	User        OAuthUser         `json:"user"`
	Membership  MembershipSummary `json:"membership"`
	Spaces      []SpaceSummary    `json:"spaces"`
}

type oauthClient struct {
	origin       string
	clientID     string
	clientSecret string
	httpClient   *http.Client
}

func newOAuthClient(cfg Config, httpClient *http.Client) *oauthClient {
	hc := httpClient
	if hc == nil {
		hc = &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return &oauthClient{
		origin:       strings.TrimRight(strings.TrimSpace(cfg.BeefTVOrigin), "/"),
		clientID:     DefaultClientID,
		clientSecret: strings.TrimSpace(cfg.ClientSecret),
		httpClient:   hc,
	}
}

func computePKCES256Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (c *oauthClient) BuildAuthorizeURL(redirectURI, codeChallenge, state string) string {
	q := url.Values{}
	q.Set("client_id", c.clientID)
	q.Set("redirect_uri", redirectURI)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "S256")
	q.Set("state", state)
	return c.origin + "/oauth/web/authorize?" + q.Encode()
}

func (c *oauthClient) ExchangeCode(ctx context.Context, code, redirectURI, codeVerifier string) (*OAuthTokenExchangeResult, error) {
	payload := map[string]string{
		"client_id":     c.clientID,
		"code":          code,
		"redirect_uri":  redirectURI,
		"code_verifier": codeVerifier,
	}
	var out OAuthTokenExchangeResult
	status, raw, err := c.doJSON(ctx, http.MethodPost, "/api/oauth/web/token", "", payload, true)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrWebUpstream, err)
	}
	if status != http.StatusOK {
		return nil, mapOAuthErrorStatus(status, raw)
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("%w: 响应解析失败", ErrWebUpstream)
	}
	if strings.TrimSpace(out.AccessToken) == "" || out.User.ID <= 0 {
		return nil, fmt.Errorf("%w: 缺少访问凭据或用户信息", ErrWebUpstream)
	}
	if out.Spaces == nil {
		out.Spaces = []SpaceSummary{}
	}
	return &out, nil
}

func (c *oauthClient) RevokeToken(ctx context.Context, accessToken string, tokenID, beefUserID int) error {
	payload := map[string]any{
		"client_id":    c.clientID,
		"access_token": accessToken,
		"token_id":     tokenID,
		"user_id":      beefUserID,
	}
	status, _, err := c.doJSON(ctx, http.MethodPost, "/api/oauth/web/revoke", "", payload, true)
	if err != nil {
		return err
	}
	if status >= 400 && status != http.StatusUnauthorized && status != http.StatusNotFound {
		return fmt.Errorf("吊销上游令牌失败 (HTTP %d)", status)
	}
	return nil
}

func (c *oauthClient) RefreshStatus(ctx context.Context, accessToken string) (*MembershipSummary, []SpaceSummary, error) {
	status, raw, err := c.doJSON(ctx, http.MethodGet, "/v1/beeftv/sync/status", accessToken, nil, false)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrWebUpstream, err)
	}
	if status == http.StatusUnauthorized {
		return nil, nil, ErrWebUnauthorized
	}
	if status == http.StatusForbidden {
		return nil, nil, mapOAuthErrorStatus(status, raw)
	}
	if status != http.StatusOK {
		return nil, nil, fmt.Errorf("%w (HTTP %d)", ErrWebUpstream, status)
	}
	var env struct {
		Success bool `json:"success"`
		Data    struct {
			PlanCode                  string         `json:"plan_code"`
			PlanName                  string         `json:"plan_name"`
			PlanStatus                string         `json:"plan_status"`
			WebAccessEnabled          *bool          `json:"web_access_enabled"`
			MonthlyCloudExportMinutes float64        `json:"monthly_cloud_export_minutes"`
			Spaces                    []SpaceSummary `json:"spaces"`
		} `json:"data"`
		// Some deployments return flattened payload without data wrapper.
		Spaces []SpaceSummary `json:"spaces"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, nil, fmt.Errorf("%w: 解析云同步状态失败", ErrWebUpstream)
	}
	spaces := env.Data.Spaces
	if len(spaces) == 0 && len(env.Spaces) > 0 {
		spaces = env.Spaces
	}
	if spaces == nil {
		spaces = []SpaceSummary{}
	}
	var mem *MembershipSummary
	if env.Data.PlanCode != "" || env.Data.WebAccessEnabled != nil {
		enabled := env.Data.WebAccessEnabled != nil && *env.Data.WebAccessEnabled
		mem = &MembershipSummary{
			PlanCode:                  env.Data.PlanCode,
			PlanName:                  env.Data.PlanName,
			Status:                    env.Data.PlanStatus,
			WebAccessEnabled:          enabled,
			MonthlyCloudExportMinutes: env.Data.MonthlyCloudExportMinutes,
		}
	}
	return mem, spaces, nil
}

func (c *oauthClient) doJSON(ctx context.Context, method, path, bearer string, body any, withClientSecret bool) (int, []byte, error) {
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.origin+path, bodyReader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if withClientSecret && c.clientSecret != "" {
		req.Header.Set(ClientSecretHeader, c.clientSecret)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, data, err
}

func mapOAuthErrorStatus(status int, raw []byte) error {
	var body struct {
		Code    string `json:"code"`
		Error   string `json:"error"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &body)
	code := strings.TrimSpace(body.Code)
	if code == "" {
		code = strings.TrimSpace(body.Error)
	}
	switch code {
	case "web_membership_required":
		return ErrWebMembershipRequired
	case "user_disabled":
		return ErrWebUserDisabled
	case "invalid_grant":
		return ErrWebInvalidGrant
	case "unauthorized", "invalid_token", "invalid_api_key":
		return ErrWebUnauthorized
	}
	if status == http.StatusUnauthorized {
		return ErrWebUnauthorized
	}
	if body.Message != "" {
		return fmt.Errorf("%w: %s", ErrWebUpstream, body.Message)
	}
	return fmt.Errorf("%w (HTTP %d)", ErrWebUpstream, status)
}
