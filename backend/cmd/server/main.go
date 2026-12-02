package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"infinite-canvas/backend/internal/bootstrap"

	"github.com/gin-gonic/gin"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	profile, err := resolveServerProfile()
	if err != nil {
		return err
	}
	corsMiddleware, err := cors(profile)
	if err != nil {
		return err
	}
	cfg, err := buildServerBootstrapConfig(corsMiddleware)
	if err != nil {
		return err
	}
	runtime, err := bootstrap.Open(ctx, cfg)
	if err != nil {
		return err
	}
	if err := runtime.Start(); err != nil {
		_ = runtime.Close(context.Background())
		return err
	}
	logServerListen(cfg.ListenAddr, cfg.Profile)

	var serveFailure error
	select {
	case <-ctx.Done():
	case err, ok := <-runtime.Errors():
		if ok && err != nil {
			serveFailure = err
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout+30*time.Second)
	defer cancel()
	if err := errors.Join(serveFailure, runtime.Close(shutdownCtx)); err != nil {
		return err
	}
	log.Printf("backend stopped gracefully")
	return nil
}

func resolveServerProfile() (bootstrap.Profile, error) {
	hostedMode, err := envBool("CANVAS_HOSTED_MODE", false)
	if err != nil {
		return "", err
	}
	rawProfile := strings.ToLower(strings.TrimSpace(os.Getenv("CANVAS_PROFILE")))
	switch rawProfile {
	case "":
		if hostedMode {
			return bootstrap.ProfileHosted, nil
		}
		return bootstrap.ProfileServer, nil
	case string(bootstrap.ProfileHosted):
		return bootstrap.ProfileHosted, nil
	case string(bootstrap.ProfileServer):
		if hostedMode {
			return "", errors.New("CANVAS_PROFILE=server 与 CANVAS_HOSTED_MODE=true 冲突")
		}
		return bootstrap.ProfileServer, nil
	default:
		return "", fmt.Errorf("CANVAS_PROFILE 不支持 %q（仅支持 server 或 hosted）", rawProfile)
	}
}

func buildServerBootstrapConfig(corsMiddleware gin.HandlerFunc) (bootstrap.Config, error) {
	profile, err := resolveServerProfile()
	if err != nil {
		return bootstrap.Config{}, err
	}
	dataDir := env("CANVAS_BACKEND_DATA_DIR", "data")
	autoMigrate, err := envBool("CANVAS_AUTO_MIGRATE", true)
	if err != nil {
		return bootstrap.Config{}, err
	}
	workerTimeout, err := envDuration("CANVAS_SHUTDOWN_TIMEOUT", 10*time.Minute)
	if err != nil {
		return bootstrap.Config{}, err
	}
	listenAddr := env("CANVAS_BACKEND_ADDR", bootstrap.DefaultServerListenAddr)
	cfg := bootstrap.Config{
		Profile:         profile,
		DataDir:         dataDir,
		DatabaseDriver:  env("CANVAS_DATABASE_DRIVER", "sqlite"),
		DatabaseURL:     os.Getenv("DATABASE_URL"),
		ListenAddr:      listenAddr,
		AutoMigrate:     autoMigrate,
		ShutdownTimeout: workerTimeout,
	}
	if corsMiddleware != nil {
		cfg.RouterMiddleware = []gin.HandlerFunc{corsMiddleware}
	}
	return cfg, nil
}

func logServerListen(addr string, profile bootstrap.Profile) {
	if profile == bootstrap.ProfileHosted {
		log.Printf("backend listening on %s (hosted profile; private upstreams locked off)", addr)
		return
	}
	if listenAddrBeyondLoopback(addr) {
		log.Printf("backend listening on %s (reachable beyond loopback; server profile has no launch token)", addr)
		return
	}
	log.Printf("backend listening on %s", addr)
}

func listenAddrBeyondLoopback(addr string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil || host == "" {
		return true
	}
	ip := net.ParseIP(host)
	return ip == nil || !ip.IsLoopback()
}

func env(key string, fallback string) string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	return value
}

func envBool(key string, fallback bool) (bool, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s 必须是 true 或 false", key)
	}
	return parsed, nil
}

func envDuration(key string, fallback time.Duration) (time.Duration, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback, nil
	}
	parsed, err := time.ParseDuration(value)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%s 必须是正数时长，例如 10m", key)
	}
	return parsed, nil
}

const corsAllowedHeaders = "Accept, Content-Type, Authorization, X-Requested-With, X-Canvas-Scene, X-Idempotency-Key, X-Canvas-Trace-ID, X-Canvas-Stream-Client, Traceparent, X-Canvas-Upstream-URL, X-Canvas-Upstream-Format, X-Canvas-Upstream-Base-URL, X-Canvas-Upstream-Headers, X-Beeftv-Ui-Session, X-Beeftv-Observer-Mode"

const corsAllowedMethods = "GET, POST, PUT, PATCH, DELETE, OPTIONS"

type corsPolicy struct {
	origins      map[string]struct{}
	allowAny     bool
	hostedStrict bool
}

func cors(profile bootstrap.Profile) (gin.HandlerFunc, error) {
	var (
		policy corsPolicy
		err    error
	)
	if profile == bootstrap.ProfileHosted {
		policy, err = parseHostedCORSPolicy()
	} else {
		policy, err = parseCORSPolicy(os.Getenv("CANVAS_CORS_ORIGINS"))
	}
	if err != nil {
		return nil, err
	}
	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin != "" && !allowedOriginWithPolicy(c, origin, policy) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "data": nil, "msg": "不允许的跨域来源：请使用 BeefTV 桌面客户端；反向代理部署请保持同源或转发 X-Forwarded-Host，本地源码调试请配置环境变量 CANVAS_CORS_ORIGINS"})
			return
		}
		if origin != "" {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
		}
		c.Header("Access-Control-Allow-Headers", corsAllowedHeaders)
		c.Header("Access-Control-Expose-Headers", "X-Request-ID, X-Canvas-Trace-ID, X-Diagnostic-Bundle-ID, X-Diagnostic-Schema-Version, X-Canvas-Failure-Category")
		c.Header("Access-Control-Allow-Methods", corsAllowedMethods)
		c.Header("Access-Control-Max-Age", "86400")
		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	}, nil
}

func parseHostedCORSPolicy() (corsPolicy, error) {
	if err := bootstrap.ValidateHostedCORSOriginsEnv(); err != nil {
		return corsPolicy{}, err
	}
	origins, err := bootstrap.ParseHostedAllowedOrigins(strings.Split(os.Getenv("CANVAS_HOSTED_ALLOWED_ORIGINS"), ","))
	if err != nil {
		return corsPolicy{}, err
	}
	set := make(map[string]struct{}, len(origins))
	for _, origin := range origins {
		set[origin] = struct{}{}
	}
	return corsPolicy{
		origins:      set,
		allowAny:     false,
		hostedStrict: true,
	}, nil
}

func allowedOrigin(c *gin.Context, origin string) bool {
	policy, err := parseCORSPolicy(os.Getenv("CANVAS_CORS_ORIGINS"))
	if err != nil {
		return false
	}
	return allowedOriginWithPolicy(c, origin, policy)
}

func parseCORSPolicy(raw string) (corsPolicy, error) {
	policy := corsPolicy{origins: make(map[string]struct{})}
	for _, value := range strings.Split(raw, ",") {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if value == "*" {
			policy.allowAny = true
			continue
		}
		normalized, err := normalizeCORSOrigin(value)
		if err != nil {
			return corsPolicy{}, fmt.Errorf("CANVAS_CORS_ORIGINS contains invalid origin %q: %w", value, err)
		}
		policy.origins[normalized] = struct{}{}
	}
	return policy, nil
}

func normalizeCORSOrigin(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", fmt.Errorf("origin is empty")
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Host == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("origin must be an http or https origin")
	}
	if parsed.Path != "" && parsed.Path != "/" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("origin must not contain a path, query, or fragment")
	}
	return strings.ToLower(parsed.Scheme) + "://" + strings.ToLower(parsed.Host), nil
}

func allowedOriginWithPolicy(c *gin.Context, origin string, policy corsPolicy) bool {
	if policy.hostedStrict {
		normalizedOrigin, err := bootstrap.NormalizeHostedOrigin(origin)
		if err != nil {
			return false
		}
		_, ok := policy.origins[normalizedOrigin]
		return ok
	}
	normalizedOrigin, err := normalizeCORSOrigin(origin)
	if err != nil {
		return false
	}
	parsed, err := url.Parse(normalizedOrigin)
	if err != nil {
		return false
	}
	requestHost := c.Request.Host
	if forwardedHost := strings.TrimSpace(c.GetHeader("X-Forwarded-Host")); forwardedHost != "" {
		requestHost = strings.TrimSpace(strings.Split(forwardedHost, ",")[0])
	}
	if strings.EqualFold(parsed.Host, strings.TrimSpace(requestHost)) {
		return true
	}
	if policy.allowAny {
		return true
	}
	if _, ok := policy.origins[normalizedOrigin]; ok {
		return true
	}
	if len(policy.origins) > 0 {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	return (host == "localhost" || host == "127.0.0.1" || host == "::1") && (parsed.Scheme == "http" || parsed.Scheme == "https")
}
