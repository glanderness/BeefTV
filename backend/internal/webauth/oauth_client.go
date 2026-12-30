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

	"infinite-canvas/backend/internal/beeftv"
)

var (
	ErrWebMembershipRequired  = errors.New("当前套餐暂未开通网页版，请升级已包含网页版权益的套餐")
	ErrWebBetaInviteOnly      = errors.New("当前为网页版内测环境，仅限受邀账号访问")
	ErrWebUserDisabled        = errors.New("账号已被禁用")
	ErrWebInvalidGrant        = errors.New("授权码无效、已过期或已使用")
	ErrWebInvalidCredentials  = errors.New("账号或密码错误")
	ErrWebTwoFARequired       = errors.New("当前账号已开启两步验证，请前往官网完成授权登录")
	ErrWebLoginMethodDisabled = errors.New("该登录方式暂未开放")
	ErrWebUnauthorized        = errors.New("BeefTV 登录会话已失效，请重新登录")
	ErrWebUpstream            = errors.New("连接 BeefTV 认证服务失败")
)

type LoginMethods struct {
	PasswordEnabled bool   `json:"passwordEnabled"`
	WeChatEnabled   bool   `json:"wechatEnabled"`
	WeChatQRCode    string `json:"wechatQrcode,omitempty"`
	PhoneSMSEnabled bool   `json:"phoneSmsEnabled"`
}

type DirectLoginInput struct {
	Method     string `json:"method"`
	Username   string `json:"username"`
	Password   string `json:"password"`
	WeChatCode string `json:"wechatCode"`
}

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
	origin := strings.TrimRight(strings.TrimSpace(cfg.BeefTVOrigin), "/")
	if norm, err := NormalizeWebOrigin(origin, cfg.AllowLoopbackHTTP); err == nil {
		origin = norm
	}
	return &oauthClient{
		origin:       origin,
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
	return beeftv.WalletOrigin(c.origin) + "/oauth/web/authorize?" + q.Encode()
}

func (c *oauthClient) ExchangeCode(ctx context.Context, code, redirectURI, codeVerifier string) (*OAuthTokenExchangeResult, error) {
	payload := map[string]string{
		"client_id":     c.clientID,
		"code":          code,
		"redirect_uri":  redirectURI,
		"code_verifier": codeVerifier,
	}
	status, raw, err := c.doJSON(ctx, http.MethodPost, "/api/oauth/web/token", "", payload, true)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrWebUpstream, err)
	}
	return parseTokenExchangeResult(status, raw)
}

func (c *oauthClient) GetLoginMethods(ctx context.Context) (*LoginMethods, error) {
	status, raw, err := c.doJSON(ctx, http.MethodGet, "/api/oauth/web/methods", "", nil, false)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrWebUpstream, err)
	}
	if status != http.StatusOK {
		return nil, mapOAuthErrorStatus(status, raw)
	}
	var body struct {
		PasswordEnabled bool   `json:"password_enabled"`
		WeChatEnabled   bool   `json:"wechat_enabled"`
		WeChatQRCode    string `json:"wechat_qrcode"`
		PhoneSMSEnabled bool   `json:"phone_sms_enabled"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, fmt.Errorf("%w: 登录方式解析失败", ErrWebUpstream)
	}
	return &LoginMethods{
		PasswordEnabled: body.PasswordEnabled,
		WeChatEnabled:   body.WeChatEnabled,
		WeChatQRCode:    strings.TrimSpace(body.WeChatQRCode),
		PhoneSMSEnabled: body.PhoneSMSEnabled,
	}, nil
}

func (c *oauthClient) DirectLogin(ctx context.Context, input DirectLoginInput) (*OAuthTokenExchangeResult, error) {
	payload := map[string]string{
		"client_id":   c.clientID,
		"method":      strings.TrimSpace(input.Method),
		"username":    strings.TrimSpace(input.Username),
		"password":    input.Password,
		"wechat_code": strings.TrimSpace(input.WeChatCode),
	}
	status, raw, err := c.doJSON(ctx, http.MethodPost, "/api/oauth/web/direct-login", "", payload, true)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrWebUpstream, err)
	}
	return parseTokenExchangeResult(status, raw)
}

func parseTokenExchangeResult(status int, raw []byte) (*OAuthTokenExchangeResult, error) {
	if status != http.StatusOK {
		return nil, mapOAuthErrorStatus(status, raw)
	}
	var out OAuthTokenExchangeResult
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
	case "two_fa_required":
		return ErrWebTwoFARequired
	case "method_disabled":
		if body.Message != "" {
			return fmt.Errorf("%w: %s", ErrWebLoginMethodDisabled, body.Message)
		}
		return ErrWebLoginMethodDisabled
	case "invalid_credentials":
		if body.Message != "" {
			return fmt.Errorf("%w: %s", ErrWebInvalidCredentials, body.Message)
		}
		return ErrWebInvalidCredentials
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
