package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/buildinfo"
	"infinite-canvas/backend/internal/cloudmedia"
	"infinite-canvas/backend/internal/cloudspace"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/conversation"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/desktopnet"
	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/localapp"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/webauth"
	"infinite-canvas/backend/internal/websearch"
	"infinite-canvas/backend/internal/workspace"

	"github.com/gin-gonic/gin"
)

const webCORSAllowedHeaders = "Accept, Content-Type, Authorization, X-Requested-With, X-Canvas-Scene, X-Idempotency-Key, X-Canvas-Trace-ID, X-Canvas-Stream-Client, Traceparent, X-Beeftv-Team-Id"

func openWebRuntime(_ context.Context, cfg Config) (*Runtime, error) {
	if err := cfg.Web.Validate(cfg.DatabaseDriver, cfg.DatabaseURL); err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.DataDir) == "" {
		return nil, errors.New("ProfileWeb 运行目录不能为空")
	}
	reportPhase := func(phase, detail string) {
		if cfg.OnBootPhase != nil {
			cfg.OnBootPhase(phase, detail)
		}
	}
	reportPhase("lock", "正在准备网页端运行时隔离策略")
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}

	// Lock process-wide policies before constructing any HTTP client, outbound
	// dialer, or operation registry in ProfileWeb.
	outbound.SetStrictWebMode(true)
	if cfg.Web.AllowLoopbackHTTP {
		outbound.SetStrictWebAllowedOrigin(cfg.Web.BeefTVOrigin)
	} else {
		outbound.SetStrictWebAllowedOrigin("")
	}
	desktopnet.SetDirectOnly(true)
	operations.SetWebMode(true)
	operations.SetWebSkillScriptSandboxEnabled(cfg.Web.SkillScriptSandboxEnabled)
	succeeded := false
	defer func() {
		if !succeeded {
			outbound.SetStrictWebMode(false)
			desktopnet.SetDirectOnly(false)
			operations.SetWebMode(false)
			operations.SetWebSkillScriptSandboxEnabled(false)
		}
	}()

	reportPhase("database", "正在连接 PostgreSQL 运行时数据库")
	db, err := database.Open(database.Config{
		Driver:  cfg.DatabaseDriver,
		DSN:     cfg.DatabaseURL,
		DataDir: cfg.DataDir,
	})
	if err != nil {
		return nil, err
	}
	cleanupDB := func() {
		if sqlDB, sqlErr := db.DB(); sqlErr == nil {
			_ = sqlDB.Close()
		}
	}
	if err := database.ConfigurePool(db); err != nil {
		cleanupDB()
		return nil, err
	}

	reportPhase("migrate", "正在检查并初始化网页端运行时表结构")
	if cfg.AutoMigrate {
		err = database.MigrateWebSchema(db)
	} else {
		err = database.RequireWebSchema(db)
	}
	if err != nil {
		cleanupDB()
		return nil, err
	}
	if err := operations.ReconcileOrphanedMandateReservations(db); err != nil {
		log.Printf("web_reconcile_orphaned_mandate_reservations_failed err=%v", err)
	}

	reportPhase("services", "正在初始化多租户网页端服务")
	repo := repository.New(db)
	svc := app.NewLocal(repo, cfg.DataDir)
	cleanupService := func() {
		_ = svc.Close()
		cleanupDB()
	}
	if err := svc.ValidateRuntime(); err != nil {
		cleanupService()
		return nil, err
	}
	if err := svc.EnsureDefaultPromptTemplates(); err != nil {
		cleanupService()
		return nil, err
	}
	if err := svc.EnsureBuiltinSkills(); err != nil {
		cleanupService()
		return nil, err
	}
	if err := svc.SkillsDomain().EnsureSkillPackages(); err != nil {
		cleanupService()
		return nil, err
	}
	providerConfig, err := workspace.NewProviderConfig(cfg.DataDir)
	if err != nil {
		cleanupService()
		return nil, err
	}
	beefTVConnection, err := beeftv.NewWebService(beeftv.WebOptions{
		Origin:        cfg.Web.BeefTVOrigin,
		ClientVersion: buildinfo.Current().Version,
	})
	if err != nil {
		cleanupService()
		return nil, err
	}
	svc.SetBeefTV(beefTVConnection)

	webAuthSvc, err := webauth.NewService(db, cfg.Web.ToWebAuthConfig(), nil)
	if err != nil {
		beefTVConnection.Close()
		cleanupService()
		return nil, err
	}
	if len(cfg.Web.AllowedBeefTVUserIDs) > 0 {
		log.Printf("web_beta_allowlist mode=enforced count=%d ids=%v", len(cfg.Web.AllowedBeefTVUserIDs), cfg.Web.AllowedBeefTVUserIDs)
	} else {
		log.Printf("web_beta_allowlist mode=unrestricted")
	}
	beefTVConnection.SetWebCredentialResolver(func(ctx context.Context, userID, teamID string) (beeftv.Credential, error) {
		ta, authErr := webAuthSvc.ResolveActiveTenantAuth(ctx, userID, teamID)
		if authErr != nil {
			return beeftv.Credential{}, authErr
		}
		return ta.Credential, nil
	})

	assistantHost := assistantruntime.New(assistantruntime.Options{
		DataDir:           cfg.DataDir,
		RemoteURL:         cfg.Web.AgentHostURL,
		RemoteToken:       cfg.Web.AgentHostToken,
		MultiTenant:       true,
		TaskWaitStore:     assistantruntime.NewPGTaskWaitStore(db),
		ResolveSignalAuth: canvasHandler.BuildWebSignalAuthResolver(webAuthSvc, beefTVConnection),
	})
	repo.SetOnTaskChanged(func(taskID string) {
		if recErr := operations.ReconcileTaskMandateReservations(db, taskID); recErr != nil {
			log.Printf("web_reconcile_mandate_reservation_failed task=%q err=%v", taskID, recErr)
		}
		assistantHost.NotifyTaskChanged(taskID)
	})
	svc.SetAssistantContinuationSubmitter(canvasHandler.AssistantContinuationSubmitterWithWebAuth(svc, assistantHost, beefTVConnection, webAuthSvc))

	var cloudAPIClient, cloudBlobClient *http.Client
	if cfg.Web.AllowLoopbackHTTP {
		cloudAPIClient = &http.Client{
			Timeout: 30 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		cloudBlobClient = &http.Client{Timeout: 10 * time.Minute}
	}
	cloudSpace := cloudspace.New(cloudspace.Options{
		DB:                  db,
		BeefTV:              beefTVConnection,
		Client:              cloudsync.NewClientWithOptions(cloudAPIClient, cloudBlobClient, cfg.Web.AllowLoopbackHTTP),
		BlobHTTPClient:      cloudBlobClient,
		SessionBridge:       canvasHandler.NewWebAgentHostSessionBridge(assistantHost),
		AllowUnsafeTestURLs: cfg.Web.AllowLoopbackHTTP,
	})
	svc.CanvasService().SetCloudBackend(cloudSpace)
	svc.CanvasService().Library().SetCloudResourceStore(cloudSpace)
	svc.ResourceService().SetCloudResourceStore(cloudSpace)
	svc.SetGenerationDeliveryMedia(cloudSpace.NewDeliveryMedia(func() (int64, error) {
		p, err := svc.RuntimePolicy()
		if err != nil {
			return 0, err
		}
		return int64(p.Resource.GeneratedFileMB) << 20, nil
	}))
	cloudMedia := cloudmedia.New(cloudmedia.Options{
		Space:               cloudSpace,
		APIClient:           cloudAPIClient,
		AllowUnsafeTestURLs: cfg.Web.AllowLoopbackHTTP,
		MaxArtifactBytes: func() int64 {
			p, err := svc.RuntimePolicy()
			if err != nil {
				return 0
			}
			return int64(p.Resource.GeneratedFileMB) << 20
		},
	})
	svc.ResourceService().SetCloudMedia(cloudMedia)
	svc.SkillsDomain().SetDisableLocalScriptExecution(true)
	if cfg.Web.SkillScriptSandboxEnabled {
		var sandboxHTTPClient *http.Client
		if cfg.Web.AllowLoopbackHTTP {
			sandboxHTTPClient = &http.Client{
				Timeout: 180 * time.Second,
				CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
					return http.ErrUseLastResponse
				},
			}
		}
		svc.SkillsDomain().SetRemoteScriptExecutor(cloudmedia.NewSandboxExecutor(cloudSpace, sandboxHTTPClient, cfg.Web.AllowLoopbackHTTP))
		log.Printf("web_skill_script_sandbox mode=enabled")
	}
	repo.SetCloudTaskAdmission(cloudSpace.RequireTaskScopeActive, cloudSpace.SpaceKeyForContext)

	localKernel := app.NewLocalKernel(svc)
	localRoot, err := localapp.New(localapp.Options{
		Workspace:       workspace.NewService(repo),
		Projects:        svc.ProjectService(),
		Assets:          svc.ResourceService(),
		Tasks:           svc.TaskService(),
		Generation:      svc.TaskService(),
		ProviderConfig:  providerConfig,
		ModelCapability: modelcatalog.NewCapabilityNormalizer(svc.PluginDomain().LookupWorkflow),
		Lifecycle:       localKernel,
	})
	if err != nil {
		beefTVConnection.Close()
		cleanupService()
		return nil, err
	}

	router := gin.New()
	_ = router.SetTrustedProxies([]string{"127.0.0.1", "::1"})
	router.Use(gin.LoggerWithFormatter(func(param gin.LogFormatterParams) string {
		return fmt.Sprintf("%s - [%s] \"%s %s\" %d %s %s\n", param.ClientIP, param.TimeStamp.Format(time.RFC3339), param.Method, param.Path, param.StatusCode, param.Latency, param.ErrorMessage)
	}), gin.Recovery())
	router.Use(canvasHandler.RequestCorrelationMiddleware())
	for _, middleware := range cfg.RouterMiddleware {
		router.Use(middleware)
	}
	router.Use(webCORSMiddleware(cfg.Web.AllowedOriginSet(), cfg.Web.AllowLoopbackHTTP))
	router.Use(canvasHandler.MarkWebMode())
	router.Use(canvasHandler.WebModeGuardMiddleware())

	api := router.Group("/api")
	status := newWebSystemStatus(db, svc)
	registerSystemStatusRoutes(api, status)

	api.Use(canvasHandler.WebAuthMiddleware(webAuthSvc, cfg.Web.AgentHostToken, cfg.DataDir))
	canvasHandler.RegisterWebAuthRoutes(api, webAuthSvc)
	canvasHandler.RegisterDesktopCanvasAPIWithDependencies(api, svc, canvasHandler.RuntimeDependencies{
		RequestCoordinator: localKernel,
		ProviderConfig:     localRoot.ProviderConfig,
		ModelCapability:    localRoot.ModelCapability,
		Assets:             localRoot.Assets,
		Tasks:              localRoot.Tasks,
		Generation:         localRoot.Generation,
		BeefTV:             beefTVConnection,
		CloudSpace:         cloudSpace,
		CloudMedia:         cloudMedia,
		WebSearch:          websearch.NewService(cfg.DataDir, beefTVConnection),
		AssistantHost:      assistantHost,
		Conversations:      conversation.New(conversation.NewStore(repo)),
		TextReplay:         svc.TextReplay(),
		Appearance:         svc.AppearanceDomain(),
		WebMode:            true,
		WebAuth:            webAuthSvc,
	})
	router.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{"code": http.StatusNotFound, "msg": "请求不存在"})
	})

	succeeded = true
	return &Runtime{
		cfg:                    cfg,
		db:                     db,
		repo:                   repo,
		service:                svc,
		localApp:               localRoot,
		handler:                router,
		status:                 status,
		beefTV:                 beefTVConnection,
		cloudSpace:             cloudSpace,
		cloudMedia:             cloudMedia,
		assistantHost:          assistantHost,
		serveErr:               make(chan error, 1),
		closedCh:               make(chan struct{}),
		workspaceBootstrapDone: make(chan struct{}),
	}, nil
}

func webCORSMiddleware(allowedOrigins map[string]struct{}, allowLoopbackHTTP bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin != "" {
			norm, err := webauth.NormalizeWebOrigin(origin, allowLoopbackHTTP)
			if err != nil {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
					"code":   http.StatusForbidden,
					"reason": "cors_origin_forbidden",
					"msg":    "不允许的跨域来源",
				})
				return
			}
			if _, ok := allowedOrigins[norm]; !ok {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
					"code":   http.StatusForbidden,
					"reason": "cors_origin_forbidden",
					"msg":    "不允许的跨域来源",
				})
				return
			}
			c.Header("Access-Control-Allow-Origin", norm)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
		}
		c.Header("Access-Control-Allow-Headers", webCORSAllowedHeaders)
		c.Header("Access-Control-Expose-Headers", "X-Request-ID, X-Canvas-Trace-ID, X-Diagnostic-Bundle-ID, X-Diagnostic-Schema-Version, X-Canvas-Failure-Category, X-Beeftv-Turn-Admission")
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		c.Header("Access-Control-Max-Age", "86400")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
