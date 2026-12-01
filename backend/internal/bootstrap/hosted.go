package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/url"
	"os"
	goruntime "runtime"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/beeftv"
	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/pluginhost"
	"infinite-canvas/backend/internal/plugins"
)

const (
	hostedGatewaySecretEnv     = "CANVAS_HOSTED_GATEWAY_SECRET"
	hostedGatewaySecretFileEnv = "CANVAS_HOSTED_GATEWAY_SECRET_FILE"
	hostedAPIBaseURLEnv        = "CANVAS_HOSTED_API_BASE_URL"
	hostedAPIKeyEnv            = "CANVAS_HOSTED_API_KEY"
	hostedAPIKeyFileEnv        = "CANVAS_HOSTED_API_KEY_FILE"
	hostedAllowedOriginsEnv    = "CANVAS_HOSTED_ALLOWED_ORIGINS"
	maxHostedSecretFileBytes   = 8 << 10
)

// ValidateHostedCORSOriginsEnv rejects wildcard "*" in CANVAS_CORS_ORIGINS when
// ProfileHosted is active. Explicit non-wildcard legacy values (such as Docker
// Compose defaults like http://localhost:3000) are ignored in hosted mode rather
// than merged into CANVAS_HOSTED_ALLOWED_ORIGINS.
func ValidateHostedCORSOriginsEnv() error {
	for _, entry := range strings.Split(os.Getenv("CANVAS_CORS_ORIGINS"), ",") {
		if strings.Contains(strings.TrimSpace(entry), "*") {
			return errors.New("托管模式启动失败：CANVAS_CORS_ORIGINS 不允许包含通配符 \"*\"")
		}
	}
	return nil
}

// ParseHostedAllowedOrigins validates and normalizes explicit hosted origins.
// Every entry must be an exact http/https scheme://host[:port] origin without
// wildcards, userinfo, path, query, or fragment; the resulting list must be non-empty.
func ParseHostedAllowedOrigins(items []string) ([]string, error) {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, raw := range items {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		normalized, err := NormalizeHostedOrigin(trimmed)
		if err != nil {
			return nil, fmt.Errorf("托管模式 %s 包含无效来源 %q：%w", hostedAllowedOriginsEnv, trimmed, err)
		}
		if _, dup := seen[normalized]; dup {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, normalized)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("托管模式启动失败：%s 必须至少配置一个明确的 http/https 来源", hostedAllowedOriginsEnv)
	}
	return out, nil
}

// NormalizeHostedOrigin strictly parses and canonicalizes a single origin
// (lowercased scheme/host, default port stripped) while rejecting wildcards,
// userinfo, paths, queries, and fragments.
func NormalizeHostedOrigin(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("来源为空")
	}
	if strings.Contains(trimmed, "*") {
		return "", errors.New("不允许通配符")
	}
	if strings.ContainsAny(trimmed, "?#") {
		return "", errors.New("不允许包含查询参数或片段")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", errors.New("不是合法的 http/https 来源")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("仅支持 http 或 https 协议")
	}
	if parsed.User != nil {
		return "", errors.New("不允许包含认证信息")
	}
	if parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("不允许包含路径、查询参数或片段")
	}
	if strings.HasSuffix(parsed.Host, ":") {
		return "", errors.New("端口为空")
	}
	hostname := strings.ToLower(parsed.Hostname())
	if hostname == "" || strings.ContainsAny(hostname, "* \t\r\n") {
		return "", errors.New("主机名无效")
	}
	port := parsed.Port()
	if port != "" {
		p, portErr := strconv.Atoi(port)
		if portErr != nil || p < 1 || p > 65535 {
			return "", errors.New("端口无效")
		}
		if (scheme == "https" && p == 443) || (scheme == "http" && p == 80) {
			port = ""
		}
	}
	canonicalHost := hostname
	if strings.Contains(hostname, ":") {
		canonicalHost = "[" + hostname + "]"
	}
	if port != "" {
		canonicalHost = net.JoinHostPort(hostname, port)
	}
	return scheme + "://" + canonicalHost, nil
}

func resolveHostedConfig(raw HostedConfig) (HostedConfig, error) {
	if err := ValidateHostedCORSOriginsEnv(); err != nil {
		return HostedConfig{}, err
	}
	secret, err := resolveHostedSecretValue(raw.GatewaySecret, hostedGatewaySecretEnv, hostedGatewaySecretFileEnv)
	if err != nil {
		return HostedConfig{}, err
	}
	if len(secret) < MinHostedGatewaySecretBytes {
		return HostedConfig{}, fmt.Errorf(
			"托管模式启动失败：%s（或 %s）必须配置且长度不少于 %d 字节",
			hostedGatewaySecretEnv, hostedGatewaySecretFileEnv, MinHostedGatewaySecretBytes,
		)
	}

	rawBaseURL := strings.TrimSpace(raw.APIBaseURL)
	if rawBaseURL == "" {
		rawBaseURL = strings.TrimSpace(os.Getenv(hostedAPIBaseURLEnv))
	}
	if rawBaseURL == "" {
		rawBaseURL = DefaultHostedAPIBaseURL
	}
	normalizedBase := strings.TrimRight(rawBaseURL, "/")
	normalizedBase = strings.TrimSuffix(normalizedBase, "/v1")
	canonicalOrigin, err := beeftv.CanonicalOrigin(normalizedBase)
	if err != nil {
		return HostedConfig{}, fmt.Errorf("托管模式 %s 无效：%w", hostedAPIBaseURLEnv, err)
	}

	apiKey, err := resolveHostedSecretValue(raw.APIKey, hostedAPIKeyEnv, hostedAPIKeyFileEnv)
	if err != nil {
		return HostedConfig{}, err
	}

	rawOrigins := raw.AllowedOrigins
	if len(rawOrigins) == 0 {
		rawOrigins = strings.Split(os.Getenv(hostedAllowedOriginsEnv), ",")
	}
	allowedOrigins, err := ParseHostedAllowedOrigins(rawOrigins)
	if err != nil {
		return HostedConfig{}, err
	}
	return HostedConfig{
		GatewaySecret:  secret,
		APIBaseURL:     canonicalOrigin,
		APIKey:         apiKey,
		AllowedOrigins: allowedOrigins,
	}, nil
}

func resolveHostedSecretValue(explicit, envKey, fileEnvKey string) (string, error) {
	if trimmed := strings.TrimSpace(explicit); trimmed != "" {
		return trimmed, nil
	}
	if trimmed := strings.TrimSpace(os.Getenv(envKey)); trimmed != "" {
		return trimmed, nil
	}
	filePath := strings.TrimSpace(os.Getenv(fileEnvKey))
	if filePath == "" {
		return "", nil
	}
	return readStrictSecretFile(filePath, fileEnvKey)
}

// readStrictSecretFile opens the secret file before stating the open descriptor
// (eliminating Stat/Open TOCTOU). It rejects non-regular files and group/world-
// writable modes (perm&0o022 != 0) while accepting standard read-only Docker/K8s
// secret mounts (0400, 0440, 0444, 0600).
//
// Secret rotation contract: secret files and env vars are loaded once during
// container startup; rotate credentials by updating the mounted secret/env and
// restarting the user's workspace container.
func readStrictSecretFile(filePath, envName string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", fmt.Errorf("打开 %s 失败：文件不可访问", envName)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", fmt.Errorf("读取 %s 元信息失败", envName)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("读取 %s 失败：必须是普通文件", envName)
	}
	if goruntime.GOOS != "windows" && info.Mode().Perm()&0o022 != 0 {
		return "", fmt.Errorf("%s 文件权限过宽（当前 %04o），不允许组或其他用户可写", envName, info.Mode().Perm())
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxHostedSecretFileBytes+1))
	if err != nil {
		return "", fmt.Errorf("读取 %s 内容失败", envName)
	}
	if len(raw) > maxHostedSecretFileBytes {
		return "", fmt.Errorf("%s 内容超出长度限制", envName)
	}
	return strings.TrimSpace(string(raw)), nil
}

// applyProfileSecurityPolicies wires process-level security policies cleanly
// from the composition root across all profiles so ProfileHosted fails closed
// and non-hosted profiles honor explicit Config.AllowPrivateUpstreams overrides.
func applyProfileSecurityPolicies(cfg *Config) (HostedConfig, error) {
	var hostedCfg HostedConfig
	if cfg.Profile == ProfileHosted {
		var err error
		hostedCfg, err = resolveHostedConfig(cfg.Hosted)
		if err != nil {
			return HostedConfig{}, err
		}
		allowPrivate := false
		cfg.AllowPrivateUpstreams = &allowPrivate
		if err := os.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false"); err != nil {
			return HostedConfig{}, fmt.Errorf("锁定托管模式私网出站策略失败：%w", err)
		}
		outbound.SetAllowPrivateUpstreams(&allowPrivate)
		pluginhost.SetHostedMode(true)
		plugins.SetHostedMode(true)
		operations.SetDefaultHostedMode(true)
		return hostedCfg, nil
	}
	outbound.SetAllowPrivateUpstreams(cfg.AllowPrivateUpstreams)
	pluginhost.SetHostedMode(false)
	plugins.SetHostedMode(false)
	operations.SetDefaultHostedMode(false)
	return HostedConfig{}, nil
}

func configureHostedBeefTVOptions(cfg Config, hostedCfg HostedConfig, opts *beeftv.Options) error {
	if cfg.Profile != ProfileHosted {
		return nil
	}
	if err := beeftv.SeedManagedCredential(cfg.DataDir, hostedCfg.APIBaseURL, hostedCfg.APIKey); err != nil {
		return err
	}
	opts.Origin = hostedCfg.APIBaseURL
	opts.OpenURL = hostedDisabledOpenURL
	return nil
}

func hostedModeHandlerConfig(profile Profile, hostedCfg HostedConfig) *canvasHandler.HostedModeConfig {
	if profile != ProfileHosted {
		return nil
	}
	return &canvasHandler.HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  hostedCfg.GatewaySecret,
		AllowedOrigins: hostedCfg.AllowedOrigins,
	}
}

// hostedAssistantEnviron prefix-strips all CANVAS_HOSTED_* secrets/settings and
// DATABASE_URL before spawning agent-host, and injects explicit non-secret
// hosted flags so Node egress and plugin-extension guards fail closed.
func hostedAssistantEnviron() []string {
	return filterHostedAssistantEnviron(os.Environ())
}

func filterHostedAssistantEnviron(inherited []string) []string {
	out := make([]string, 0, len(inherited)+2)
	for _, entry := range inherited {
		key, _, found := strings.Cut(entry, "=")
		if !found {
			continue
		}
		upper := strings.ToUpper(strings.TrimSpace(key))
		if strings.HasPrefix(upper, "CANVAS_HOSTED_") ||
			upper == "DATABASE_URL" ||
			upper == "CANVAS_ALLOW_PRIVATE_UPSTREAMS" ||
			upper == "BEEFTV_HOSTED_MODE" {
			continue
		}
		out = append(out, entry)
	}
	return append(out,
		"CANVAS_ALLOW_PRIVATE_UPSTREAMS=false",
		"BEEFTV_HOSTED_MODE=1",
	)
}

// loopbackOpsURL derives a loopback /api base URL from the bound listener so
// agent-host always connects back over container-local loopback even when the
// server listens on :8080 or 0.0.0.0:8080 behind a public reverse proxy.
func loopbackOpsURL(addr net.Addr) string {
	if addr == nil {
		return ""
	}
	raw := strings.TrimSpace(addr.String())
	if raw == "" {
		return ""
	}
	host, port, err := net.SplitHostPort(raw)
	if err != nil || port == "" {
		return "http://" + raw + "/api"
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	if ip != nil && ip.IsLoopback() {
		return "http://" + net.JoinHostPort(ip.String(), port) + "/api"
	}
	return "http://" + net.JoinHostPort("127.0.0.1", port) + "/api"
}

func hostedDisabledOpenURL(string) error {
	return errors.New("hosted_mode_disabled: 托管模式不支持在服务端打开本地浏览器")
}

func (r *Runtime) startAssistantHostAsync(opsURL string) {
	// 异步拉起内置助手宿主，避免冷启动 Node/杀软扫描耗时阻塞主应用就绪。
	if r.assistantHost == nil {
		return
	}
	r.assistantStartMu.Lock()
	if !r.closed.Load() {
		assistantCtx, cancelAssistant := context.WithCancel(context.Background())
		assistantDone := make(chan struct{})
		r.assistantStartCancel = cancelAssistant
		r.assistantStartDone = assistantDone
		go func() {
			defer close(assistantDone)
			defer cancelAssistant()
			if err := r.assistantHost.StartContext(assistantCtx, opsURL, r.launchToken); err != nil && !errors.Is(err, context.Canceled) {
				log.Printf("内置创作助手宿主未启动（不影响应用启动）：%v", err)
			}
		}()
	}
	r.assistantStartMu.Unlock()
}

func (r *Runtime) Profile() Profile {
	if r == nil {
		return ""
	}
	return r.cfg.Profile
}

func (r *Runtime) HostedMode() bool {
	return r != nil && r.cfg.Profile == ProfileHosted
}

func (r *Runtime) AllowPrivateUpstreams() bool {
	return r != nil && r.allowPrivateUpstreams
}

func (r *Runtime) HostedAPIBaseURL() string {
	if r == nil {
		return ""
	}
	return r.hostedConfig.APIBaseURL
}

func (r *Runtime) cancelAssistantStartup() chan struct{} {
	r.assistantStartMu.Lock()
	cancel := r.assistantStartCancel
	done := r.assistantStartDone
	r.assistantStartMu.Unlock()
	if cancel != nil {
		cancel()
	}
	return done
}

func (r *Runtime) stopAssistantStartup(ctx context.Context) error {
	done := r.cancelAssistantStartup()
	if done == nil {
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("等待内置创作助手宿主启动退出：%w", ctx.Err())
	}
}

// wireHostedHooks attaches hosted-only lifecycle hooks after all runtime
// dependencies are assembled. On a fresh hosted container, beefTV.Recover
// syncs the official catalog asynchronously and writes the initial default
// assistant model into local-model-config.json; this hook activates agent-host
// immediately once that catalog write completes.
func (r *Runtime) wireHostedHooks() {
	if r == nil || r.cfg.Profile != ProfileHosted || r.beefTV == nil || r.assistantHost == nil {
		return
	}
	r.beefTV.SetOnCatalogApplied(func() {
		if r.closed.Load() {
			return
		}
		opsURL, _ := r.boundOpsURL.Load().(string)
		if strings.TrimSpace(opsURL) == "" {
			return
		}
		state := r.assistantHost.State()
		if state.TestOwned {
			return
		}
		provider, reason := r.assistantHost.ResolveProvider()
		if reason != "" {
			return
		}
		if state.Running {
			if (state.Fingerprint != "" && state.Fingerprint != provider.Fingerprint()) || r.assistantHost.NeedsRestart(provider) {
				_ = r.assistantHost.RestartAsync(provider, opsURL, r.launchToken)
			}
			return
		}
		if !state.Starting {
			_, _ = r.assistantHost.EnsureAsync(provider, opsURL, r.launchToken)
		}
	})
}
