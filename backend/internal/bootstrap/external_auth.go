package bootstrap

import (
	"encoding/json"
	"net/http"
	"strings"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/localmount"
	"infinite-canvas/backend/internal/operations"
)

func buildRootRuntimeHandler(
	rt *Runtime,
	svc *app.Service,
	localMountsSvc *localmount.Service,
	businessCatalog *canvasHandler.BusinessCatalog,
	clients *agentops.ClientRegistry,
	launchToken string,
	router http.Handler,
	protected http.Handler,
) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/media/") {
			serveLoopbackMediaTicket(w, r, svc.ResourceService(), svc.PlaybackService(), localMountsSvc)
			return
		}
		externalPathAllowed := false
		opsEntryAllowed := false
		businessMatched := false
		if tool, allowed := businessCatalog.Match(r.Method, r.URL.Path); allowed && isLoopbackRemote(r.RemoteAddr) {
			externalPathAllowed = true
			businessMatched = true
			if reg, valid := clients.Lookup(r.Header.Get("X-Beeftv-Client"), strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))); valid {
				if reg.Mode == agentops.ClientReadOnly && !tool.ReadOnly {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":403,"reason":"read_only_client","msg":"此连接仅支持读取"}`))
					return
				}
				if r.Header.Get("X-Beeftv-Agent-Turn") != "" || r.Header.Get("X-Beeftv-Agent-Token") != "" || !canvasHandler.IsLocalBusinessRequest(r) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":403,"reason":"invalid_external_identity","msg":"外部调用不能使用助手身份"}`))
					return
				}
				if tool.IsPaidExternalSubmission() {
					if guardErr := operations.CheckExternalBusinessPaidGuardrail(svc.Database()); guardErr != nil {
						opErr := operations.AsError(guardErr)
						status := http.StatusPreconditionFailed
						if opErr.Code == operations.CodePermissionDenied {
							status = http.StatusForbidden
						}
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(status)
						_ = json.NewEncoder(w).Encode(map[string]any{
							"code":   status,
							"reason": opErr.Reason,
							"msg":    opErr.Message,
						})
						return
					}
				}
				r = canvasHandler.WithMCPClient(r, string(agentops.NormalizeClientKind(string(reg.Kind))), tool)
				router.ServeHTTP(w, canvasHandler.WithExternalBusinessPrincipal(r, reg.Mode == agentops.ClientReadOnly))
				return
			}
			if r.Header.Get("X-Beeftv-Client") == "" && agentops.OwnerTokenMatches(svc.DataDir(), strings.TrimSpace(r.Header.Get("X-Beeftv-Owner"))) && canvasHandler.IsLocalBusinessRequest(r) {
				if launchToken != "" && r.Header.Get("X-Desktop-Token") != launchToken {
					protected.ServeHTTP(w, r)
					return
				}
				r = canvasHandler.WithMCPClient(r, "local", tool)
				router.ServeHTTP(w, canvasHandler.WithExternalBusinessPrincipal(r, false))
				return
			}
		}
		// External clients receive only their own capability token, never shell credentials.
		// Shared operations also accept registered local clients. Business handlers
		// above use the same mounted catalog for discovery and authorization.
		// Credential issuance and runtime administration retain desktop trust.
		if isOpsEntryPath(r) && isLoopbackRemote(r.RemoteAddr) {
			externalPathAllowed = true
			opsEntryAllowed = true
			if reg, ok := clients.Lookup(r.Header.Get("X-Beeftv-Client"), strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))); ok {
				router.ServeHTTP(w, canvasHandler.WithMCPClient(r, string(agentops.NormalizeClientKind(string(reg.Kind))), canvasHandler.BusinessTool{}))
				return
			}
			if r.Header.Get("X-Beeftv-Client") == "" && agentops.OwnerTokenMatches(svc.DataDir(), strings.TrimSpace(r.Header.Get("X-Beeftv-Owner"))) && canvasHandler.IsLocalBusinessRequest(r) {
				router.ServeHTTP(w, canvasHandler.WithMCPClient(r, "local", canvasHandler.BusinessTool{}))
				return
			}
		}
		if r.Header.Get("X-Beeftv-Client") != "" {
			if externalPathAllowed {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"code":401,"reason":"invalid_client_credentials","msg":"客户端 ID 或 Token 无效，请在「设置 → 外部工具 (MCP)」核对或重新生成凭据"}`))
				return
			}
			if launchToken != "" && r.Header.Get("X-Desktop-Token") != launchToken {
				protected.ServeHTTP(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"code":403,"reason":"external_business_forbidden","msg":"该接口不支持外部调用"}`))
			return
		}
		ownerHdr := strings.TrimSpace(r.Header.Get("X-Beeftv-Owner"))
		desktopHdr := strings.TrimSpace(r.Header.Get("X-Desktop-Token"))
		if launchToken != "" && desktopHdr == "" && isLoopbackRemote(r.RemoteAddr) {
			if r.URL.Path == "/api/ops/clients" {
				if ownerHdr != "" {
					if !agentops.OwnerTokenMatches(svc.DataDir(), ownerHdr) {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(http.StatusUnauthorized)
						_, _ = w.Write([]byte(`{"code":401,"reason":"invalid_owner_token","msg":"本机 Owner 凭据无效，请在桌面端「设置 → 外部工具 (MCP)」一键接入；桌面端自动化脚本需同时提供有效的 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN"}`))
						return
					}
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"code":403,"reason":"desktop_token_required","msg":"桌面端模式下登记客户端除 BEEFTV_OWNER_TOKEN 外，还需同时提供 X-Desktop-Token（BEEFTV_DESKTOP_TOKEN）；普通接入请直接在桌面端「设置 → 外部工具 (MCP)」一键接入"}`))
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"code":403,"reason":"client_register_requires_desktop_trust","msg":"外部客户端不能自行注册连接。请打开 BeefTV 桌面端，进入「设置 → 外部工具 (MCP)」一键接入；桌面端自动化脚本需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN（仅独立服务模式可单独使用 BEEFTV_OWNER_TOKEN）"}`))
				return
			}
			if opsEntryAllowed && ownerHdr != "" {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"code":401,"reason":"invalid_owner_token","msg":"本机 Owner 凭据无效，请在桌面端「设置 → 外部工具 (MCP)」重新接入或核对环境变量"}`))
				return
			}
			if (opsEntryAllowed || businessMatched) && ownerHdr == "" {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"code":401,"reason":"client_credentials_required","msg":"外部客户端尚未接入 BeefTV，请在桌面端「设置 → 外部工具 (MCP)」一键接入（如接入 Codex、Claude Code 或 Antigravity）并重新连接当前 MCP 客户端"}`))
				return
			}
		}
		if r.Method == http.MethodGet && (r.URL.Path == "/api/workspace/bootstrap" || r.URL.Path == "/workspace/bootstrap") {
			rec := &bootstrapStatusWriter{ResponseWriter: w, status: http.StatusOK}
			protected.ServeHTTP(rec, r)
			if rec.status >= http.StatusOK && rec.status < http.StatusMultipleChoices {
				rt.MarkWorkspaceBootstrapped()
			}
			return
		}
		protected.ServeHTTP(w, r)
	})
}
