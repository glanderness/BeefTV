package bootstrap

import (
	"os"
	"strings"
	"time"

	canvasHandler "infinite-canvas/backend/internal/handler"

	"github.com/gin-gonic/gin"
)

type Profile string

const (
	ProfileServer  Profile = "server"
	ProfileDesktop Profile = "desktop"
	ProfileHosted  Profile = "hosted"

	MinHostedGatewaySecretBytes = canvasHandler.MinHostedGatewaySecretBytes
	DefaultHostedAPIBaseURL     = "https://beeftv.app"
	HostedGatewaySecretHeader   = canvasHandler.HostedGatewaySecretHeader
)

// DefaultServerListenAddr 是服务端 profile 未设置监听地址时的回环地址。
// 该 profile 没有桌面启动令牌；要让局域网或 Compose 网络访问，必须显式设置 CANVAS_BACKEND_ADDR。
const DefaultServerListenAddr = "127.0.0.1:8080"

// HostedConfig configures the single-tenant-per-container hosted web profile.
// Empty fields are resolved from CANVAS_HOSTED_* environment variables (or
// *_FILE paths) during bootstrap.Open so direct callers and cmd/server share
// one fail-closed validation path.
type HostedConfig struct {
	GatewaySecret  string
	APIBaseURL     string
	APIKey         string
	AllowedOrigins []string
}

type Config struct {
	Profile               Profile
	DataDir               string
	DatabaseDriver        string
	DatabaseURL           string
	ListenAddr            string
	LaunchToken           string
	AutoMigrate           bool
	ShutdownTimeout       time.Duration
	AllowPrivateUpstreams *bool
	Hosted                HostedConfig
	RouterMiddleware      []gin.HandlerFunc
	OnBootPhase           func(phase, detail string)
}

func (c Config) withDefaults() Config {
	if c.Profile == "" {
		c.Profile = ProfileServer
	}
	if c.DatabaseDriver == "" {
		c.DatabaseDriver = "sqlite"
	}
	if c.ListenAddr == "" {
		if c.Profile == ProfileDesktop {
			c.ListenAddr = "127.0.0.1:0"
		} else {
			c.ListenAddr = DefaultServerListenAddr
		}
	}
	if c.ShutdownTimeout <= 0 {
		c.ShutdownTimeout = 10 * time.Minute
	}
	if c.Profile == ProfileHosted {
		allowPrivate := false
		c.AllowPrivateUpstreams = &allowPrivate
	}
	return c
}

func effectiveAllowPrivateUpstreams(cfg Config) bool {
	if cfg.Profile == ProfileHosted {
		return false
	}
	if cfg.AllowPrivateUpstreams != nil {
		return *cfg.AllowPrivateUpstreams
	}
	switch strings.ToLower(strings.TrimSpace(os.Getenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS"))) {
	case "0", "false", "no":
		return false
	default:
		return true
	}
}
