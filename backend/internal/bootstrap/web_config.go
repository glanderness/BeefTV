package bootstrap

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/webauth"
)

// WebConfig configures ProfileWeb multi-tenant hosted deployment.
type WebConfig struct {
	BeefTVOrigin              string
	WebPublicOrigin           string
	AllowedOrigins            []string
	ClientSecret              string
	SessionKey                []byte
	SessionTTL                time.Duration
	MembershipCacheTTL        time.Duration
	AllowedBeefTVUserIDs      []int
	AgentHostURL              string
	AgentHostToken            string
	CookieSecure              *bool
	AllowLoopbackHTTP         bool
	SkillScriptSandboxEnabled bool
}

func (w *WebConfig) Validate(dbDriver, dbURL string) error {
	if w == nil {
		return errors.New("ProfileWeb 缺少 WebConfig 配置")
	}
	driver := strings.ToLower(strings.TrimSpace(dbDriver))
	if driver != "postgres" && driver != "pgx" {
		return fmt.Errorf("ProfileWeb 必须使用 postgres 数据库驱动，当前为 %q", dbDriver)
	}
	if strings.TrimSpace(dbURL) == "" {
		return errors.New("ProfileWeb 必须配置 DATABASE_URL")
	}
	if err := w.ToWebAuthConfig().Validate(); err != nil {
		return err
	}
	if strings.TrimSpace(w.AgentHostURL) == "" {
		return errors.New("ProfileWeb 必须配置 agent-host 服务地址（BEEFTV_AGENT_HOST_URL）")
	}
	if len(strings.TrimSpace(w.AgentHostToken)) < 16 {
		return errors.New("ProfileWeb 必须配置至少 16 位的助手宿主通信密钥（BEEFTV_AGENT_HOST_TOKEN）")
	}
	return nil
}

func (w *WebConfig) ToWebAuthConfig() webauth.Config {
	if w == nil {
		return webauth.Config{}
	}
	return webauth.Config{
		BeefTVOrigin:         w.BeefTVOrigin,
		WebPublicOrigin:      w.WebPublicOrigin,
		AllowedOrigins:       w.AllowedOrigins,
		ClientSecret:         w.ClientSecret,
		SessionKey:           w.SessionKey,
		SessionTTL:           w.SessionTTL,
		MembershipCacheTTL:   w.MembershipCacheTTL,
		AllowedBeefTVUserIDs: append([]int(nil), w.AllowedBeefTVUserIDs...),
		CookieSecure:         w.CookieSecure,
		AllowLoopbackHTTP:    w.AllowLoopbackHTTP,
	}
}

func (w *WebConfig) AllowedOriginSet() map[string]struct{} {
	return w.ToWebAuthConfig().AllowedOriginSet()
}

// LoadWebConfigFromEnv reads strict ProfileWeb configuration from environment
// variables and strict-permission (0600) secret files.
func LoadWebConfigFromEnv() (*WebConfig, error) {
	sessionKeyRaw, err := readStrictEnvOrFile("CANVAS_WEB_SESSION_KEY", "CANVAS_WEB_SESSION_KEY_FILE")
	if err != nil {
		return nil, fmt.Errorf("加载会话密钥失败: %w", err)
	}
	sessionKey, err := webauth.ParseSessionKey(sessionKeyRaw)
	if err != nil {
		return nil, err
	}
	clientSecret, err := readStrictEnvOrFile("BEEFTV_WEB_CLIENT_SECRET", "BEEFTV_WEB_CLIENT_SECRET_FILE")
	if err != nil {
		return nil, fmt.Errorf("加载 Web OAuth 客户端密钥失败: %w", err)
	}
	agentToken, err := readStrictEnvOrFile("BEEFTV_AGENT_HOST_TOKEN", "BEEFTV_AGENT_HOST_TOKEN_FILE")
	if err != nil {
		return nil, fmt.Errorf("加载助手宿主通信密钥失败: %w", err)
	}

	allowLoopback := strings.EqualFold(strings.TrimSpace(os.Getenv("CANVAS_WEB_ALLOW_LOOPBACK_HTTP")), "true") ||
		strings.TrimSpace(os.Getenv("CANVAS_WEB_ALLOW_LOOPBACK_HTTP")) == "1"

	originsRaw := strings.TrimSpace(os.Getenv("CANVAS_WEB_ALLOWED_ORIGINS"))
	allowedOrigins, err := webauth.ParseAllowedOrigins(originsRaw, allowLoopback)
	if err != nil {
		return nil, fmt.Errorf("CANVAS_WEB_ALLOWED_ORIGINS 无效: %w", err)
	}
	beefOrigin := strings.TrimSpace(os.Getenv("BEEFTV_ORIGIN"))
	if beefOrigin == "" {
		beefOrigin = beeftv.ProductionOrigin
	}
	publicOrigin := strings.TrimSpace(os.Getenv("CANVAS_WEB_PUBLIC_ORIGIN"))
	if publicOrigin == "" && len(allowedOrigins) > 0 {
		publicOrigin = allowedOrigins[0]
	}

	sessionTTL := webauth.DefaultSessionTTL
	if rawTTL := strings.TrimSpace(os.Getenv("CANVAS_WEB_SESSION_TTL")); rawTTL != "" {
		parsed, pErr := time.ParseDuration(rawTTL)
		if pErr != nil || parsed <= 0 {
			return nil, fmt.Errorf("CANVAS_WEB_SESSION_TTL 无效: %q", rawTTL)
		}
		sessionTTL = parsed
	}

	allowedUserIDs, err := webauth.ParseAllowedUserIDs(os.Getenv("CANVAS_WEB_ALLOWED_USER_IDS"))
	if err != nil {
		return nil, fmt.Errorf("CANVAS_WEB_ALLOWED_USER_IDS 无效: %w", err)
	}

	sandboxEnabled := strings.EqualFold(strings.TrimSpace(os.Getenv("BEEFTV_WEB_SANDBOX_ENABLED")), "true") ||
		strings.TrimSpace(os.Getenv("BEEFTV_WEB_SANDBOX_ENABLED")) == "1"

	return &WebConfig{
		BeefTVOrigin:              beefOrigin,
		WebPublicOrigin:           publicOrigin,
		AllowedOrigins:            allowedOrigins,
		ClientSecret:              clientSecret,
		SessionKey:                sessionKey,
		SessionTTL:                sessionTTL,
		AllowedBeefTVUserIDs:      allowedUserIDs,
		AgentHostURL:              strings.TrimSpace(os.Getenv("BEEFTV_AGENT_HOST_URL")),
		AgentHostToken:            agentToken,
		AllowLoopbackHTTP:         allowLoopback,
		SkillScriptSandboxEnabled: sandboxEnabled,
	}, nil
}

func readStrictEnvOrFile(envVar, fileVar string) (string, error) {
	if filePath := strings.TrimSpace(os.Getenv(fileVar)); filePath != "" {
		return webauth.LoadStrictSecretFile(filePath)
	}
	val := strings.TrimSpace(os.Getenv(envVar))
	if val == "" {
		return "", fmt.Errorf("缺少必需环境变量 %s 或 %s", envVar, fileVar)
	}
	return val, nil
}
