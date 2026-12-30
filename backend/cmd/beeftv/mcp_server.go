package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"infinite-canvas/backend/internal/agentguide"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/runtimeinfo"
)

type mcpCatalog struct {
	client      *client
	rt          *mcpRuntime
	server      *mcp.Server
	readOnly    bool
	allOps      bool
	allBusiness bool
	fixedBase   bool

	syncMu sync.Mutex

	mu                 sync.RWMutex
	syncedKey          string
	syncedOnce         bool
	directOps          map[string]opDescriptor
	directToolSig      map[string]string
	deferredOps        map[string]opDescriptor
	allOpsByID         map[string]opDescriptor
	allOpsByTool       map[string]opDescriptor
	bizByID            map[string]businessTool
	bizByTool          map[string]businessTool
	bizToolSig         map[string]string
	aliases            map[string]string
	gatewayRegistered  bool
	gatewayHasBusiness bool
}

func newMCPCatalog(c *client, server *mcp.Server, rt *mcpRuntime, readOnly, allOps, allBusiness bool) *mcpCatalog {
	return &mcpCatalog{
		client:        c,
		rt:            rt,
		server:        server,
		readOnly:      readOnly,
		allOps:        allOps,
		allBusiness:   allBusiness,
		fixedBase:     c.fixedBaseURL,
		directOps:     map[string]opDescriptor{},
		directToolSig: map[string]string{},
		deferredOps:   map[string]opDescriptor{},
		allOpsByID:    map[string]opDescriptor{},
		allOpsByTool:  map[string]opDescriptor{},
		bizByID:       map[string]businessTool{},
		bizByTool:     map[string]businessTool{},
		bizToolSig:    map[string]string{},
		aliases:       map[string]string{},
	}
}

func runtimeKey(info runtimeinfo.Info) string {
	started := ""
	if !info.StartedAt.IsZero() {
		started = info.StartedAt.UTC().Format(time.RFC3339Nano)
	}
	return fmt.Sprintf("%d|%s|%s|%s|%s", info.PID, strings.TrimRight(info.BaseURL, "/"), strings.TrimSpace(info.PipePath), strings.TrimSpace(info.Version), started)
}

func compiledOfflineOps(readOnly bool) []opDescriptor {
	reg := operations.NewRegistry(nil, nil)
	operations.RegisterDefaultOps(reg)
	descs := reg.List(operations.ExternalCaller(readOnly))
	out := make([]opDescriptor, 0, len(descs))
	for _, d := range descs {
		out = append(out, opDescriptor{
			ID:                d.ID,
			Category:          d.Category,
			Summary:           d.Summary,
			ReadOnly:          d.ReadOnly,
			Scope:             string(d.Scope),
			Params:            d.Params,
			Replay:            d.Replay,
			SubmitsGeneration: d.SubmitsGeneration,
		})
	}
	return out
}

func (cat *mcpCatalog) resolveAlias(name string) (string, bool) {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	canonical, ok := cat.aliases[name]
	return canonical, ok
}

func (cat *mcpCatalog) isSyncedFor(key string) bool {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	return cat.syncedOnce && cat.syncedKey == key
}

func (cat *mcpCatalog) hasSyncedOnce() bool {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	return cat.syncedOnce
}

func (cat *mcpCatalog) toolCount() int {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	count := len(cat.directToolSig)
	if cat.allBusiness {
		count += len(cat.bizToolSig)
	}
	if cat.gatewayRegistered {
		count += 2
	}
	return count
}

func (cat *mcpCatalog) lookupDirectOp(id string) (opDescriptor, bool) {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	op, ok := cat.directOps[id]
	return op, ok
}

func (cat *mcpCatalog) lookupBusinessTool(id string) (businessTool, bool) {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	tool, ok := cat.bizByID[id]
	return tool, ok
}

func (cat *mcpCatalog) snapshotForGateway(includeBusiness bool) (deferredByID, opByID, opByTool map[string]opDescriptor, bizByID, bizByTool map[string]businessTool) {
	cat.mu.RLock()
	defer cat.mu.RUnlock()
	deferredByID = make(map[string]opDescriptor, len(cat.deferredOps))
	for k, v := range cat.deferredOps {
		deferredByID[k] = v
	}
	opByID = make(map[string]opDescriptor, len(cat.allOpsByID))
	for k, v := range cat.allOpsByID {
		opByID[k] = v
	}
	opByTool = make(map[string]opDescriptor, len(cat.allOpsByTool))
	for k, v := range cat.allOpsByTool {
		opByTool[k] = v
	}
	if includeBusiness {
		bizByID = make(map[string]businessTool, len(cat.bizByID))
		for k, v := range cat.bizByID {
			bizByID[k] = v
		}
		bizByTool = make(map[string]businessTool, len(cat.bizByTool))
		for k, v := range cat.bizByTool {
			bizByTool[k] = v
		}
	} else {
		bizByID = map[string]businessTool{}
		bizByTool = map[string]businessTool{}
	}
	return deferredByID, opByID, opByTool, bizByID, bizByTool
}

func (cat *mcpCatalog) applyOfflineCatalog() {
	cat.applyCatalog(compiledOfflineOps(cat.readOnly), nil, cat.readOnly, "", false)
}

// syncLive fetches /ops (and /business/tools unless 404) from the active
// workspace and reconciles registered MCP tools without polluting MCP activity.
func (cat *mcpCatalog) syncLive(ctx context.Context, info *runtimeinfo.Info) error {
	cat.syncMu.Lock()
	defer cat.syncMu.Unlock()

	key := "fixed"
	if info != nil {
		key = runtimeKey(*info)
		if cat.isSyncedFor(key) {
			return nil
		}
	}
	ops, err := cat.client.listOpsCtx(ctx, cat.readOnly)
	if err != nil {
		return err
	}
	business, serverReadOnly, businessErr := cat.client.businessTools(ctx)
	if businessErr != nil {
		var unavailable *cliError
		if cat.fixedBase && (!errors.As(businessErr, &unavailable) || unavailable.code != exitNotFound) {
			return businessErr
		}
		business = nil
	}
	markSynced := true
	if info != nil {
		after, found := runtimeinfo.Discover("")
		if !found || runtimeKey(after) != key {
			markSynced = false
		}
	}
	cat.applyCatalog(ops, business, serverReadOnly, key, markSynced)
	return nil
}

// ensureSynced refreshes the catalog lazily when the local desktop workspace
// appears, restarts on a new PID/port, or upgrades to a new version.
// Callers must surface syncErr whenever desktopRunning is true so auth/timeout
// errors are never masked as unknown_tool or an empty business catalog.
func (cat *mcpCatalog) ensureSynced(ctx context.Context) (desktopRunning bool, syncErr error) {
	if cat.fixedBase {
		return true, nil
	}
	info, found := runtimeinfo.Discover("")
	if !found {
		return false, nil
	}
	key := runtimeKey(info)
	if cat.isSyncedFor(key) {
		return true, nil
	}
	syncCtx, cancel := context.WithTimeout(ctx, mcpStartupTimeout)
	defer cancel()
	if err := cat.syncLive(syncCtx, &info); err != nil {
		return true, err
	}
	return true, nil
}

func opToolSignature(desc string, schema json.RawMessage, ann *mcp.ToolAnnotations) string {
	annBytes, _ := json.Marshal(ann)
	return desc + "\x00" + string(schema) + "\x00" + string(annBytes)
}

func businessToolSignature(desc string, schema map[string]any, readOnly bool) string {
	schemaBytes, _ := json.Marshal(schema)
	return desc + "\x00" + string(schemaBytes) + "\x00" + fmt.Sprint(readOnly)
}

func (cat *mcpCatalog) applyCatalog(ops []opDescriptor, business []businessTool, serverReadOnly bool, key string, markSynced bool) {
	effectiveReadOnly := cat.readOnly || serverReadOnly
	directList := make([]opDescriptor, 0, len(ops))
	newDirect := map[string]opDescriptor{}
	newDeferred := map[string]opDescriptor{}
	newAllByID := map[string]opDescriptor{}
	newAllByTool := map[string]opDescriptor{}
	newAliases := map[string]string{}

	for _, op := range ops {
		if !isDefaultMCPOperation(op.ID) {
			continue
		}
		if effectiveReadOnly && !op.ReadOnly {
			continue
		}
		toolName := mcpToolName(op.ID)
		newAllByID[op.ID] = op
		newAllByTool[toolName] = op
		if toolName != op.ID {
			newAliases[op.ID] = toolName
		}
		if cat.allOps || operations.IsCoreDirectMCPOp(op.ID) {
			directList = append(directList, op)
			newDirect[op.ID] = op
		} else {
			newDeferred[op.ID] = op
		}
	}

	newBizByID := map[string]businessTool{}
	newBizByTool := map[string]businessTool{}
	newBizList := make([]businessTool, 0, len(business))
	for _, tool := range business {
		if effectiveReadOnly && !tool.ReadOnly {
			continue
		}
		toolName := mcpToolName(tool.ID)
		newBizByID[tool.ID] = tool
		newBizByTool[toolName] = tool
		if toolName != tool.ID {
			newAliases[tool.ID] = toolName
		}
		newBizList = append(newBizList, tool)
	}

	needGateway := false
	gatewayWithBiz := false
	if cat.allBusiness && len(newBizList) > 0 {
		if len(newDeferred) > 0 {
			needGateway = true
		}
	} else if len(newDeferred) > 0 || len(newBizList) > 0 {
		needGateway = true
		gatewayWithBiz = true
	}
	if needGateway {
		newAliases[mcpDiscoverLegacyToolName] = mcpDiscoverToolName
		newAliases[mcpCallLegacyToolName] = mcpCallToolName
	}

	cat.mu.Lock()
	oldDirectSig := cat.directToolSig
	oldBizSig := cat.bizToolSig
	wasGatewayRegistered := cat.gatewayRegistered
	wasGatewayWithBiz := cat.gatewayHasBusiness
	cat.directOps = newDirect
	cat.deferredOps = newDeferred
	cat.allOpsByID = newAllByID
	cat.allOpsByTool = newAllByTool
	cat.bizByID = newBizByID
	cat.bizByTool = newBizByTool
	cat.aliases = newAliases
	cat.mu.Unlock()

	// Reconcile direct op tools: add only new/changed, remove only dropped.
	nextDirectSig := make(map[string]string, len(directList))
	toRemove := make([]string, 0)
	for _, op := range directList {
		descriptor := op
		toolName := mcpToolName(descriptor.ID)
		desc, schema := mcpOpToolSpec(descriptor)
		ann := mcpToolAnnotations(descriptor)
		sig := opToolSignature(desc, schema, ann)
		nextDirectSig[toolName] = sig
		if oldSig, exists := oldDirectSig[toolName]; exists && oldSig == sig {
			continue
		}
		cat.registerDirectOpTool(toolName, descriptor, desc, schema, ann)
	}
	for oldName := range oldDirectSig {
		if _, keep := nextDirectSig[oldName]; !keep {
			toRemove = append(toRemove, oldName)
		}
	}

	// Reconcile individual business tools when --all-business-tools is enabled.
	nextBizSig := map[string]string{}
	if cat.allBusiness {
		for _, tool := range newBizList {
			descriptor := cloneBusinessTool(tool)
			toolName, schema := prepareBusinessToolSchema(descriptor)
			sig := businessToolSignature(descriptor.Summary, schema, descriptor.ReadOnly)
			nextBizSig[toolName] = sig
			if oldSig, exists := oldBizSig[toolName]; exists && oldSig == sig {
				continue
			}
			cat.registerOneBusinessTool(toolName, descriptor, schema)
		}
	}
	for oldName := range oldBizSig {
		_, keepBiz := nextBizSig[oldName]
		_, keepDirect := nextDirectSig[oldName]
		if !keepBiz && !keepDirect {
			toRemove = append(toRemove, oldName)
		}
	}

	// Reconcile unified gateway tools.
	if needGateway && (!wasGatewayRegistered || wasGatewayWithBiz != gatewayWithBiz) {
		registerUnifiedMCPGatewayDynamic(cat.server, cat, gatewayWithBiz)
	} else if !needGateway && wasGatewayRegistered {
		toRemove = append(toRemove, mcpDiscoverToolName, mcpCallToolName)
	}

	if len(toRemove) > 0 {
		cat.server.RemoveTools(toRemove...)
	}

	cat.mu.Lock()
	cat.directToolSig = nextDirectSig
	cat.bizToolSig = nextBizSig
	cat.gatewayRegistered = needGateway
	cat.gatewayHasBusiness = gatewayWithBiz
	if markSynced {
		cat.syncedKey = key
		cat.syncedOnce = true
	}
	cat.mu.Unlock()
}

func (cat *mcpCatalog) registerDirectOpTool(toolName string, initial opDescriptor, desc string, schema json.RawMessage, ann *mcp.ToolAnnotations) {
	cat.server.AddTool(&mcp.Tool{
		Name:        toolName,
		Description: desc,
		InputSchema: schema,
		Annotations: ann,
	}, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		desktopRunning, syncErr := cat.ensureSynced(ctx)
		if desktopRunning && syncErr != nil {
			if initial.ID == "agent.guide" && cat.isUnauthFallback(syncErr) {
				return bundledAgentGuideResult(cat.client, true, syncErr), nil
			}
			return toolError(syncErr), nil
		}
		if initial.ID == "agent.guide" && !cat.fixedBase && !desktopRunning {
			return bundledAgentGuideResult(cat.client, false, nil), nil
		}
		descriptor := initial
		if current, ok := cat.lookupDirectOp(initial.ID); ok {
			descriptor = current
		} else if desktopRunning && cat.hasSyncedOnce() {
			return toolError(&cliError{
				code:   exitForbidden,
				reason: "operation_unavailable",
				msg:    "当前工作区已移除该操作或无权执行该操作",
			}), nil
		}
		args := map[string]any{}
		if req.Params != nil && req.Params.Arguments != nil {
			raw, err := json.Marshal(req.Params.Arguments)
			if err != nil {
				return toolError(&cliError{code: exitBadRequest, reason: "invalid_arguments", msg: err.Error()}), nil
			}
			if err := json.Unmarshal(raw, &args); err != nil {
				return toolError(&cliError{code: exitBadRequest, reason: "invalid_arguments", msg: err.Error()}), nil
			}
		}
		requestID := ""
		if !descriptor.ReadOnly {
			// 写操作必须由调用方给出稳定幂等键：模型重试同一操作要复用同一个值。
			value, _ := args["operationId"].(string)
			requestID = strings.TrimSpace(value)
			if requestID == "" {
				return toolError(&cliError{code: exitBadRequest, reason: "missing_operation_id",
					msg: "写操作必须在参数里提供 operationId，并在重试时复用同一个值"}), nil
			}
		}
		delete(args, "operationId")
		delete(args, "opId")
		return cat.rt.callOp(ctx, req, descriptor, requestID, args)
	})
}

func (cat *mcpCatalog) registerOneBusinessTool(toolName string, initial businessTool, schema map[string]any) {
	cat.server.AddTool(&mcp.Tool{
		Name:        toolName,
		Description: initial.Summary,
		InputSchema: schema,
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: initial.ReadOnly},
	}, func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		desktopRunning, syncErr := cat.ensureSynced(ctx)
		if desktopRunning && syncErr != nil {
			return toolError(syncErr), nil
		}
		descriptor := initial
		if current, ok := cat.lookupBusinessTool(initial.ID); ok {
			descriptor = current
		} else if desktopRunning && cat.hasSyncedOnce() {
			return toolError(&cliError{
				code:   exitNotFound,
				reason: "unknown_tool",
				msg:    "当前工作区已移除该接口或无权调用：" + initial.ID,
			}), nil
		}
		if request == nil || request.Params == nil {
			return toolError(fmt.Errorf("missing tool arguments")), nil
		}
		var args businessArgs
		raw, err := json.Marshal(request.Params.Arguments)
		if err == nil {
			err = json.Unmarshal(raw, &args)
		}
		if err != nil {
			return toolError(err), nil
		}
		if err := requireBusinessOperationID(descriptor, args); err != nil {
			return toolError(err), nil
		}
		data, err := cat.client.callBusiness(ctx, descriptor, args)
		if err != nil {
			return toolError(err), nil
		}
		return &mcp.CallToolResult{Content: businessToolContent(data, cat.rt.stager)}, nil
	})
}

func cloneBusinessTool(tool businessTool) businessTool {
	if tool.Params == nil {
		return tool
	}
	encoded, err := json.Marshal(tool.Params)
	if err != nil {
		return tool
	}
	var copied map[string]any
	if err := json.Unmarshal(encoded, &copied); err != nil {
		return tool
	}
	tool.Params = copied
	return tool
}

func prepareBusinessToolSchema(descriptor businessTool) (string, map[string]any) {
	params := descriptor.Params
	if params == nil {
		params = map[string]any{"type": "object", "properties": map[string]any{}}
	}
	properties, ok := params["properties"].(map[string]any)
	if !ok || properties == nil {
		properties = map[string]any{}
		params["properties"] = properties
	}
	_, acceptsFile := properties["file"]
	if acceptsFile || descriptor.Method == "PUT" && strings.HasPrefix(descriptor.Path, "/resources/uploads/") && strings.Contains(descriptor.Path, "/chunks/") {
		properties["filePath"] = map[string]any{"type": "string", "description": "Local file read by this external CLI, subject to the external agent's filesystem approval"}
	}
	properties["operationId"] = map[string]any{"type": "string", "description": "Stable idempotency key where supported by the business handler"}
	return mcpToolName(descriptor.ID), params
}

func runMCP(c *client, args []string) error {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Fprintln(os.Stderr, "用法: beeftv mcp serve [--read-only] [--all-ops] [--all-business-tools] [--transport stdio|http] [--listen 127.0.0.1:18390] [--http-path /mcp] [--http-token-file <path>]")
		fmt.Fprintln(os.Stderr)
		fmt.Fprintln(os.Stderr, "启动 BeefTV 本机 MCP 服务。普通接入请在桌面端「设置 → 外部工具 (MCP)」一键接入；未接入时仍可读取内置帮助与工具目录。")
		fmt.Fprintln(os.Stderr, "默认走 stdio；需要让远程/云端 Agent（如配合 Tailscale Serve / Cloudflare Tunnel）接入时使用 --transport http（仅监听回环地址，强制 Bearer 令牌并复用桌面端付费护栏）。")
		return nil
	}
	if len(args) == 0 || args[0] != "serve" {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "mcp 需要 serve"}
	}
	fs := flag.NewFlagSet("mcp serve", flag.ContinueOnError)
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "用法: beeftv mcp serve [--read-only] [--all-ops] [--all-business-tools] [--transport stdio|http] [--listen 127.0.0.1:18390] [--http-path /mcp] [--http-token-file <path>]\n\n")
		fmt.Fprintf(fs.Output(), "启动 BeefTV 本机 MCP 服务。未接入凭据时仅内置帮助与目录可用；请在桌面端「设置 → 外部工具 (MCP)」完成一键接入并重新连接。\n\n")
		fmt.Fprintf(fs.Output(), "参数：\n")
		fmt.Fprintf(fs.Output(), "  --read-only               只暴露只读工具\n")
		fmt.Fprintf(fs.Output(), "  --all-ops                 把全部工作区操作平铺为独立工具\n")
		fmt.Fprintf(fs.Output(), "  --all-business-tools      把每个底层业务接口注册成单独的工具\n")
		fmt.Fprintf(fs.Output(), "  --transport string        传输模式：stdio（默认）或 http（Streamable HTTP；也可用 BEEFTV_MCP_TRANSPORT）\n")
		fmt.Fprintf(fs.Output(), "  --listen string           HTTP 监听地址，仅允许本机回环地址（默认 127.0.0.1:18390；也可用 BEEFTV_MCP_HTTP_LISTEN）\n")
		fmt.Fprintf(fs.Output(), "  --http-path string        HTTP MCP 路径（默认 /mcp，不可与 /healthz 冲突；也可用 BEEFTV_MCP_HTTP_PATH）\n")
		fmt.Fprintf(fs.Output(), "  --http-token-file string  Bearer 令牌文件路径（默认 <BEEFTV_DATA_DIR>/mcp-http.token，自动生成并限制仅当前用户可读；也可用 BEEFTV_MCP_HTTP_TOKEN_FILE 或 ≥16 位的 BEEFTV_MCP_HTTP_TOKEN）\n")
	}
	readOnly := fs.Bool("read-only", false, "只暴露只读工具")
	allOps := fs.Bool("all-ops", os.Getenv("BEEFTV_MCP_ALL_OPS") == "1", "把全部工作区操作平铺为独立工具（默认只直接暴露高频核心工具，其余经 beeftv_discover / beeftv_call 按 7 个能力标签发现与调用）")
	allBusiness := fs.Bool("all-business-tools", os.Getenv("BEEFTV_MCP_ALL_BUSINESS_TOOLS") == "1", "把每个底层业务接口注册成单独的工具（默认经 beeftv_discover / beeftv_call 发现与调用）")
	transportFlag := fs.String("transport", strings.TrimSpace(os.Getenv("BEEFTV_MCP_TRANSPORT")), "传输模式：stdio 或 http")
	listenFlag := fs.String("listen", "", "HTTP 监听地址（仅允许本机回环地址）")
	httpPathFlag := fs.String("http-path", "", "HTTP MCP 路径（默认 /mcp）")
	httpTokenFileFlag := fs.String("http-token-file", "", "HTTP Bearer 令牌文件路径")
	if err := fs.Parse(args[1:]); err != nil {
		return flagError(err)
	}
	transport, err := normalizeMCPTransport(*transportFlag)
	if err != nil {
		return err
	}
	httpFlagProvided := false
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "listen", "http-path", "http-token-file":
			httpFlagProvided = true
		}
	})
	if transport == "stdio" && httpFlagProvided {
		return &cliError{
			code:   exitUsage,
			reason: "http_flag_requires_http_transport",
			msg:    "--listen / --http-path / --http-token-file 仅在 --transport http 下生效",
		}
	}

	var httpCfg mcpHTTPConfig
	if transport == "http" {
		// Validate listen addr, path, and resolve token once before connecting to the desktop workspace.
		httpCfg, err = prepareMCPHTTPConfig(*listenFlag, *httpPathFlag, *httpTokenFileFlag)
		if err != nil {
			return err
		}
		httpCfg.MissingCredsHint = !c.hasAuthCredentials()
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv", Version: "1.0.0"}, &mcp.ServerOptions{Instructions: mcpServerInstructions(*readOnly)})
	rt := newMCPRuntime(c)
	defer rt.Close()

	cat := newMCPCatalog(c, server, rt, *readOnly, *allOps, *allBusiness)
	server.AddReceivingMiddleware(mcpToolAliasMiddleware(cat.resolveAlias))

	var statusLine string
	if c.fixedBaseURL {
		startupCtx, cancel := context.WithTimeout(ctx, mcpStartupTimeout)
		err := cat.syncLive(startupCtx, nil)
		timedOut := errors.Is(startupCtx.Err(), context.DeadlineExceeded)
		cancel()
		if timedOut {
			return &cliError{code: exitTransportFailure, reason: "mcp_startup_timeout", msg: "连接 BeefTV 工作区超过 5 秒，请确认独立服务已启动且 BEEFTV_BASE_URL 正确（若想自动连接桌面版，请去掉 BEEFTV_BASE_URL）"}
		}
		if err != nil {
			return err
		}
		statusLine = fmt.Sprintf("%d 个工具，base=%s（BEEFTV_BASE_URL），client=%s", cat.toolCount(), c.currentBaseURL(), orNone(c.clientID))
	} else {
		// Implicit local desktop discovery never blocks MCP initialize on /ops.
		// Apply the compiled catalog immediately and let the first tool call sync live.
		cat.applyOfflineCatalog()
		extra := ""
		if *allBusiness {
			extra = "，底层业务接口将在打开 BeefTV 后自动加载"
		}
		statusLine = fmt.Sprintf("%d 个工具，base=待连接（将在首次调用时自动连接桌面工作区%s），client=%s", cat.toolCount(), extra, startupClientStatus(c))
	}

	c.servingMCP = true
	if transport == "http" {
		return serveMCPHTTP(ctx, server, httpCfg, statusLine, nil)
	}
	fmt.Fprintf(os.Stderr, "beeftv mcp serve: %s\n", statusLine)
	return server.Run(ctx, &mcp.StdioTransport{})
}

func isDefaultMCPOperation(id string) bool {
	return !strings.HasPrefix(id, "conversation.") && !strings.HasPrefix(id, "skill.publish.") && id != "skill.script.run" && id != "canvas.document.patch"
}

func orNone(value string) string {
	if value == "" {
		return "(未登记的本机调用)"
	}
	return value
}

func startupClientStatus(c *client) string {
	if c.clientID != "" {
		return c.clientID
	}
	if !c.hasAuthCredentials() {
		return "未接入（仅本地目录与内置帮助可用；请在桌面端「设置 → 外部工具 (MCP)」完成一键接入）"
	}
	return "(本机凭据调用)"
}

func (cat *mcpCatalog) isUnauthFallback(syncErr error) bool {
	return !cat.fixedBase && !cat.client.hasAuthCredentials() && isExternalAuthCLIError(syncErr)
}

func applyConnectionStatus(payload map[string]any, c *client, desktopRunning, catalogOnly bool, authReason string, isSummary bool) {
	payload["desktopRunning"] = desktopRunning
	switch {
	case !desktopRunning:
		payload["connected"] = false
		payload["connectionStatus"] = "offline"
		if !c.hasAuthCredentials() {
			payload["note"] = mcpOfflineUnauthNote
			payload["hint"] = mcpOfflineConnectHint
		} else {
			payload["note"] = mcpOfflineDiscoverNote
			if isSummary {
				payload["hint"] = "当前未打开 BeefTV 桌面端；打开后无需重启当前工具，即可直接重试并执行。"
			}
		}
		payload["selfCheck"] = mcpSelfCheckHint
	case catalogOnly:
		payload["connected"] = false
		payload["connectionStatus"] = "catalog_only"
		if authReason != "" {
			payload["authReason"] = authReason
		}
		payload["hint"] = mcpConnectHint
		payload["note"] = mcpUnauthDiscoverNote
		payload["selfCheck"] = mcpSelfCheckHint
	default:
		payload["connected"] = true
		payload["connectionStatus"] = "connected"
	}
}

func bundledAgentGuideResult(c *client, desktopRunning bool, syncErr error) *mcp.CallToolResult {
	g := agentguide.Current()
	payload := map[string]any{
		"name":        g.Name,
		"version":     g.Version,
		"contentHash": g.ContentHash,
		"text":        g.Text,
	}
	authReason := ""
	if cliErr, ok := syncErr.(*cliError); ok {
		authReason = cliErr.reason
	}
	applyConnectionStatus(payload, c, desktopRunning, desktopRunning, authReason, false)
	if !desktopRunning && c.hasAuthCredentials() {
		payload["note"] = "当前未检测到运行中的 BeefTV 桌面端，以上为内置使用说明；打开 BeefTV 后即可连接工作区并调用全部工具。"
	} else if !desktopRunning {
		payload["note"] = "当前未检测到运行中的 BeefTV 桌面端，且尚未完成接入；以上为内置使用说明，打开桌面端并完成一键接入后再重新连接即可使用全部工具。"
	} else {
		payload["note"] = "当前仅本地目录与内置帮助可用，尚未连接 BeefTV 工作区。"
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return toolError(err)
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(encoded)}}}
}

// toolError 把失败以结构化 JSON 返回，模型可以按 code/reason 决定是否重试或澄清。
func toolError(err error) *mcp.CallToolResult {
	payload := map[string]any{"reason": "operation_failed", "message": err.Error()}
	if cliErr, ok := err.(*cliError); ok {
		payload = cliErr.machineError()
	}
	encoded, marshalErr := json.Marshal(payload)
	if marshalErr != nil {
		encoded = []byte(`{"reason":"operation_failed"}`)
	}
	return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: string(encoded)}}}
}
