package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	mcpTaskWaitDefaultTimeout = 60 * time.Second
	mcpTaskWaitMaxTimeout     = 90 * time.Second
	mcpTaskWaitChunkMax       = 25 * time.Second
	mcpWriteChainTTL          = 5 * time.Minute
	mcpMaxSeenOpIDs           = 256
)

// rebasableCanvasWrites mirrors agent-host/operation-bridge.mjs REBASABLE_WRITES:
// local canvas mutations whose parallel calls from the same read revision can
// safely rebase onto this session's own write-chain head. Full-document writes
// (canvas.document.commit / canvas.document.patch) and undo are never rebased.
var rebasableCanvasWrites = map[string]bool{
	"canvas.nodes.create":         true,
	"canvas.edge.create":          true,
	"canvas.edges.create":         true,
	"canvas.node.update":          true,
	"canvas.node.configure":       true,
	"canvas.nodes.configure":      true,
	"canvas.node.move":            true,
	"canvas.nodes.move":           true,
	"canvas.video.extract_frames": true,
	"canvas.video.separate_audio": true,
	"canvas.video.add_label":      true,
	"canvas.video.proof_reel":     true,
	"canvas.video.split_shots":    true,
	"canvas.image.split_grid":     true,
	"canvas.media.upscale":        true,
	"canvas.video.smart_erase":    true,
	"canvas.script.rows.append":   true,
	"canvas.script.row.update":    true,
	"canvas.script.row.remove":    true,
}

type mcpWriteChain struct {
	start     int64
	head      int64
	updatedAt time.Time
}

type mcpSeenOp struct {
	requestedRev int64
	sentRev      int64
}

// mcpCanvasCoordinator serializes concurrent writes per canvas within an MCP
// session (respecting context cancellation) and safely rebases parallel local
// mutations from the same base revision onto this session's latest head while
// preserving exact payload hashes for idempotent operationId retries across
// timeouts/disconnects.
type mcpCanvasCoordinator struct {
	mu       sync.Mutex
	locks    map[string]chan struct{}
	chains   map[string]*mcpWriteChain
	seenOp   map[string]mcpSeenOp
	seenList []string
	now      func() time.Time
}

func newMCPCanvasCoordinator() *mcpCanvasCoordinator {
	return &mcpCanvasCoordinator{
		locks:  map[string]chan struct{}{},
		chains: map[string]*mcpWriteChain{},
		seenOp: map[string]mcpSeenOp{},
		now:    time.Now,
	}
}

func (co *mcpCanvasCoordinator) acquireCanvasLock(ctx context.Context, canvasID string) (func(), error) {
	co.mu.Lock()
	sem, ok := co.locks[canvasID]
	if !ok {
		sem = make(chan struct{}, 1)
		co.locks[canvasID] = sem
	}
	co.mu.Unlock()
	select {
	case sem <- struct{}{}:
		return func() { <-sem }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func seenOpKey(sessionID, canvasID, opID, reqID string) string {
	return sessionID + "\x00" + canvasID + "\x00" + opID + "\x00" + reqID
}

func chainKey(sessionID, canvasID string) string {
	return sessionID + "\x00" + canvasID
}

// prepareRevisionLocked resolves the expectedRevision to send and records
// seenOp BEFORE issuing the HTTP request so a timeout/EOF after server commit
// still replays with the exact same payload hash on retry.
// Chains and seenOp are scoped per MCP session so concurrent remote agents
// sharing an HTTP server never silently rebase one agent's stale write onto
// another agent's revision.
func (co *mcpCanvasCoordinator) prepareRevisionLocked(sessionID, canvasID, opID, reqID string, expectedRev int64) (sentRev int64, rebasedFrom int64, rebased bool, newlyRecorded bool) {
	if reqID != "" {
		if prev, ok := co.seenOp[seenOpKey(sessionID, canvasID, opID, reqID)]; ok {
			if expectedRev == prev.requestedRev && prev.sentRev != expectedRev && rebasableCanvasWrites[opID] {
				return prev.sentRev, expectedRev, true, false
			}
			return expectedRev, 0, false, false
		}
	}
	sentRev = expectedRev
	if rebasableCanvasWrites[opID] {
		ck := chainKey(sessionID, canvasID)
		if chain := co.chains[ck]; chain != nil {
			if co.now().Sub(chain.updatedAt) > mcpWriteChainTTL {
				delete(co.chains, ck)
			} else if chain.start <= expectedRev && expectedRev < chain.head {
				sentRev = chain.head
				rebasedFrom = expectedRev
				rebased = true
			}
		}
	}
	if reqID != "" {
		co.recordSeenOpLocked(sessionID, canvasID, opID, reqID, expectedRev, sentRev)
		newlyRecorded = true
	}
	return sentRev, rebasedFrom, rebased, newlyRecorded
}

func (co *mcpCanvasCoordinator) recordSeenOpLocked(sessionID, canvasID, opID, reqID string, requestedRev, sentRev int64) {
	key := seenOpKey(sessionID, canvasID, opID, reqID)
	if _, exists := co.seenOp[key]; exists {
		return
	}
	co.seenOp[key] = mcpSeenOp{requestedRev: requestedRev, sentRev: sentRev}
	co.seenList = append(co.seenList, key)
	for len(co.seenList) > mcpMaxSeenOpIDs {
		oldest := co.seenList[0]
		co.seenList = co.seenList[1:]
		delete(co.seenOp, oldest)
	}
}

func (co *mcpCanvasCoordinator) forgetSeenOpLocked(sessionID, canvasID, opID, reqID string) {
	if reqID == "" {
		return
	}
	key := seenOpKey(sessionID, canvasID, opID, reqID)
	if _, exists := co.seenOp[key]; !exists {
		return
	}
	delete(co.seenOp, key)
	for i, item := range co.seenList {
		if item == key {
			co.seenList = append(co.seenList[:i], co.seenList[i+1:]...)
			return
		}
	}
}

func isCanvasRevisionConflict(ce *cliError) bool {
	if ce == nil {
		return false
	}
	switch ce.reason {
	case "revision_conflict", "stale_revision", "stale_write", "canvas_changed_since_write":
		return true
	default:
		return false
	}
}

// isDefinitivePreCommitRejection reports whether err proves the backend
// rejected the call before committing an agent_op_records entry. Transport
// failures, timeouts, internal errors, operation_in_progress, and
// operation_id_reused* keep seenOp intact so retries preserve the payload hash.
func isDefinitivePreCommitRejection(err error) bool {
	var ce *cliError
	if !errors.As(err, &ce) || ce == nil {
		return false
	}
	if isCanvasRevisionConflict(ce) {
		return true
	}
	switch ce.reason {
	case "operation_in_progress", "operation_id_reused", "operation_id_reused_with_different_payload", "operation_superseded":
		return false
	}
	switch ce.code {
	case exitUsage, exitNotFound, exitPrecondition, exitForbidden, exitUnsupported, exitBadRequest:
		return true
	default:
		return false
	}
}

func (co *mcpCanvasCoordinator) recordWriteOutcome(sessionID, canvasID, opID, reqID string, sentRev int64, hasExpected, newlyRecorded bool, newRev int64, replayed bool, callErr error) {
	co.mu.Lock()
	defer co.mu.Unlock()
	ck := chainKey(sessionID, canvasID)
	if callErr != nil {
		var ce *cliError
		if errors.As(callErr, &ce) && isCanvasRevisionConflict(ce) {
			delete(co.chains, ck)
		}
		if newlyRecorded && isDefinitivePreCommitRejection(callErr) {
			co.forgetSeenOpLocked(sessionID, canvasID, opID, reqID)
		}
		return
	}
	if !rebasableCanvasWrites[opID] {
		delete(co.chains, ck)
		return
	}
	if !hasExpected || newRev <= sentRev {
		return
	}
	now := co.now()
	chain := co.chains[ck]
	if replayed {
		if chain != nil && now.Sub(chain.updatedAt) <= mcpWriteChainTTL && sentRev == chain.head {
			chain.head = newRev
			chain.updatedAt = now
		}
		return
	}
	if chain != nil && now.Sub(chain.updatedAt) <= mcpWriteChainTTL && sentRev == chain.head {
		chain.head = newRev
		chain.updatedAt = now
		return
	}
	co.chains[ck] = &mcpWriteChain{start: sentRev, head: newRev, updatedAt: now}
}

func (co *mcpCanvasCoordinator) clearChain(sessionID, canvasID string) {
	if co == nil || strings.TrimSpace(canvasID) == "" {
		return
	}
	co.mu.Lock()
	delete(co.chains, chainKey(sessionID, strings.TrimSpace(canvasID)))
	co.mu.Unlock()
}

func (co *mcpCanvasCoordinator) observeRead(sessionID, canvasID string, raw json.RawMessage) {
	if co == nil || canvasID == "" {
		return
	}
	observedRev := extractCanvasRevisionFromRead(raw)
	if observedRev <= 0 {
		return
	}
	ck := chainKey(sessionID, canvasID)
	co.mu.Lock()
	defer co.mu.Unlock()
	if chain := co.chains[ck]; chain != nil && chain.head != observedRev {
		delete(co.chains, ck)
	}
}

type mcpRuntime struct {
	client      *client
	stager      *mcpMediaStager
	coordinator *mcpCanvasCoordinator
	taskChunk   time.Duration
	taskDefault time.Duration
	taskMax     time.Duration
	now         func() time.Time
}

func newMCPRuntime(c *client) *mcpRuntime {
	return &mcpRuntime{
		client:      c,
		stager:      newMCPMediaStager(maxStagedMediaFiles),
		coordinator: newMCPCanvasCoordinator(),
		taskChunk:   mcpTaskWaitChunkMax,
		taskDefault: mcpTaskWaitDefaultTimeout,
		taskMax:     mcpTaskWaitMaxTimeout,
		now:         time.Now,
	}
}

func (rt *mcpRuntime) Close() {
	if rt != nil && rt.stager != nil {
		rt.stager.Close()
	}
}

func (rt *mcpRuntime) callOp(ctx context.Context, req *mcp.CallToolRequest, op opDescriptor, reqID string, args map[string]any) (*mcp.CallToolResult, error) {
	if op.ID == "task.wait" {
		raw, err := rt.callTaskWait(ctx, req, args)
		if err != nil {
			return toolError(err), nil
		}
		return &mcp.CallToolResult{Content: opToolContent(raw, rt.stager)}, nil
	}

	sessionID := ""
	if req != nil && req.Session != nil {
		sessionID = strings.TrimSpace(req.Session.ID())
	}
	canvasID, _ := args["canvasId"].(string)
	canvasID = strings.TrimSpace(canvasID)
	isCanvasWrite := !op.ReadOnly && strings.HasPrefix(op.ID, "canvas.") && canvasID != ""

	var sentRev int64
	var rebasedFrom int64
	var hasExpected bool
	var rebased bool
	var newlyRecorded bool

	if isCanvasWrite && rt.coordinator != nil {
		unlock, err := rt.coordinator.acquireCanvasLock(ctx, canvasID)
		if err != nil {
			return toolError(err), nil
		}
		defer unlock()

		if err := ctx.Err(); err != nil {
			return toolError(err), nil
		}
		if origRev, ok := parseJSONInt64(args["expectedRevision"]); ok {
			hasExpected = true
			rt.coordinator.mu.Lock()
			sentRev, rebasedFrom, rebased, newlyRecorded = rt.coordinator.prepareRevisionLocked(sessionID, canvasID, op.ID, reqID, origRev)
			rt.coordinator.mu.Unlock()
			if rebased {
				args["expectedRevision"] = sentRev
			}
		}
	}

	encodedArgs, err := json.Marshal(args)
	if err != nil {
		if isCanvasWrite && rt.coordinator != nil && newlyRecorded {
			rt.coordinator.mu.Lock()
			rt.coordinator.forgetSeenOpLocked(sessionID, canvasID, op.ID, reqID)
			rt.coordinator.mu.Unlock()
		}
		return toolError(&cliError{code: exitInternal, reason: "encode_failed", msg: err.Error()}), nil
	}
	raw, err := rt.client.callOpCtx(ctx, op.ID, reqID, encodedArgs)
	if isCanvasWrite && rt.coordinator != nil {
		newRev, replayed := extractWriteEnvelopeMeta(raw)
		rt.coordinator.recordWriteOutcome(sessionID, canvasID, op.ID, reqID, sentRev, hasExpected, newlyRecorded, newRev, replayed, err)
	} else if err == nil && op.ID == "canvas.external.write.undo" && canvasID == "" && rt.coordinator != nil {
		rt.coordinator.clearChain(sessionID, extractCanvasIDFromResult(raw))
	}
	if err != nil {
		return toolError(err), nil
	}
	if op.ReadOnly && (op.ID == "canvas.digest" || op.ID == "canvas.get" || op.ID == "canvas.nodes.get") && canvasID != "" && rt.coordinator != nil {
		rt.coordinator.observeRead(sessionID, canvasID, raw)
	}
	if rebased {
		raw = annotateRebasedEnvelope(raw, rebasedFrom)
	}
	return &mcp.CallToolResult{Content: opToolContent(raw, rt.stager)}, nil
}

func (rt *mcpRuntime) callTaskWait(ctx context.Context, req *mcp.CallToolRequest, args map[string]any) (json.RawMessage, error) {
	timeout := rt.taskDefault
	if rawTimeout, provided := args["timeoutMs"]; provided && rawTimeout != nil {
		ms, ok := parseJSONInt64(rawTimeout)
		maxMs := rt.taskMax.Milliseconds()
		if !ok || ms < 0 || ms > maxMs {
			return nil, &cliError{
				code:   exitBadRequest,
				reason: "invalid_params",
				msg:    fmt.Sprintf("timeoutMs 必须是 0 到 %d 之间的整数毫秒", maxMs),
			}
		}
		timeout = time.Duration(ms) * time.Millisecond
	}
	start := rt.now()
	deadline := start.Add(timeout)

	var progressToken any
	if req != nil && req.Params != nil {
		progressToken = req.Params.GetProgressToken()
	}

	maxChunks := 1
	if timeout > 0 && rt.taskChunk > 0 {
		maxChunks = int(math.Ceil(float64(timeout)/float64(rt.taskChunk))) + 3
	}

	var lastRaw json.RawMessage
	for attempt := 0; attempt < maxChunks; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		chunk := timeout
		if timeout > 0 {
			remaining := deadline.Sub(rt.now())
			if remaining <= 0 {
				chunk = 0
			} else if remaining < rt.taskChunk {
				chunk = remaining
			} else {
				chunk = rt.taskChunk
			}
		}
		chunkArgs := make(map[string]any, len(args)+1)
		for k, v := range args {
			chunkArgs[k] = v
		}
		chunkArgs["timeoutMs"] = chunk.Milliseconds()
		encoded, err := json.Marshal(chunkArgs)
		if err != nil {
			return nil, &cliError{code: exitInternal, reason: "encode_failed", msg: err.Error()}
		}
		raw, err := rt.client.callOpCtx(ctx, "task.wait", "", encoded)
		if err != nil {
			return nil, err
		}
		lastRaw = raw
		pending, obsFailed, cancelled, summary := inspectTaskWaitResponse(raw)
		now := rt.now()
		if !pending || obsFailed || cancelled || timeout == 0 || attempt+1 >= maxChunks || !now.Before(deadline) || deadline.Sub(now) < 50*time.Millisecond {
			return raw, nil
		}
		if progressToken != nil && req != nil && req.Session != nil {
			elapsedSec := math.Round(now.Sub(start).Seconds()*10) / 10
			totalSec := math.Round(timeout.Seconds()*10) / 10
			msg := fmt.Sprintf("任务进行中（已等 %.0fs / %.0fs）", elapsedSec, totalSec)
			if summary != "" {
				msg = fmt.Sprintf("%s（已等 %.0fs / %.0fs）", summary, elapsedSec, totalSec)
			}
			_ = req.Session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{
				ProgressToken: progressToken,
				Progress:      elapsedSec,
				Total:         totalSec,
				Message:       msg,
			})
		}
	}
	return lastRaw, nil
}

func inspectTaskWaitResponse(raw json.RawMessage) (pending, observationFailed, cancelled bool, summary string) {
	var env struct {
		Result struct {
			Pending           bool `json:"pending"`
			ObservationFailed bool `json:"observationFailed"`
			Cancelled         bool `json:"cancelled"`
			Tasks             []struct {
				State string `json:"state"`
			} `json:"tasks"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return false, false, false, ""
	}
	done := 0
	for _, t := range env.Result.Tasks {
		if t.State == "completed" || t.State == "failed" {
			done++
		}
	}
	if len(env.Result.Tasks) > 0 {
		summary = fmt.Sprintf("等待任务中（%d/%d 已结束）", done, len(env.Result.Tasks))
	}
	return env.Result.Pending, env.Result.ObservationFailed, env.Result.Cancelled, summary
}

// mcpOpToolSpec enriches MCP tool descriptions and schema limits where the
// local MCP server extends backend HTTP defaults (such as chunked 90s task_wait
// with progress notifications and staged localFilePath for video clips).
func mcpOpToolSpec(op opDescriptor) (description string, schema json.RawMessage) {
	description = op.Summary
	schema = op.Params
	switch op.ID {
	case "task.wait":
		description = "等待生成或渲染任务完成（自动分段轮询并发送 MCP 进度通知，单次最长等 90 秒，默认 60 秒；任务结束立即返回，超时返回 pending 和原 taskId）"
		var parsed map[string]any
		if json.Unmarshal(op.Params, &parsed) == nil {
			if props, ok := parsed["properties"].(map[string]any); ok {
				if timeoutProp, ok := props["timeoutMs"].(map[string]any); ok {
					timeoutProp["maximum"] = int(mcpTaskWaitMaxTimeout.Milliseconds())
					timeoutProp["description"] = "最多等 90000 毫秒，默认 60000（按 25 秒分段向工作区轮询并在等待期间发送进度通知）"
				}
			}
			if encoded, err := json.Marshal(parsed); err == nil {
				schema = encoded
			}
		}
	case "media.inspect":
		description = op.Summary + "。支持看图/听音或直接读本地视频的客户端（如 Antigravity 的 read_file）可直接打开返回的 ImageContent、AudioContent 或只读临时 localFilePath 自审；不支持本地视频/音频读取的客户端（如 Codex / Claude Code）请优先用 media_check + media_review，不必切 mode=video。"
	case "media.check":
		description = op.Summary + "。零费用本机 FFmpeg 技术体检（黑场、冻帧、静音、响度及可选 detectScenes 切点检测），建议在调用付费 media_review 前先执行。"
	case "media.review":
		description = op.Summary + "。将 ≤15 秒视频/音频/图片交给工作区配置的默认多模态审片模型（mediaReviewModel，可能产生费用）并返回文字观察结论（不代表主模型亲自看过/听过）。若当前客户端自身支持看图、听音或读本地视频，可改用 media_inspect 自审；若 media_overview 返回 mediaReviewAvailable=false 或报 media_review_unavailable，先调 model_catalog(capability=\"text\") 选出 reviewModalities 包含 video/audio/image 的模型，并查 beeftv_call(tool=\"workspace.settings.get\")，经用户确认后用 beeftv_call(tool=\"workspace.settings.update\", args={\"defaultModels\":{\"mediaReviewModel\":\"<channelId>::<modelId>\"}}, operationId=\"...\") 配置，或用 beeftv_call(tool=\"canvas.ui.control\", args={\"canvasId\":\"<canvasId>\",\"action\":\"open_settings\",\"settingsSection\":\"models\"}) 打开设置页。"
	}
	return description, schema
}

func boolPtr(v bool) *bool { return &v }

func mcpToolAnnotations(descriptor opDescriptor) *mcp.ToolAnnotations {
	ann := &mcp.ToolAnnotations{ReadOnlyHint: descriptor.ReadOnly}
	if descriptor.Replay == "unsafe" || descriptor.SubmitsGeneration {
		ann.IdempotentHint = false
		ann.OpenWorldHint = boolPtr(true)
	} else if descriptor.ReadOnly {
		ann.IdempotentHint = true
		ann.OpenWorldHint = boolPtr(false)
	}
	return ann
}

func mcpServerInstructions(readOnly bool) string {
	lines := []string{
		"BeefTV MCP 默认直接提供 17 个高频核心工具（下划线命名，兼容旧点号调用），其余操作与底层业务接口按 7 个命名空间（canvas/storyboard/generate/media/timeline/library/workspace）通过 beeftv_discover / beeftv_call 按需发现与调用。",
		"审片与多模态检查流程：",
		"1) 先调 media_overview 取得素材 version 与 mediaReviewAvailable（不要同时传 nodeId 与 assetId）。",
		"2) 再调免费本机体检 media_check 检查黑场、冻帧、静音、响度与可选切点（detectScenes）。",
		"3) 若当前客户端自身具备多模态能力（可接收 ImageContent/AudioContent 或直接读取本地视频/音频路径 localFilePath，如 Antigravity 的 read_file），可直接用 media_inspect 自审。",
		"4) 若当前客户端不支持直接看视频或听音（如 Codex / Claude Code），请调 media_review（带内嵌音轨视频先用 mode=video，仅在提示未读到音轨或需核实台词/音效/配乐时对同区间补调 mode=audio）；注意该结果是审片模型的文字观察。",
		"5) 若 mediaReviewAvailable=false 或报 media_review_unavailable：先用 model_catalog(capability=\"text\") 选出 reviewModalities 包含目标模态（video/audio/image）的多模态模型，并用 beeftv_call(tool=\"workspace.settings.get\") 查看当前默认模型；经用户确认后用 beeftv_call(tool=\"workspace.settings.update\", args={\"defaultModels\":{\"mediaReviewModel\":\"<channelId>::<modelId>\"}}, operationId=\"...\") 局部更新（立刻生效，不会清空其他默认模型），或用 beeftv_call(tool=\"canvas.ui.control\", args={\"canvasId\":\"<canvasId>\",\"action\":\"open_settings\",\"settingsSection\":\"models\"}) 引导用户到「设置 → 模型与渠道」选择「默认审片模型」。",
	}
	if !readOnly {
		lines = append(lines, "所有写操作（含 beeftv_call 调用写操作/写接口）必须提供稳定 operationId，重试同一操作时复用原值以防重复执行或重复扣费。")
	} else {
		lines = append(lines, "当前为只读模式：禁止写入与生成提交；media_review 仍可按工作区当前审片模型配置执行只读观察。")
	}
	return strings.Join(lines, "\n")
}

func parseJSONInt64(v any) (int64, bool) {
	switch n := v.(type) {
	case int:
		return int64(n), true
	case int64:
		return n, true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n {
			return 0, false
		}
		if n < math.MinInt64 || n >= float64(math.MaxInt64) {
			return 0, false
		}
		return int64(n), true
	case json.Number:
		parsed, err := n.Int64()
		if err != nil {
			return 0, false
		}
		return parsed, true
	default:
		return 0, false
	}
}

func extractWriteEnvelopeMeta(raw json.RawMessage) (revision int64, replayed bool) {
	var env struct {
		Revision int64 `json:"revision"`
		Replayed bool  `json:"replayed"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return 0, false
	}
	return env.Revision, env.Replayed
}

func extractCanvasIDFromResult(raw json.RawMessage) string {
	var env struct {
		Result struct {
			CanvasID string `json:"canvasId"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return ""
	}
	return strings.TrimSpace(env.Result.CanvasID)
}

func extractCanvasRevisionFromRead(raw json.RawMessage) int64 {
	var env struct {
		Result struct {
			Revision int64 `json:"revision"`
			Canvas   struct {
				Revision int64 `json:"revision"`
			} `json:"canvas"`
		} `json:"result"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return 0
	}
	if env.Result.Revision > 0 {
		return env.Result.Revision
	}
	return env.Result.Canvas.Revision
}

func annotateRebasedEnvelope(raw json.RawMessage, fromRev int64) json.RawMessage {
	var env map[string]json.RawMessage
	if json.Unmarshal(raw, &env) != nil {
		return raw
	}
	encodedFrom, err := json.Marshal(fromRev)
	if err != nil {
		return raw
	}
	env["rebasedFromRevision"] = encodedFrom
	updated, err := json.Marshal(env)
	if err != nil {
		return raw
	}
	return updated
}
