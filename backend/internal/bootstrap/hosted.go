package bootstrap

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/localcrypto"
)

const (
	hostedGatewaySecretEnv     = "CANVAS_HOSTED_GATEWAY_SECRET"
	hostedGatewaySecretFileEnv = "CANVAS_HOSTED_GATEWAY_SECRET_FILE"
	hostedAPIBaseURLEnv        = "CANVAS_HOSTED_API_BASE_URL"
	hostedAPIKeyEnv            = "CANVAS_HOSTED_API_KEY"
	hostedAPIKeyFileEnv        = "CANVAS_HOSTED_API_KEY_FILE"
	hostedAllowedOriginsEnv    = "CANVAS_HOSTED_ALLOWED_ORIGINS"
	maxHostedSecretFileBytes   = 8 << 10
	beeftvConnectionStoreFile  = "beeftv-connection.json"
)

func resolveHostedConfig(raw HostedConfig) (HostedConfig, error) {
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

	allowedOrigins := collectHostedAllowedOrigins(raw.AllowedOrigins)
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

func readStrictSecretFile(filePath, envName string) (string, error) {
	info, err := os.Stat(filePath)
	if err != nil {
		return "", fmt.Errorf("读取 %s 失败：文件不可访问", envName)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("读取 %s 失败：必须是普通文件", envName)
	}
	if goruntime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s 文件权限过宽（当前 %04o），必须仅限所有者可读（如 0600 或 0400）", envName, info.Mode().Perm())
	}
	f, err := os.Open(filePath)
	if err != nil {
		return "", fmt.Errorf("打开 %s 失败", envName)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxHostedSecretFileBytes+1))
	if err != nil {
		return "", fmt.Errorf("读取 %s 内容失败", envName)
	}
	if len(raw) > maxHostedSecretFileBytes {
		return "", fmt.Errorf("%s 内容超出长度限制", envName)
	}
	return strings.TrimSpace(string(raw)), nil
}

func collectHostedAllowedOrigins(explicit []string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0, len(explicit))
	addList := func(items []string) {
		for _, item := range items {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" || trimmed == "*" {
				continue
			}
			key := strings.ToLower(strings.TrimRight(trimmed, "/"))
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			out = append(out, trimmed)
		}
	}
	addList(explicit)
	for _, envKey := range []string{hostedAllowedOriginsEnv, "CANVAS_CORS_ORIGINS", "BEEFTV_ALLOWED_ORIGINS"} {
		if raw := strings.TrimSpace(os.Getenv(envKey)); raw != "" {
			addList(strings.Split(raw, ","))
		}
	}
	return out
}

type hostedBeefTVPersistedState struct {
	SchemaVersion           int    `json:"schemaVersion"`
	Status                  string `json:"status"`
	AuthorizationOrigin     string `json:"authorizationOrigin,omitempty"`
	ProviderBaseURL         string `json:"providerBaseUrl,omitempty"`
	EncryptedAPIKey         string `json:"encryptedApiKey,omitempty"`
	Market                  string `json:"market,omitempty"`
	Group                   string `json:"group,omitempty"`
	KeyName                 string `json:"keyName,omitempty"`
	TokenID                 string `json:"tokenId,omitempty"`
	Acked                   bool   `json:"acked"`
	CatalogOK               bool   `json:"catalogOk"`
	AssistantDefaultPending bool   `json:"assistantDefaultPending,omitempty"`
	Balance                 string `json:"balance,omitempty"`
	ConnectedAt             string `json:"connectedAt,omitempty"`
	UpdatedAt               string `json:"updatedAt,omitempty"`
}

// seedHostedBeefTVCredential writes an encrypted BeefTV connection snapshot for
// env-injected hosted credentials without requiring desktop device-auth popups.
// If the workspace already holds the exact same origin and key, existing
// catalog metadata (ETag, balance, account) is preserved across wake-ups.
func seedHostedBeefTVCredential(dataDir, canonicalOrigin, apiKey string) error {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return nil
	}
	storePath := filepath.Join(dataDir, beeftvConnectionStoreFile)
	if raw, err := os.ReadFile(storePath); err == nil {
		var existing hostedBeefTVPersistedState
		if json.Unmarshal(raw, &existing) == nil &&
			existing.SchemaVersion == 1 &&
			existing.Status == beeftv.StateConnected &&
			existing.Acked &&
			existing.AuthorizationOrigin == canonicalOrigin &&
			existing.ProviderBaseURL == canonicalOrigin &&
			strings.TrimSpace(existing.EncryptedAPIKey) != "" {
			if decrypted, decErr := localcrypto.Decrypt(dataDir, existing.EncryptedAPIKey); decErr == nil && decrypted == apiKey {
				return nil
			}
		}
	}

	encrypted, err := localcrypto.Encrypt(dataDir, apiKey)
	if err != nil {
		return fmt.Errorf("加密托管算力凭据失败：%w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	state := hostedBeefTVPersistedState{
		SchemaVersion:           1,
		Status:                  beeftv.StateConnected,
		AuthorizationOrigin:     canonicalOrigin,
		ProviderBaseURL:         canonicalOrigin,
		EncryptedAPIKey:         encrypted,
		Market:                  "enterprise",
		Group:                   "enterprise",
		KeyName:                 "hosted-managed",
		TokenID:                 "hosted-env",
		Acked:                   true,
		CatalogOK:               true,
		AssistantDefaultPending: true,
		Balance:                 beeftv.BalanceUnknown,
		ConnectedAt:             now,
		UpdatedAt:               now,
	}
	body, err := json.Marshal(state)
	if err != nil {
		return fmt.Errorf("编码托管算力凭据失败：%w", err)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return fmt.Errorf("创建工作区目录失败：%w", err)
	}
	tmp, err := os.CreateTemp(dataDir, ".beeftv-connection-*")
	if err != nil {
		return fmt.Errorf("创建托管算力凭据临时文件失败：%w", err)
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("设置托管算力凭据权限失败：%w", err)
	}
	if _, err := tmp.Write(body); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("写入托管算力凭据失败：%w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("同步托管算力凭据失败：%w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("关闭托管算力凭据失败：%w", err)
	}
	if err := os.Rename(tmpName, storePath); err != nil {
		return fmt.Errorf("保存托管算力凭据失败：%w", err)
	}
	return nil
}

// hostedAssistantEnviron strips hosted gateway/API secret environment variables
// before spawning agent-host so the Node child process never sees the reverse
// proxy shared secret or raw host-injected API credentials, and keeps private
// upstreams locked off.
func hostedAssistantEnviron() []string {
	inherited := os.Environ()
	out := make([]string, 0, len(inherited)+1)
	for _, entry := range inherited {
		key, _, found := strings.Cut(entry, "=")
		if !found {
			continue
		}
		switch strings.ToUpper(strings.TrimSpace(key)) {
		case hostedGatewaySecretEnv, hostedGatewaySecretFileEnv, hostedAPIKeyEnv, hostedAPIKeyFileEnv, "CANVAS_ALLOW_PRIVATE_UPSTREAMS":
			continue
		}
		out = append(out, entry)
	}
	return append(out, "CANVAS_ALLOW_PRIVATE_UPSTREAMS=false")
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
