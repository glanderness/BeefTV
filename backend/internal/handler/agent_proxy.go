package handler

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/skills"
	httptransport "infinite-canvas/backend/internal/transport/http"
)

type agentProxyService interface {
	workspaceOwners
	ownerCredentialDirs
	assistantSettingsService
	assistantOutputsService
	assistantRuntimeRouteService
	assistantSkillScriptService
	assistantReferenceService
	ListGenerationOrders(userID, canvasID string) ([]operations.GenerationOrder, error)
	ApproveGenerationOrderContext(ctx context.Context, userID, proposalID, approvedBy string) (any, error)
	ValidateAssistantAttachments(userID, canvasID string, items []app.AssistantAttachment) error
	ValidateAgentSkills(userID string, pins []skills.Pin) ([]skills.Pin, error)
}

// agentProxyMaxBody 限制转发体积；解析失败或超限都按真实失败返回。
const agentProxyMaxBody = 64 << 10

// agentAssistantTurnMaxBody 放宽创作助手对话回合请求体上限，支持整集剧本与完整制作指令，同时防止异常大包耗尽本机内存。
const agentAssistantTurnMaxBody = 8 << 20

// maxHostJSONBytes 限制从本机助手宿主读取单个 JSON 响应的上限（覆盖 /history 与回放长提示词的 /turns）。
const maxHostJSONBytes = 32 << 20

// hostStartGrace 是宿主从拉起到健康的宽限期：这段时间里状态是「正在启动」而不是「不可达」。
// 必须大于宿主就绪超时，避免慢冷启期间先报不可达。
const hostStartGrace = assistantruntime.DefaultReadyTimeout + 5*time.Second

// agentHostClient 不跟随重定向：避免宿主凭据被转发到其他地址。
func agentHostClient(host *assistantruntime.Host, timeout time.Duration) *http.Client {
	return host.HTTPClient(timeout)
}

// assistantHostOpsURL 用请求自身的 Host 推导操作层基址：桌面形态监听随机端口，猜端口会指向别处。
func assistantHostOpsURL(c *gin.Context) string {
	return "http://" + c.Request.Host + "/api"
}

func assistantLaunchToken(c *gin.Context) string {
	return strings.TrimSpace(c.GetHeader(httptransport.LaunchTokenHeader))
}

// assistantChatHeaderTimeout 只限制等宿主开始回应的时间：此前宿主要读取附件并确认回合归属。
const assistantChatHeaderTimeout = 10 * time.Minute

// assistantChatClient 不设整体超时：http.Client.Timeout 也会截断响应体，而 NDJSON 流要持续到
// 官方回合结束（含模型自动重试与退避）。浏览器离开不取消上游，宿主进程结束时连接随之关闭。
func assistantChatClient(host *assistantruntime.Host, headerTimeout time.Duration) *http.Client {
	return host.StreamHTTPClient(headerTimeout)
}

// newTurnID 是一轮对话的稳定标识：按轮撤销与历史都以此为准。
func newTurnID() string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return hex.EncodeToString([]byte(time.Now().UTC().Format("20060102150405.000000000")))
	}
	return hex.EncodeToString(buf)
}

// assistantSessionIDPattern 覆盖 durable:<uuid> 与旧会话标识；归属由宿主按画布目录核对。
var assistantSessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_:-]{1,128}$`)

// readAssistantBody 读取并解析小型 JSON 请求体，返回原文与解析结果（原文用于原样转给宿主）。
func readAssistantBody[T any](c *gin.Context, shape T) ([]byte, T, bool) {
	return readAssistantBodyLimit(c, shape, agentProxyMaxBody)
}

func readAssistantBodyLimit[T any](c *gin.Context, shape T, maxBytes int64) ([]byte, T, bool) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体读取失败"))
		return nil, shape, false
	}
	if int64(len(body)) > maxBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"code": http.StatusRequestEntityTooLarge, "reason": "body_too_large", "msg": "请求体超过限制"})
		return nil, shape, false
	}
	if len(strings.TrimSpace(string(body))) == 0 {
		body = []byte("{}")
	}
	if err := json.Unmarshal(body, &shape); err != nil {
		fail(c, http.StatusBadRequest, app.BadAuthRequest("请求体不是合法 JSON"))
		return nil, shape, false
	}
	return body, shape, true
}

// RegisterAgentProxyRoutesWithOps 让浏览器通过同源后端使用内置创作助手：
// 页面只发业务消息，宿主凭据由后端注入；宿主不可用时返回明确状态而不是空回复。
func RegisterAgentProxyRoutesWithOps(r gin.IRouter, svc agentProxyService, clients *agentops.ClientRegistry, ui *uiSessionStore, host *assistantruntime.Host, opsRegistry *agentops.Registry, readDBs ...*gorm.DB) {
	var summaryReadDB *gorm.DB
	if len(readDBs) > 0 && readDBs[0] != nil {
		summaryReadDB = readDBs[0]
	}
	client := assistantChatClient(host, assistantChatHeaderTimeout)
	registerAssistantRuntimeRoutes(r, svc, host, opsRegistry)

	guard := func(c *gin.Context, requireWrite bool) bool {
		if !allowWebAuthenticatedRequest(c) {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "forbidden", "msg": "内置助手入口只接受本机或已登录网页会话请求"})
			return false
		}
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return false
		}
		c.Set("agentUserId", user.ID)
		// 身份校验：必须是内置 UI 会话或已登记客户端；CSRF 只是附加约束。
		readOnly, identity, authed, reason := resolveAgentCapability(c, svc, clients, ui, user.ID)
		if !authed {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "unauthenticated", "msg": reason})
			return false
		}
		c.Set("agentIdentity", identity)
		if requireWrite && readOnly {
			// 已登记的只读客户端（或声明只读的调用）不能借代理拿到宿主写权限。
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "read_only_client", "msg": "只读客户端不能通过内置助手发起写操作"})
			return false
		}
		return true
	}

	// 助手行为设置改变脚本确认方式，写入必须与助手入口共用同一套身份与只读校验。
	RegisterAssistantSettingsRoutes(r, svc, guard)
	// 助手个性化说明（AGENTS.md）与快捷指令模板（prompts/*.md），仅限工作区数据目录内读写。
	RegisterAssistantPersonalizationRoutes(r, svc, guard)
	// 内置助手直连的外部 MCP 服务配置（经 @earendil-works/pi-mcp 接入）。
	RegisterAssistantMCPRoutes(r, svc, host, guard)

	hostOpsURL := assistantHostOpsURL
	launchToken := assistantLaunchToken

	unavailable := func(c *gin.Context, reason string) {
		ok(c, gin.H{"available": false, "reason": reason})
	}

	status := func(c *gin.Context) {
		if host == nil {
			unavailable(c, "host_unreachable")
			return
		}
		if host.IsMultiTenant() {
			health := host.Probe(c.Request.Context())
			if !health.OK {
				reason := strings.TrimSpace(health.Reason)
				if reason == "" {
					reason = "host_unreachable"
				}
				ok(c, gin.H{"available": false, "reason": reason, "multiTenant": true})
				return
			}
			ok(c, gin.H{"available": true, "multiTenant": true})
			return
		}
		provider, reason := host.ResolveProvider()
		if reason != "" {
			unavailable(c, reason)
			return
		}
		modelInfo := gin.H{"id": provider.Model, "channelId": provider.ChannelID, "channelName": provider.ChannelName}
		state := host.State()
		if state.Starting {
			ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
			return
		}
		health := host.Probe(c.Request.Context())
		state = host.State()
		if health.OK {
			providerChanged := state.Fingerprint != "" && state.Fingerprint != provider.Fingerprint()
			if providerChanged || host.NeedsRestart(provider) {
				if health.Busy {
					if providerChanged {
						ok(c, gin.H{"available": false, "reason": "host_busy", "model": gin.H{"id": health.Model}})
						return
					}
					if len(health.SupportedThinkingLevels) > 0 {
						modelInfo["supportedThinkingLevels"] = health.SupportedThinkingLevels
					}
					ok(c, gin.H{"available": true, "model": modelInfo})
					return
				}
				if err := host.RestartAsync(provider, hostOpsURL(c), launchToken(c)); err != nil {
					unavailable(c, "host_start_failed")
					return
				}
				ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
				return
			}
			if len(health.SupportedThinkingLevels) > 0 {
				modelInfo["supportedThinkingLevels"] = health.SupportedThinkingLevels
			}
			ok(c, gin.H{"available": true, "model": modelInfo})
			return
		}
		if state.Starting {
			ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
			return
		}
		if state.Running {
			// 宿主进程已带实例证明响应，但 Provider 未就绪（如模型协议不支持）：如果配置中的
			// provider/代理指纹已经变化且宿主空闲，先触发重启到新配置；否则报告真实原因，
			// 不能让前端一直等到启动超时或误报宿主不可达。
			if reason := strings.TrimSpace(health.Reason); health.Instance != "" && reason != "" {
				providerChanged := state.Fingerprint != "" && state.Fingerprint != provider.Fingerprint()
				if providerChanged || host.NeedsRestart(provider) {
					if health.Busy {
						if providerChanged {
							ok(c, gin.H{"available": false, "reason": "host_busy", "model": gin.H{"id": health.Model}})
							return
						}
						unavailable(c, reason)
						return
					}
					if err := host.RestartAsync(provider, hostOpsURL(c), launchToken(c)); err != nil {
						unavailable(c, "host_start_failed")
						return
					}
					ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
					return
				}
				unavailable(c, reason)
				return
			}
			// 探测超时或失败不是空闲证据，不能授权杀掉仍在跑的子进程。
			// 用户显式 POST /assistant/host/restart 才是重试。
			if time.Since(state.LaunchedAt) < hostStartGrace {
				ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
				return
			}
			ok(c, gin.H{"available": false, "reason": "host_unreachable", "model": modelInfo})
			return
		}
		launched, err := host.EnsureAsync(provider, hostOpsURL(c), launchToken(c))
		if err != nil {
			ok(c, gin.H{"available": false, "reason": "host_start_failed", "model": modelInfo})
			return
		}
		if launched || (state.Running && time.Since(state.LaunchedAt) < hostStartGrace) {
			ok(c, gin.H{"available": false, "reason": "host_starting", "model": modelInfo})
			return
		}
		ok(c, gin.H{"available": false, "reason": "host_unreachable", "model": modelInfo})
	}
	guardedStatus := func(c *gin.Context) {
		// 状态查询不含任何凭据，只做本机同源或已鉴权网页请求校验。
		if !allowWebAuthenticatedRequest(c) {
			c.JSON(http.StatusForbidden, gin.H{"code": http.StatusForbidden, "reason": "forbidden"})
			return
		}
		status(c)
	}
	r.GET("/assistant/status", guardedStatus)
	r.GET("/assistant/health", guardedStatus)

	r.POST("/assistant/host/restart", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		if missingAssistantHost(c, host) {
			return
		}
		provider, reason := host.ResolveProvider()
		if reason != "" {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": reason,
				"msg": "助手模型或凭据还没准备好"})
			return
		}
		if err := host.Restart(provider, hostOpsURL(c), launchToken(c)); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_start_failed", "msg": err.Error()})
			return
		}
		ok(c, gin.H{"restarted": true})
	})

	// hostJSONWithTimeout 把一次 JSON 请求转给宿主并原样回传业务结果；宿主凭据只在这里注入。
	hostJSONWithTimeout := func(c *gin.Context, method, path string, body []byte, timeout time.Duration) {
		if host == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		if IsWebModeRequest(c) && (path == "/chat" || path == "/turns" || path == "/steer" || path == "/compact") {
			wrapped, wErr := buildWebAssistantTurnEnvelope(c, body)
			if wErr != nil {
				var appErr *app.AppError
				if errors.As(wErr, &appErr) {
					failService(c, appErr)
				} else {
					failService(c, app.BadAuthRequest(wErr.Error()))
				}
				return
			}
			body = wrapped
		}
		var reader io.Reader
		if body != nil {
			reader = strings.NewReader(string(body))
		}
		upstream, err := host.NewChildRequest(c.Request.Context(), method, path, reader)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		upstream.Header.Set("Content-Type", "application/json")
		if method == http.MethodGet && strings.HasPrefix(path, "/history") {
			attachWebRuntimeAuthHeader(c, upstream)
		}
		resp, err := agentHostClient(host, timeout).Do(upstream)
		if err != nil {
			var netErr net.Error
			if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
				c.JSON(http.StatusGatewayTimeout, gin.H{"code": http.StatusGatewayTimeout, "reason": "host_timeout",
					"msg": "内置创作助手处理超时"})
				return
			}
			c.JSON(http.StatusServiceUnavailable, gin.H{"code": http.StatusServiceUnavailable, "reason": "host_unreachable",
				"msg": "内置创作助手宿主未运行"})
			return
		}
		defer resp.Body.Close()
		payload, _ := io.ReadAll(io.LimitReader(resp.Body, maxHostJSONBytes+1))
		if int64(len(payload)) > maxHostJSONBytes {
			fail(c, http.StatusBadGateway, app.BadAuthRequest("宿主返回数据过大，请新建对话或精简历史后重试"))
			return
		}
		var decoded any
		if err := json.Unmarshal(payload, &decoded); err != nil {
			fail(c, http.StatusBadGateway, app.BadAuthRequest("宿主返回的不是合法 JSON"))
			return
		}
		if resp.StatusCode/100 != 2 {
			reason := "host_unreachable"
			if body, isObject := decoded.(map[string]any); isObject {
				if value, found := body["reason"].(string); found && value != "" {
					reason = value
				}
			}
			c.JSON(resp.StatusCode, gin.H{"code": resp.StatusCode, "reason": reason, "msg": "内置创作助手宿主拒绝了该请求"})
			return
		}
		if strings.HasPrefix(path, "/history?") {
			if history, ok := decoded.(map[string]any); ok {
				installed := installedSkillLabels(svc, c.GetString("agentUserId"))
				turns, _ := history["turns"].([]any)
				for _, value := range turns {
					if turn, ok := value.(map[string]any); ok {
						delete(turn, "proposalsInvalidated")
						turnID, _ := turn["turnId"].(string)
						outputs, err := svc.AssistantTurnOutputs(c.GetString("agentUserId"), strings.TrimSpace(c.Query("canvasId")), turnID)
						if err != nil {
							failService(c, err)
							return
						}
						turn["outputs"] = outputs
						state, err := svc.ReadAssistantTurnHistoryState(c.GetString("agentUserId"), strings.TrimSpace(c.Query("canvasId")), turnID)
						if err != nil {
							failService(c, err)
							return
						}
						var pins []skills.Pin
						if state != nil {
							turn["proposalsInvalidated"] = state.ContinuationInvalidated
							turn["undone"] = state.Undone
							turn["change"] = state.Change
							turn["permissionMode"] = state.PermissionMode
							pins = state.SkillPins
						} else if assistantTurnHasProposals(turn) {
							// Turns without a local assistant_turns receipt (e.g. imported cross-device
							// cloud-sync turns) are always rejected by CheckProposalRunnable; mark their
							// stale proposals invalidated authoritatively in Go without trusting host flags.
							turn["proposalsInvalidated"] = true
						}
						if scriptProposals, spErr := operations.ListTurnSkillScriptProposals(svc.Database(), c.GetString("agentUserId"), strings.TrimSpace(c.Query("canvasId")), turnID); spErr == nil && len(scriptProposals) > 0 {
							turn["scriptProposals"] = scriptProposals
						}
						labelAssistantSkills(turn, pins, installed)
					}
				}
				if active, ok := history["active"].(map[string]any); ok {
					turnID, _ := active["turnId"].(string)
					state, err := svc.ReadAssistantTurnHistoryState(c.GetString("agentUserId"), strings.TrimSpace(c.Query("canvasId")), turnID)
					if err != nil {
						failService(c, err)
						return
					}
					var pins []skills.Pin
					if state != nil {
						pins = state.SkillPins
					}
					labelAssistantSkills(active, pins, installed)
				}
				historyCanvasID := strings.TrimSpace(c.Query("canvasId"))
				historySessionID, _ := history["sessionId"].(string)
				if historySessionID == "" {
					historySessionID = strings.TrimSpace(c.Query("sessionId"))
				}
				if db := svc.Database(); db != nil && historyCanvasID != "" {
					userID := c.GetString("agentUserId")
					hasPriorMandate := operations.HasPriorMandateInTx(db, userID, historyCanvasID, historySessionID)
					if mandate, mErr := operations.FindActiveMandateInTx(db, userID, historyCanvasID, historySessionID, time.Now().UTC()); mErr == nil && mandate != nil {
						history["activeMandate"] = operations.ProjectProductionMandate(*mandate)
						hasPriorMandate = true
					}
					history["hasPriorMandate"] = hasPriorMandate
					if approvals, aErr := operations.ListPendingToolApprovalsInTx(db, userID, historyCanvasID, historySessionID); aErr == nil && len(approvals) > 0 {
						history["pendingApprovals"] = approvals
						if active, ok := history["active"].(map[string]any); ok {
							active["pendingApprovals"] = approvals
						}
					}
				}
			}
		}
		ok(c, decoded)
	}
	hostJSON := func(c *gin.Context, method, path string, body []byte) {
		hostJSONWithTimeout(c, method, path, body, 30*time.Second)
	}

	// requireOwnedCanvas 先验证范围：只能操作当前用户确实拥有的画布，再转发给宿主。
	requireOwnedCanvas := func(c *gin.Context, canvasID string) (json.RawMessage, bool) {
		if strings.TrimSpace(canvasID) == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("canvasId 必填"))
			return nil, false
		}
		raw, err := svc.CanvasService().WithContext(c.Request.Context()).UserCanvasProject(c.GetString("agentUserId"), canvasID)
		if err != nil {
			if isNotFoundCanvasErr(err) {
				fail(c, http.StatusNotFound, app.BadAuthRequest("画布不存在或不属于当前工作区"))
				return nil, false
			}
			failService(c, err)
			return nil, false
		}
		return raw, true
	}

	registerAssistantSkillScriptRoutes(r, svc, host, guard, requireOwnedCanvas)
	registerAssistantMandateRoutes(r, svc, host, guard, requireOwnedCanvas)
	registerAssistantTakeoverRoutes(r, svc, host, guard, requireOwnedCanvas)
	registerAssistantDecisionCardRoutes(r, svc, host, guard, requireOwnedCanvas)
	r.GET("/assistant/sessions", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		canvasID := strings.TrimSpace(c.Query("canvasId"))
		if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
			return
		}
		if deps, okDeps := runtimeDependencies(c); okDeps && deps.CloudSpace != nil {
			if p, hasP := WebPrincipalFromContext(c); hasP {
				_ = deps.CloudSpace.EnsureCanvasSessionsHydrated(c.Request.Context(), p.User.ID, p.EffectiveTeamID, canvasID)
			}
		}
		hostJSON(c, http.MethodGet, "/sessions?canvasId="+url.QueryEscape(canvasID), nil)
	})

	r.POST("/assistant/sessions", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID string `json:"canvasId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if err := svc.AssistantTurns().InvalidateTurnProposals(c.GetString("agentUserId"), payload.CanvasID, ""); err != nil {
			failService(c, err)
			return
		}
		hostJSON(c, http.MethodPost, "/sessions", body)
	})

	r.POST("/assistant/sessions/activate", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID  string `json:"canvasId"`
			SessionID string `json:"sessionId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if err := svc.AssistantTurns().InvalidateTurnProposals(c.GetString("agentUserId"), payload.CanvasID, ""); err != nil {
			failService(c, err)
			return
		}
		hostJSON(c, http.MethodPost, "/sessions/activate", body)
	})

	r.POST("/assistant/sessions/fork", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID  string `json:"canvasId"`
			SessionID string `json:"sessionId"`
			TurnID    string `json:"turnId"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if !assistantSessionIDPattern.MatchString(strings.TrimSpace(payload.SessionID)) || strings.TrimSpace(payload.TurnID) == "" {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("请指定要分叉的会话和轮次"))
			return
		}
		if err := svc.AssistantTurns().InvalidateTurnProposals(c.GetString("agentUserId"), payload.CanvasID, ""); err != nil {
			failService(c, err)
			return
		}
		hostJSON(c, http.MethodPost, "/sessions/fork", body)
	})

	r.DELETE("/assistant/sessions/:sessionId", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		canvasID := strings.TrimSpace(c.Query("canvasId"))
		sessionID := strings.TrimSpace(c.Param("sessionId"))
		if canvasID == "" {
			_, payload, valid := readAssistantBody(c, struct {
				CanvasID string `json:"canvasId"`
			}{})
			if !valid {
				return
			}
			canvasID = strings.TrimSpace(payload.CanvasID)
		}
		if !assistantSessionIDPattern.MatchString(sessionID) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("sessionId 无效"))
			return
		}
		if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
			return
		}
		if err := svc.AssistantTurns().InvalidateTurnProposals(c.GetString("agentUserId"), canvasID, sessionID); err != nil {
			failService(c, err)
			return
		}
		_ = operations.RevokeSessionScriptAllows(svc.Database(), c.GetString("agentUserId"), canvasID, sessionID)
		svc.SkillsDomain().CancelScriptRuns(canvasID, sessionID, "")
		if host != nil && host.TaskWaits() != nil {
			var cancelTenants []string
			if p, okWeb := WebPrincipalFromContext(c); okWeb && p.TenantKey != "" {
				cancelTenants = []string{p.TenantKey}
			}
			host.TaskWaits().Cancel(canvasID, sessionID, 0, cancelTenants...)
		}
		body, _ := json.Marshal(map[string]string{"canvasId": canvasID, "sessionId": sessionID})
		hostJSON(c, http.MethodDelete, "/sessions", body)
	})

	r.GET("/assistant/active-summary", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		userID := c.GetString("agentUserId")
		type activeSessionSummary struct {
			CanvasID             string         `json:"canvasId"`
			SessionID            string         `json:"sessionId,omitempty"`
			TurnID               string         `json:"turnId,omitempty"`
			Busy                 bool           `json:"busy"`
			Phase                string         `json:"phase"`
			Lifecycle            map[string]any `json:"lifecycle,omitempty"`
			ParkedCount          int            `json:"parkedCount,omitempty"`
			PendingApprovalCount int            `json:"pendingApprovalCount,omitempty"`
		}
		sessions := make([]activeSessionSummary, 0)
		approvals := make([]operations.ToolApprovalRecord, 0)
		activeTasks := make([]operations.ActiveCanvasTaskCount, 0)
		conversationCanvasIDs := make([]string, 0)
		canvasSvc := svc.CanvasService().WithContext(c.Request.Context())
		if canvasSvc == nil {
			ok(c, gin.H{
				"sessions":              sessions,
				"pendingApprovals":      approvals,
				"activeTasks":           activeTasks,
				"conversationCanvasIds": conversationCanvasIDs,
			})
			return
		}
		type ownedCanvasMeta struct {
			ok  bool
			rev int64
		}
		ownedCache := map[string]ownedCanvasMeta{}
		lookupOwnedCanvas := func(cid string) (int64, bool) {
			if meta, seen := ownedCache[cid]; seen {
				return meta.rev, meta.ok
			}
			rev, ownErr := canvasSvc.UserCanvasProjectRevision(userID, cid)
			meta := ownedCanvasMeta{ok: ownErr == nil, rev: rev}
			ownedCache[cid] = meta
			return meta.rev, meta.ok
		}
		isOwnedCanvas := func(cid string) bool {
			_, owned := lookupOwnedCanvas(cid)
			return owned
		}
		byCanvas := map[string]int{}
		hostReachable := true
		if host != nil && (host.State().Running || host.IsMultiTenant()) {
			hostReachable = false
			if upstream, err := host.NewChildRequest(c.Request.Context(), http.MethodGet, "/active-summary", nil); err == nil {
				if resp, err := agentHostClient(host, 2*time.Second).Do(upstream); err == nil {
					defer resp.Body.Close()
					if resp.StatusCode/100 == 2 {
						var decoded struct {
							Sessions []activeSessionSummary `json:"sessions"`
						}
						if payload, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20)); readErr == nil && json.Unmarshal(payload, &decoded) == nil {
							hostReachable = true
							for _, item := range decoded.Sessions {
								cid := strings.TrimSpace(item.CanvasID)
								if cid == "" || !item.Busy || !isOwnedCanvas(cid) {
									continue
								}
								item.CanvasID = cid
								byCanvas[cid] = len(sessions)
								sessions = append(sessions, item)
							}
						}
					}
				}
			}
		}
		db := summaryReadDB
		if db == nil {
			db = svc.Database()
		}
		projectsFingerprint := ""
		if db != nil {
			seenApprovalIDs := map[string]bool{}
			approvalCounts := map[string]int{}
			recordPendingApproval := func(ap operations.ToolApprovalRecord) {
				pid := strings.TrimSpace(ap.ProposalID)
				if pid == "" || seenApprovalIDs[pid] {
					return
				}
				seenApprovalIDs[pid] = true
				approvals = append(approvals, ap)
				cid := strings.TrimSpace(ap.CanvasID)
				if cid == "" {
					return
				}
				approvalCounts[cid]++
				if idx, exists := byCanvas[cid]; exists {
					sessions[idx].PendingApprovalCount = approvalCounts[cid]
					sessions[idx].Phase = "approval"
					sessions[idx].Busy = true
				} else {
					byCanvas[cid] = len(sessions)
					sessions = append(sessions, activeSessionSummary{
						CanvasID:             cid,
						SessionID:            ap.SessionID,
						TurnID:               ap.TurnID,
						Busy:                 true,
						Phase:                "approval",
						PendingApprovalCount: approvalCounts[cid],
					})
				}
			}
			if list, err := operations.ListPendingToolApprovalsInTx(db, userID, "", ""); err == nil && len(list) > 0 {
				for _, ap := range list {
					cid := strings.TrimSpace(ap.CanvasID)
					if cid != "" && !isOwnedCanvas(cid) {
						continue
					}
					recordPendingApproval(ap)
				}
			}
			if orders, err := operations.ListPendingGenerationOrdersInTx(db, userID, ""); err == nil && len(orders) > 0 {
				for _, order := range orders {
					if strings.TrimSpace(order.SourceTurnID) != "" {
						continue
					}
					cid := strings.TrimSpace(order.CanvasID)
					if cid == "" {
						continue
					}
					liveRev, owned := lookupOwnedCanvas(cid)
					if !owned {
						continue
					}
					if order.CanvasRevision > 0 && liveRev > 0 && order.CanvasRevision != liveRev {
						continue
					}
					recordPendingApproval(operations.ProjectGenerationOrderAsToolApproval(order))
				}
			}
			if taskCounts, err := operations.ListActiveCanvasTaskCountsInTx(db, userID); err == nil && len(taskCounts) > 0 {
				for _, entry := range taskCounts {
					if entry.CanvasID == "" || entry.TotalCount <= 0 || !isOwnedCanvas(entry.CanvasID) {
						continue
					}
					activeTasks = append(activeTasks, entry)
				}
			}
			if !canvasSvc.HasCloudBackend() {
				if fp, err := operations.CanvasProjectsFingerprintInTx(db, userID); err == nil {
					projectsFingerprint = fp
				}
			}
			if convIDs, err := operations.ListConversationCanvasIDsInTx(db, userID); err == nil && len(convIDs) > 0 {
				conversationCanvasIDs = append(conversationCanvasIDs, convIDs...)
			}
		}
		ok(c, gin.H{
			"sessions":              sessions,
			"pendingApprovals":      approvals,
			"activeTasks":           activeTasks,
			"conversationCanvasIds": conversationCanvasIDs,
			"hostReachable":         hostReachable,
			"projectsFingerprint":   projectsFingerprint,
		})
	})

	r.GET("/assistant/history", func(c *gin.Context) {
		if !guard(c, false) {
			return
		}
		canvasID := strings.TrimSpace(c.Query("canvasId"))
		if _, allowed := requireOwnedCanvas(c, canvasID); !allowed {
			return
		}
		if deps, okDeps := runtimeDependencies(c); okDeps && deps.CloudSpace != nil {
			if p, hasP := WebPrincipalFromContext(c); hasP {
				_ = deps.CloudSpace.EnsureCanvasSessionsHydrated(c.Request.Context(), p.User.ID, p.EffectiveTeamID, canvasID)
			}
		}
		query := "/history?canvasId=" + url.QueryEscape(canvasID)
		if sessionID := strings.TrimSpace(c.Query("sessionId")); sessionID != "" {
			query += "&sessionId=" + url.QueryEscape(sessionID)
		}
		if requestID := strings.TrimSpace(c.Query("requestId")); requestID != "" {
			if !assistantRequestIDPattern.MatchString(requestID) {
				fail(c, http.StatusBadRequest, app.BadAuthRequest("requestId 无效"))
				return
			}
			query += "&requestId=" + url.QueryEscape(requestID)
		}
		hostJSON(c, http.MethodGet, query, nil)
	})

	r.POST("/assistant/compact", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID     string `json:"canvasId"`
			SessionID    string `json:"sessionId"`
			Instructions string `json:"instructions"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if strings.TrimSpace(payload.SessionID) != "" && !assistantSessionIDPattern.MatchString(strings.TrimSpace(payload.SessionID)) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("sessionId 无效"))
			return
		}
		if utf8.RuneCountInString(payload.Instructions) > 4000 {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("压缩说明过长"))
			return
		}
		// 宿主单次模型流超时 180s，代理宽限到 210s（浏览器 240s），避免代理抢先超时误报宿主不可达。
		hostJSONWithTimeout(c, http.MethodPost, "/compact", body, 210*time.Second)
	})

	r.POST("/assistant/session-config", func(c *gin.Context) {
		if !guard(c, true) {
			return
		}
		body, payload, valid := readAssistantBody(c, struct {
			CanvasID      string `json:"canvasId"`
			SessionID     string `json:"sessionId"`
			ThinkingLevel string `json:"thinkingLevel"`
		}{})
		if !valid {
			return
		}
		if _, allowed := requireOwnedCanvas(c, payload.CanvasID); !allowed {
			return
		}
		if strings.TrimSpace(payload.SessionID) != "" && !assistantSessionIDPattern.MatchString(strings.TrimSpace(payload.SessionID)) {
			fail(c, http.StatusBadRequest, app.BadAuthRequest("sessionId 无效"))
			return
		}
		switch strings.TrimSpace(payload.ThinkingLevel) {
		case "off", "minimal", "low", "medium", "high":
		default:
			fail(c, http.StatusBadRequest, app.BadAuthRequest("thinkingLevel 无效"))
			return
		}
		hostJSON(c, http.MethodPost, "/session-config", body)
	})

	registerAgentProxyTurnRoutes(r, svc, host, client, guard, hostJSON, requireOwnedCanvas, hostOpsURL, launchToken, opsRegistry)
}

func assistantTurnHasProposals(turn map[string]any) bool {
	for _, key := range []string{"proposals", "scriptProposals"} {
		if items, ok := turn[key].([]any); ok && len(items) > 0 {
			return true
		}
	}
	return false
}
