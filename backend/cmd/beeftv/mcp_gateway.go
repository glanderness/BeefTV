package main

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"infinite-canvas/backend/internal/operations"
)

const (
	mcpDiscoverToolName       = "beeftv_discover"
	mcpDiscoverLegacyToolName = "beeftv.discover"
	mcpCallToolName           = "beeftv_call"
	mcpCallLegacyToolName     = "beeftv.call"
	mcpOfflineDiscoverNote    = "当前未检测到运行中的 BeefTV 桌面端，以上为内置操作目录；打开 BeefTV 后将自动连接并加载底层业务接口"
	mcpUnauthDiscoverNote     = "当前仅目录可用，尚未连接 BeefTV 工作区；以上为内置操作目录，完成接入后将自动加载底层业务接口与工作区数据"
	mcpConnectHint            = "请在 BeefTV 桌面端打开「设置 → 外部工具 (MCP)」，选择对应工具（如接入 Codex、Claude Code 或 Antigravity）完成一键接入，然后重新连接当前 MCP 客户端。"
	mcpSelfCheckHint          = "接入后可先调用 agent_guide 或 beeftv_discover(category=\"library\") 做一次不收费的只读连接自检。"
)

// mcpToolName 把内部操作 ID（如 canvas.get）转成所有 MCP 客户端与模型接口都接受的
// 下划线工具名（如 canvas_get），避免严格按 ^[a-zA-Z0-9_-]+$ 校验的客户端过滤掉工具。
func mcpToolName(id string) string {
	return strings.ReplaceAll(strings.TrimSpace(id), ".", "_")
}

// mcpToolAliasMiddleware 让 tools/call 兼容历史上按点号发起的工具调用
// （例如 canvas.get -> canvas_get、beeftv.discover -> beeftv_discover），
// 只在 tools/list 暴露下划线工具名，不增加重复工具定义占用上下文。
func mcpToolAliasMiddleware(resolve func(name string) (string, bool)) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if method == "tools/call" && req != nil && resolve != nil {
				if params, ok := req.GetParams().(*mcp.CallToolParamsRaw); ok && params != nil {
					if canonical, found := resolve(params.Name); found {
						params.Name = canonical
					}
				}
			}
			return next(ctx, method, req)
		}
	}
}

// registerUnifiedMCPGatewayDynamic registers beeftv_discover and beeftv_call
// reading from cat dynamically so offline startup, lazy connect, desktop
// restarts, and read-only downgrades all stay accurate without restarting MCP.
func registerUnifiedMCPGatewayDynamic(server *mcp.Server, cat *mcpCatalog, includeBusiness bool) {
	readOnly := cat.readOnly
	c := cat.client
	rt := cat.rt

	discoverSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"category": map[string]any{
				"type":        "string",
				"enum":        []string{"canvas", "storyboard", "generate", "media", "timeline", "library", "workspace"},
				"description": "按 BeefTV 7 个能力命名空间查看全部工具及其完整参数结构；不传参数且不传 query 时只返回 7 个分类总览",
			},
			"query": map[string]any{
				"type":        "string",
				"description": "按工具 ID、说明、路径或中文关键词筛选（如 extract_frames、timeline、style、folder、upscale）",
			},
			"readOnly": map[string]any{
				"type":        "boolean",
				"description": "true 只列只读工具，false 只列写工具；不填列全部",
			},
		},
		"additionalProperties": false,
	}
	discoverDesc := "按 7 个能力命名空间（canvas/storyboard/generate/media/timeline/library/workspace）或关键词发现 BeefTV 扩展操作与底层业务接口（抽帧、音画分离、审片、时间线剪辑导出、角色/风格/素材库、画布工作流、技能与插件等）。不传参先看分类目录，传 category 或 query 取完整参数后用 beeftv_call 调用。"
	server.AddTool(&mcp.Tool{
		Name:        mcpDiscoverToolName,
		Description: discoverDesc,
		InputSchema: discoverSchema,
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		desktopRunning, syncErr := cat.ensureSynced(ctx)
		catalogOnly := false
		authReason := ""
		if desktopRunning && syncErr != nil {
			if !cat.fixedBase && !c.hasAuthCredentials() && isExternalAuthCLIError(syncErr) {
				catalogOnly = true
				if cliErr, ok := syncErr.(*cliError); ok {
					authReason = cliErr.reason
				}
			} else {
				return toolError(syncErr), nil
			}
		}
		offline := !cat.fixedBase && !desktopRunning
		deferredByID, _, _, bizByID, _ := cat.snapshotForGateway(includeBusiness && !offline && !catalogOnly)

		var filter struct {
			Category string `json:"category"`
			Query    string `json:"query"`
			ReadOnly *bool  `json:"readOnly"`
		}
		if request != nil && request.Params != nil && request.Params.Arguments != nil {
			if raw, err := json.Marshal(request.Params.Arguments); err == nil {
				_ = json.Unmarshal(raw, &filter)
			}
		}
		catName := strings.ToLower(strings.TrimSpace(filter.Category))
		q := strings.ToLower(strings.TrimSpace(filter.Query))

		// 无筛选参数时返回极精简的 7 个能力命名空间目录，避免一次倒出上百个接口定义撑爆上下文。
		if catName == "" && q == "" && filter.ReadOnly == nil {
			payload := buildDiscoverSummary(deferredByID, bizByID)
			payload["desktopRunning"] = desktopRunning || cat.fixedBase
			switch {
			case offline:
				payload["connected"] = false
				payload["connectionStatus"] = "offline"
				payload["hint"] = "当前未打开 BeefTV 桌面端；打开后无需重启当前工具，即可通过 beeftv_call 执行。"
				payload["note"] = mcpOfflineDiscoverNote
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
			encoded, err := json.Marshal(payload)
			if err != nil {
				return toolError(err), nil
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(encoded)}}}, nil
		}

		nsSearch := map[string]string{}
		for _, ns := range operations.DefaultNamespaces() {
			nsSearch[ns.Name] = strings.ToLower(ns.Name + " " + strings.Join(ns.Aliases, " "))
		}

		results := make([]map[string]any, 0, 16)
		opIDs := make([]string, 0, len(deferredByID))
		for id := range deferredByID {
			opIDs = append(opIDs, id)
		}
		sort.Strings(opIDs)
		for _, id := range opIDs {
			op := deferredByID[id]
			opCat := normalizedOpCategory(op)
			if catName != "" && opCat != catName {
				continue
			}
			if filter.ReadOnly != nil && op.ReadOnly != *filter.ReadOnly {
				continue
			}
			if q != "" && !strings.Contains(strings.ToLower(opCat+" "+nsSearch[opCat]+" "+op.ID+" "+mcpToolName(op.ID)+" "+op.Summary), q) {
				continue
			}
			var params any
			if len(op.Params) > 0 {
				_ = json.Unmarshal(op.Params, &params)
			}
			results = append(results, map[string]any{
				"id":                op.ID,
				"kind":              "op",
				"category":          opCat,
				"summary":           op.Summary,
				"readOnly":          op.ReadOnly,
				"submitsGeneration": op.SubmitsGeneration,
				"params":            params,
			})
		}

		bizIDs := make([]string, 0, len(bizByID))
		for id := range bizByID {
			bizIDs = append(bizIDs, id)
		}
		sort.Strings(bizIDs)
		for _, id := range bizIDs {
			tool := bizByID[id]
			toolCat := normalizedBusinessCategory(tool)
			if catName != "" && toolCat != catName {
				continue
			}
			if filter.ReadOnly != nil && tool.ReadOnly != *filter.ReadOnly {
				continue
			}
			if q != "" && !strings.Contains(strings.ToLower(toolCat+" "+nsSearch[toolCat]+" "+tool.ID+" "+mcpToolName(tool.ID)+" "+tool.Summary+" "+tool.Path), q) {
				continue
			}
			results = append(results, map[string]any{
				"id":                tool.ID,
				"kind":              "business",
				"category":          toolCat,
				"summary":           tool.Summary,
				"method":            tool.Method,
				"path":              tool.Path,
				"readOnly":          tool.ReadOnly,
				"submitsGeneration": tool.SubmitsGeneration,
				"params":            tool.Params,
			})
		}
		response := map[string]any{
			"mode":     "details",
			"category": catName,
			"query":    q,
			"count":    len(results),
			"tools":    results,
		}
		response["desktopRunning"] = desktopRunning || cat.fixedBase
		switch {
		case offline:
			response["connected"] = false
			response["connectionStatus"] = "offline"
			response["note"] = mcpOfflineDiscoverNote
			response["selfCheck"] = mcpSelfCheckHint
		case catalogOnly:
			response["connected"] = false
			response["connectionStatus"] = "catalog_only"
			if authReason != "" {
				response["authReason"] = authReason
			}
			response["hint"] = mcpConnectHint
			response["note"] = mcpUnauthDiscoverNote
			response["selfCheck"] = mcpSelfCheckHint
		default:
			response["connected"] = true
			response["connectionStatus"] = "connected"
			if readOnly && len(results) == 0 {
				response["note"] = "当前为只读模式，已隐藏写操作。"
			}
		}
		encoded, err := json.Marshal(response)
		if err != nil {
			return toolError(err), nil
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(encoded)}}}, nil
	})

	callSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"tool": map[string]any{"type": "string", "description": "beeftv_discover 返回的工具 ID（工作区操作如 canvas.video.extract_frames 或 canvas_video_extract_frames，底层接口如 business_get_projects）"},
			"args": map[string]any{"type": "object", "additionalProperties": true, "description": "调用工作区操作（kind=op）时的参数对象"},
			"path": map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}, "description": "调用底层接口（kind=business）时的路径参数，如 {\"id\": \"...\"}"},
			"query": map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string"}, "description": "调用底层接口时的查询参数"},
			"body": map[string]any{"description": "调用底层接口时的 JSON 请求体"},
			"filePath": map[string]any{"type": "string", "description": "底层上传接口要读的本机文件路径"},
			"file": map[string]any{
				"type":        "object",
				"description": "底层上传接口的 base64 文件内容（与 filePath 二选一）",
				"properties": map[string]any{
					"name":     map[string]any{"type": "string"},
					"mimeType": map[string]any{"type": "string"},
					"data":     map[string]any{"type": "string"},
				},
				"required": []string{"name", "data"},
			},
			"operationId": map[string]any{"type": "string", "description": func() string {
				if readOnly {
					return "当前为只读模式，无需填写"
				}
				return "写操作必填的稳定幂等键（8–128 位字母、数字或 :_-），重试同一操作时复用同一个值"
			}()},
		},
		"required":             []string{"tool"},
		"additionalProperties": false,
	}
	callDesc := "调用 beeftv_discover 查到的 BeefTV 工作区操作（传 args）或底层业务接口（传 path/query/body）。写操作必须提供稳定 operationId。"
	if readOnly {
		callDesc = "调用 beeftv_discover 查到的只读 BeefTV 操作或只读底层接口。"
	}
	server.AddTool(&mcp.Tool{
		Name:        mcpCallToolName,
		Description: callDesc,
		InputSchema: callSchema,
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: readOnly},
	}, func(ctx context.Context, request *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		if request == nil || request.Params == nil {
			return toolError(fmt.Errorf("missing tool arguments")), nil
		}
		raw, err := json.Marshal(request.Params.Arguments)
		if err != nil {
			return toolError(err), nil
		}
		var payload struct {
			Tool        string         `json:"tool"`
			Args        map[string]any `json:"args"`
			OperationID string         `json:"operationId"`
		}
		if err := json.Unmarshal(raw, &payload); err != nil {
			return toolError(err), nil
		}
		toolID := strings.TrimSpace(payload.Tool)
		desktopRunning, syncErr := cat.ensureSynced(ctx)
		if desktopRunning && syncErr != nil {
			if (toolID == "agent.guide" || toolID == "agent_guide") && !cat.fixedBase && !c.hasAuthCredentials() && isExternalAuthCLIError(syncErr) {
				return bundledAgentGuideResult(true, syncErr), nil
			}
			return toolError(syncErr), nil
		}
		if !cat.fixedBase && !desktopRunning {
			if toolID == "agent.guide" || toolID == "agent_guide" {
				return bundledAgentGuideResult(false, nil), nil
			}
			return toolError(&cliError{
				code:   exitTransportFailure,
				reason: "runtime_not_found",
				msg:    "未发现运行中的 BeefTV 工作区。请先打开 BeefTV（打开后无需重启当前工具，直接重试即可）；若使用自定义目录请检查 BEEFTV_DATA_DIR，独立服务请显式设置 BEEFTV_BASE_URL",
			}), nil
		}
		_, opByID, opByToolName, bizByID, bizByToolName := cat.snapshotForGateway(includeBusiness)
		op, opFound := opByID[toolID]
		if !opFound {
			op, opFound = opByToolName[toolID]
		}
		if opFound {
			args := map[string]any{}
			for k, v := range payload.Args {
				args[k] = v
			}
			reqID := strings.TrimSpace(payload.OperationID)
			if reqID == "" {
				if v, ok := args["operationId"].(string); ok {
					reqID = strings.TrimSpace(v)
				}
			}
			if op.ReadOnly {
				reqID = ""
			} else if reqID == "" {
				return toolError(&cliError{code: exitBadRequest, reason: "missing_operation_id", msg: "写操作必须在参数里提供 operationId，并在重试时复用同一个值"}), nil
			}
			delete(args, "operationId")
			delete(args, "opId")
			return rt.callOp(ctx, request, op, reqID, args)
		}
		bTool, bizFound := bizByID[toolID]
		if !bizFound {
			bTool, bizFound = bizByToolName[toolID]
		}
		if bizFound {
			var bArgs businessArgs
			if err := json.Unmarshal(raw, &bArgs); err != nil {
				return toolError(err), nil
			}
			if err := requireBusinessOperationID(bTool, bArgs); err != nil {
				return toolError(err), nil
			}
			data, err := c.callBusiness(ctx, bTool, bArgs)
			if err != nil {
				return toolError(err), nil
			}
			return &mcp.CallToolResult{Content: businessToolContent(data, rt.stager)}, nil
		}
		return toolError(&cliError{
			code:   exitNotFound,
			reason: "unknown_tool",
			msg:    "没有这个工具或当前连接权限不允许，请先用 beeftv_discover 查找：" + toolID,
		}), nil
	})
}

func buildDiscoverSummary(deferredByID map[string]opDescriptor, bizByID map[string]businessTool) map[string]any {
	opGroups := map[string][]string{}
	for id, op := range deferredByID {
		cat := normalizedOpCategory(op)
		opGroups[cat] = append(opGroups[cat], id)
	}
	bizGroups := map[string][]string{}
	for id, tool := range bizByID {
		cat := normalizedBusinessCategory(tool)
		bizGroups[cat] = append(bizGroups[cat], id)
	}
	nsList := operations.DefaultNamespaces()
	out := make([]map[string]any, 0, len(nsList))
	for _, ns := range nsList {
		ops := opGroups[ns.Name]
		sort.Strings(ops)
		biz := bizGroups[ns.Name]
		sort.Strings(biz)
		sampleBiz := biz
		if len(sampleBiz) > 6 {
			sampleBiz = sampleBiz[:6]
		}
		out = append(out, map[string]any{
			"name":                ns.Name,
			"aliases":             ns.Aliases,
			"description":         ns.Description,
			"instructions":        ns.Instructions,
			"opCount":             len(ops),
			"businessCount":       len(biz),
			"ops":                 ops,
			"sampleBusinessTools": sampleBiz,
		})
	}
	return map[string]any{
		"mode":       "summary",
		"hint":       "传 category（如 media/timeline/library/workspace）或 query 获取完整参数结构，再用 beeftv_call 执行。",
		"namespaces": out,
	}
}

func normalizedOpCategory(op opDescriptor) string {
	if c := strings.ToLower(strings.TrimSpace(op.Category)); c != "" {
		return c
	}
	return operations.CategoryForOp(op.ID)
}

func normalizedBusinessCategory(tool businessTool) string {
	if c := strings.ToLower(strings.TrimSpace(tool.Category)); c != "" {
		return c
	}
	return operations.CategoryForBusinessPath(tool.Path)
}
