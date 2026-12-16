package webauth

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultClientID        = "beeftv-web"
	DefaultSessionTTL      = 7 * 24 * time.Hour
	DefaultStateTTL        = 10 * time.Minute
	DefaultMembershipCache = 2 * time.Minute
	SessionCookieName      = "beeftv_web_session"
	OAuthTxCookieName      = "beeftv_web_oauth_tx"
	ClientSecretHeader     = "X-BeefTV-Web-Client-Secret"
	TeamIDHeader           = "X-BeefTV-Team-ID"
)

type Config struct {
	BeefTVOrigin         string
	WebPublicOrigin      string
	AllowedOrigins       []string
	ClientSecret         string
	SessionKey           []byte
	SessionTTL           time.Duration
	StateTTL             time.Duration
	MembershipCacheTTL   time.Duration
	AllowedBeefTVUserIDs []int
	CookieSecure         *bool
	AllowLoopbackHTTP    bool
}

// ParseAllowedUserIDs parses an optional comma-separated allowlist of positive
// BeefTV upstream user IDs. An empty input means no beta allowlist restriction.
func ParseAllowedUserIDs(raw string) ([]int, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	parts := strings.Split(trimmed, ",")
	seen := make(map[int]struct{}, len(parts))
	out := make([]int, 0, len(parts))
	for _, part := range parts {
		token := strings.TrimSpace(part)
		if token == "" {
			return nil, errors.New("用户白名单包含空条目")
		}
		id, err := strconv.Atoi(token)
		if err != nil || id <= 0 {
			return nil, fmt.Errorf("用户白名单包含无效用户 ID %q", token)
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out, nil
}

// IsUserAllowed reports whether an upstream BeefTV user ID may access this
// ProfileWeb instance. When AllowedBeefTVUserIDs is empty, all entitled users
// are permitted.
func (c Config) IsUserAllowed(beefUserID int) bool {
	if len(c.AllowedBeefTVUserIDs) == 0 {
		return true
	}
	for _, allowed := range c.AllowedBeefTVUserIDs {
		if allowed > 0 && allowed == beefUserID {
			return true
		}
	}
	return false
}

func (c Config) EffectiveCookieSecure() bool {
	if c.CookieSecure != nil {
		return *c.CookieSecure
	}
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(c.WebPublicOrigin)), "https://")
}

func (c Config) RedirectURI() string {
	return strings.TrimRight(strings.TrimSpace(c.WebPublicOrigin), "/") + "/api/web-auth/callback"
}

func (c Config) AllowedOriginSet() map[string]struct{} {
	set := make(map[string]struct{}, len(c.AllowedOrigins)+1)
	for _, item := range c.AllowedOrigins {
		if norm, err := NormalizeWebOrigin(item, c.AllowLoopbackHTTP); err == nil {
			set[norm] = struct{}{}
		}
	}
	if norm, err := NormalizeWebOrigin(c.WebPublicOrigin, c.AllowLoopbackHTTP); err == nil {
		set[norm] = struct{}{}
	}
	return set
}

func (c Config) Validate() error {
	if _, err := NormalizeWebOrigin(c.BeefTVOrigin, c.AllowLoopbackHTTP); err != nil {
		return fmt.Errorf("BEEFTV_ORIGIN 无效: %w", err)
	}
	if _, err := NormalizeWebOrigin(c.WebPublicOrigin, c.AllowLoopbackHTTP); err != nil {
		return fmt.Errorf("CANVAS_WEB_PUBLIC_ORIGIN 无效: %w", err)
	}
	if len(c.AllowedOrigins) == 0 {
		return errors.New("CANVAS_WEB_ALLOWED_ORIGINS 不能为空")
	}
	for _, raw := range c.AllowedOrigins {
		if _, err := NormalizeWebOrigin(raw, c.AllowLoopbackHTTP); err != nil {
			return fmt.Errorf("CANVAS_WEB_ALLOWED_ORIGINS 包含无效来源 %q: %w", raw, err)
		}
	}
	if len(strings.TrimSpace(c.ClientSecret)) < 16 {
		return errors.New("BEEFTV_WEB_CLIENT_SECRET 至少需要 16 位字符")
	}
	if len(c.SessionKey) != SessionKeySize {
		return ErrSessionKeyInvalid
	}
	for _, id := range c.AllowedBeefTVUserIDs {
		if id <= 0 {
			return fmt.Errorf("CANVAS_WEB_ALLOWED_USER_IDS 包含无效用户 ID: %d", id)
		}
	}
	return nil
}

// ParseAllowedOrigins parses a comma-separated allowlist strictly (rejecting "*",
// userinfo, path, query, fragment, and non-loopback plain HTTP).
func ParseAllowedOrigins(raw string, allowLoopbackHTTP bool) ([]string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("允许来源列表不能为空")
	}
	parts := strings.Split(trimmed, ",")
	seen := make(map[string]struct{}, len(parts))
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		norm, err := NormalizeWebOrigin(part, allowLoopbackHTTP)
		if err != nil {
			return nil, err
		}
		if _, exists := seen[norm]; exists {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	return out, nil
}

// NormalizeWebOrigin validates and canonicalizes a single origin string.
func NormalizeWebOrigin(raw string, allowLoopbackHTTP bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "*" {
		return "", errors.New("来源不能为空或通配符 *")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil || parsed.Opaque != "" {
		return "", errors.New("来源格式无效")
	}
	if (parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("来源不能包含路径、查询参数或片段")
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	port := parsed.Port()
	if host == "" {
		return "", errors.New("来源主机名为空")
	}
	switch scheme {
	case "https":
		if port == "443" {
			port = ""
		}
	case "http":
		if !allowLoopbackHTTP || !isLoopbackHost(host) {
			return "", errors.New("生产来源必须使用 HTTPS")
		}
		if port == "80" {
			port = ""
		}
	default:
		return "", errors.New("仅支持 HTTP(loopback)/HTTPS 来源")
	}
	if port != "" {
		return scheme + "://" + net.JoinHostPort(host, port), nil
	}
	if strings.Contains(host, ":") {
		return scheme + "://[" + host + "]", nil
	}
	return scheme + "://" + host, nil
}

func isLoopbackHost(host string) bool {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}
