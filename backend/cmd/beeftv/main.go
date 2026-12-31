// beeftv 的工作区命令与内置 pi/MCP 共用本地业务操作层，不另开数据库或 worker。
// skills 子命令直接访问远程技能市场，不要求安装或运行桌面应用。
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/buildinfo"
	"infinite-canvas/backend/internal/localipc"
	"infinite-canvas/backend/internal/runtimeinfo"
)

const mcpStartupTimeout = 5 * time.Second

type skipMCPActivityKey struct{}

func withSkipMCPActivity(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, skipMCPActivityKey{}, true)
}

func shouldSkipMCPActivity(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	skip, _ := ctx.Value(skipMCPActivityKey{}).(bool)
	return skip
}

// resolveBaseURL 决定连哪个工作区，并说明来源（诊断输出用，不含任何凭据）。
//
// 桌面应用监听的是动态端口，所以没有显式 BEEFTV_BASE_URL 时不去猜端口，而是读数据
// 目录对应的运行时描述文件：那是正在运行的桌面后端自己写下的地址。文件里的进程已经退出
// 就当它不存在，绝不拿一个过期端口去连别的进程。
func resolveBaseURL() (string, string) {
	if base := strings.TrimSpace(os.Getenv("BEEFTV_BASE_URL")); base != "" {
		return base, "BEEFTV_BASE_URL"
	}
	if info, found := runtimeinfo.Discover(""); found {
		return info.BaseURL, "运行中的桌面工作区"
	}
	return "", "未发现运行中的工作区"
}

// 退出码：机器可读的失败分类，stderr 输出诊断，stdout 只放业务结果。
const (
	exitOK               = 0
	exitInternal         = 1
	exitUsage            = 2
	exitNotFound         = 3
	exitConflict         = 4
	exitPrecondition     = 5
	exitForbidden        = 6
	exitUnsupported      = 7
	exitBadRequest       = 8
	exitTransportFailure = 9
)

type cliError struct {
	code    int
	reason  string
	msg     string
	details map[string]any
}

func (e *cliError) Error() string { return fmt.Sprintf("%s: %s", e.reason, e.msg) }

// machineError 是可被客户端解析的失败结构（CLI --json 与 MCP 错误共用同一形状）。
func (e *cliError) machineError() map[string]any {
	payload := map[string]any{"code": e.code, "reason": e.reason, "message": e.msg}
	if len(e.details) > 0 {
		payload["details"] = e.details
	}
	return payload
}

type client struct {
	mu               sync.Mutex
	servingMCP       bool
	fixedBaseURL     bool
	baseURL          string
	clientID         string
	token            string
	ownerToken       string
	desktopToken     string
	maxResponseBytes int
	http             *http.Client
}

type opDescriptor struct {
	ID                string          `json:"id"`
	Category          string          `json:"category,omitempty"`
	Summary           string          `json:"summary"`
	ReadOnly          bool            `json:"readOnly"`
	Scope             string          `json:"scope"`
	Params            json.RawMessage `json:"params"`
	Replay            string          `json:"replay,omitempty"`
	SubmitsGeneration bool            `json:"submitsGeneration,omitempty"`
}

func validateBaseURL(base string) error {
	parsedBase, parseErr := url.Parse(base)
	if base == "" {
		return nil
	}
	if parseErr != nil || (parsedBase.Scheme != "http" && parsedBase.Scheme != "https") {
		return &cliError{code: exitUsage, reason: "invalid_base_url", msg: "工作区地址不是合法 URL"}
	}
	if parsedBase.User != nil {
		return &cliError{code: exitUsage, reason: "credentials_in_url", msg: "拒绝对带凭据的 URL 发请求"}
	}
	host := parsedBase.Hostname()
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return &cliError{code: exitUsage, reason: "base_url_not_local", msg: "首版仅支持连接本机工作区，拒绝 " + host}
	}
	return nil
}

// resolveClientToken keeps one-click tokens out of process arguments. A token
// file takes precedence over BEEFTV_CLIENT_TOKEN; when the file is missing or
// empty the client is unauthenticated instead of falling back to the env var.
// If the workspace was migrated via storage-location.json, a token file strictly
// inside the old BEEFTV_DATA_DIR is read from the matching relative path under
// the migrated workspace directory.
func canonicalizeExistingPrefix(path string) string {
	clean := filepath.Clean(path)
	var missing []string
	cur := clean
	for {
		resolved, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, missing[i])
			}
			return filepath.Clean(resolved)
		}
		if !errors.Is(err, os.ErrNotExist) {
			return clean
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return clean
		}
		missing = append(missing, filepath.Base(cur))
		cur = parent
	}
}

func resolveClientToken() string {
	if path := strings.TrimSpace(os.Getenv("BEEFTV_CLIENT_TOKEN_FILE")); path != "" {
		// When BEEFTV_DATA_DIR points to a migrated-from workspace and the token
		// file is strictly inside it, prefer the migrated copy even if the old
		// file still exists (e.g. after reconnecting/rotating in the new dir).
		if oldDir := strings.TrimSpace(os.Getenv("BEEFTV_DATA_DIR")); oldDir != "" {
			if newDir, ok := runtimeinfo.ResolveMigratedDataDir(oldDir); ok {
				canonOld := canonicalizeExistingPrefix(oldDir)
				canonPath := canonicalizeExistingPrefix(path)
				if rel, relErr := filepath.Rel(canonOld, canonPath); relErr == nil && rel != "." && filepath.IsLocal(rel) {
					if migratedRaw, migratedErr := os.ReadFile(filepath.Join(newDir, rel)); migratedErr == nil {
						return strings.TrimSpace(string(migratedRaw))
					}
				}
			}
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(raw))
	}
	return strings.TrimSpace(os.Getenv("BEEFTV_CLIENT_TOKEN"))
}

func newClient() (*client, error) {
	base, source := resolveBaseURL()
	if err := validateBaseURL(base); err != nil {
		return nil, err
	}
	c := &client{
		fixedBaseURL: source == "BEEFTV_BASE_URL",
		baseURL:      strings.TrimRight(base, "/"),
		clientID:     strings.TrimSpace(os.Getenv("BEEFTV_CLIENT_ID")),
		token:        resolveClientToken(),
		ownerToken:   strings.TrimSpace(os.Getenv("BEEFTV_OWNER_TOKEN")),
		// 桌面形态整个 API 由桌面启动令牌把关：CLI/MCP 要接同一个桌面工作区就必须出示它。
		// 它只是通过守卫，不改变能力模式——能力仍由 owner/已登记客户端凭据决定。
		desktopToken: strings.TrimSpace(os.Getenv("BEEFTV_DESKTOP_TOKEN")),
	}
	// 凭据头是自定义敏感头，不能依赖标准库只保护 Authorization 的行为：一律不跟随重定向。
	// 单次请求超时在 c.do 按路径设置（常规 60s，3D 导出/长媒体分析与剪辑导出等长耗时操作 210s）。
	c.http = &http.Client{
		Transport: c.newHTTPTransport(),
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return c, nil
}

func (c *client) newHTTPTransport() http.RoundTripper {
	if _, ok := http.DefaultTransport.(*http.Transport); !ok {
		return http.DefaultTransport
	}
	return localipc.NewDynamicHTTPTransport(nil, 0, true)
}

func (c *client) currentEndpoint() (baseURL, pipePath string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fixedBaseURL {
		return c.baseURL, ""
	}
	c.baseURL = ""
	if info, found := runtimeinfo.Discover(""); found && validateBaseURL(info.BaseURL) == nil {
		c.baseURL = strings.TrimRight(info.BaseURL, "/")
		return c.baseURL, strings.TrimSpace(info.PipePath)
	}
	return "", ""
}

func (c *client) currentToken() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if strings.TrimSpace(os.Getenv("BEEFTV_CLIENT_TOKEN_FILE")) != "" {
		c.token = resolveClientToken()
	}
	return c.token
}

func (c *client) hasAuthCredentials() bool {
	return c.clientID != "" ||
		c.currentToken() != "" ||
		c.ownerToken != "" ||
		c.desktopToken != ""
}

func (c *client) runtimeNotFoundError() *cliError {
	if c.servingMCP {
		if !c.hasAuthCredentials() {
			return &cliError{
				code:   exitTransportFailure,
				reason: "runtime_not_found",
				msg:    "未发现运行中的 BeefTV 工作区。请先打开 BeefTV，在「设置 → 外部工具 (MCP)」完成一键接入并重新连接当前 MCP 客户端；若使用自定义目录请检查 BEEFTV_DATA_DIR，独立服务请显式设置 BEEFTV_BASE_URL",
			}
		}
		return &cliError{
			code:   exitTransportFailure,
			reason: "runtime_not_found",
			msg:    "未发现运行中的 BeefTV 工作区。请先打开 BeefTV（已接入后无需重启当前工具，直接重试即可）；若使用自定义目录请检查 BEEFTV_DATA_DIR，独立服务请显式设置 BEEFTV_BASE_URL",
		}
	}
	return &cliError{
		code:   exitTransportFailure,
		reason: "runtime_not_found",
		msg:    "未发现运行中的 BeefTV 工作区。请先打开 BeefTV 后再重试；若使用自定义目录请检查 BEEFTV_DATA_DIR，独立服务请显式设置 BEEFTV_BASE_URL",
	}
}

func isExternalAuthCLIError(err error) bool {
	cliErr, ok := err.(*cliError)
	if !ok || cliErr.code != exitForbidden {
		return false
	}
	switch cliErr.reason {
	case "client_credentials_required", "desktop_token_required", "client_register_requires_desktop_trust", "invalid_client_credentials", "invalid_client_token", "invalid_owner_token", "unauthorized", "forbidden":
		return true
	default:
		return false
	}
}

// Re-read the runtime before dispatch, including business uploads. A failed
// write is never replayed: it may already have reached the previous process.
func (c *client) currentBaseURL() string {
	base, _ := c.currentEndpoint()
	return base
}

func requestTimeoutForPath(path string) time.Duration {
	switch path {
	case "/ops/director.prop.generate_3d":
		return 400 * time.Second
	case "/ops/director.export.pack",
		"/ops/director.stage.create",
		"/ops/media.review",
		"/ops/media.analyze_facts",
		"/ops/media.transcribe",
		"/ops/canvas.video.split_shots",
		"/ops/canvas.video.extract_frames",
		"/ops/canvas.video.separate_audio",
		"/ops/canvas.video.add_label",
		"/ops/canvas.video.proof_reel",
		"/ops/canvas.timeline.render",
		"/ops/canvas.timeline.render_adhoc",
		"/ops/canvas.timeline.deliver":
		return 210 * time.Second
	default:
		return 60 * time.Second
	}
}

func (c *client) do(ctx context.Context, method, path string, body any) (json.RawMessage, error) {
	base, pipe := c.currentEndpoint()
	if base == "" {
		return nil, c.runtimeNotFoundError()
	}
	if pipe != "" {
		ctx = localipc.WithRequiredEndpoint(ctx, pipe)
	}
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, &cliError{code: exitInternal, reason: "encode_failed", msg: err.Error()}
		}
		payload = bytes.NewReader(encoded)
	}
	reqTimeout := requestTimeoutForPath(path)
	reqCtx, cancel := context.WithTimeout(ctx, reqTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, method, base+path, payload)
	if err != nil {
		return nil, &cliError{code: exitUsage, reason: "bad_request", msg: err.Error()}
	}
	req.Header.Set("Content-Type", "application/json")
	if c.servingMCP && !shouldSkipMCPActivity(ctx) {
		req.Header.Set("X-BeefTV-MCP", "1")
	}
	if c.clientID != "" {
		req.Header.Set("X-Beeftv-Client", c.clientID)
		req.Header.Set("Authorization", "Bearer "+c.currentToken())
	}
	if c.ownerToken != "" {
		req.Header.Set("X-Beeftv-Owner", c.ownerToken)
	}
	if c.desktopToken != "" {
		req.Header.Set("X-Desktop-Token", c.desktopToken)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, &cliError{code: exitTransportFailure, reason: "transport_failed", msg: fmt.Sprintf("无法连接本地工作区 %s：%v", base, err)}
	}
	defer resp.Body.Close()
	raw, readErr := readWorkspaceResponseBody(resp.Body, c.responseLimitBytes())
	if readErr != nil {
		return nil, readErr
	}
	if resp.StatusCode == http.StatusOK {
		var envelope struct {
			Code    int             `json:"code"`
			Data    json.RawMessage `json:"data"`
			Reason  string          `json:"reason"`
			Msg     string          `json:"msg"`
			Details map[string]any  `json:"details"`
		}
		if err := json.Unmarshal(raw, &envelope); err != nil || len(envelope.Data) == 0 {
			return nil, &cliError{code: exitInternal, reason: "invalid_envelope", msg: strings.TrimSpace(string(raw[:min(len(raw), 200)]))}
		}
		if envelope.Code != 0 {
			return nil, mapEnvelopeError(envelope.Code, envelope.Reason, envelope.Msg, envelope.Details)
		}
		return envelope.Data, nil
	}
	var failure struct {
		Code    int            `json:"code"`
		Reason  string         `json:"reason"`
		Msg     string         `json:"msg"`
		Details map[string]any `json:"details"`
	}
	_ = json.Unmarshal(raw, &failure)
	if !c.hasAuthCredentials() && failure.Reason == "desktop_token_required" && path != "/ops/clients" {
		return nil, &cliError{
			code:   exitForbidden,
			reason: "client_credentials_required",
			msg:    "外部客户端尚未接入 BeefTV，请在桌面端「设置 → 外部工具 (MCP)」一键接入（如接入 Codex、Claude Code 或 Antigravity）并重新连接当前 MCP 客户端",
		}
	}
	return nil, mapEnvelopeError(resp.StatusCode, failure.Reason, failure.Msg, failure.Details)
}

func mapEnvelopeError(status int, reason, msg string, details map[string]any) error {
	code := exitInternal
	switch status {
	case http.StatusNotFound:
		code = exitNotFound
	case http.StatusConflict:
		code = exitConflict
	case http.StatusPreconditionFailed:
		code = exitPrecondition
	case http.StatusForbidden:
		code = exitForbidden
	case http.StatusUnsupportedMediaType:
		code = exitUnsupported
	case http.StatusBadRequest:
		code = exitBadRequest
	case http.StatusUnauthorized, http.StatusTooManyRequests:
		code = exitForbidden
	}
	if msg == "" {
		msg = http.StatusText(status)
	}
	if len(details) > 0 {
		encoded, _ := json.Marshal(details)
		msg = msg + " " + string(encoded)
	}
	return &cliError{code: code, reason: reason, msg: msg, details: details}
}

// listOps 拉取操作清单。
//
// 服务端已经按调用者身份（登记客户端权限/owner）返回基础集合；`--read-only` 在这里
// 只做本地收紧：即使服务端因为任何原因返回了写操作，只读模式也绝不把它们交给
// MCP 或调用方。查询参数不能用于放宽权限，所以客户端不再发送它。
func (c *client) listOps(readOnly bool) ([]opDescriptor, error) {
	return c.listOpsCtx(context.Background(), readOnly)
}

func (c *client) listOpsCtx(ctx context.Context, readOnly bool) ([]opDescriptor, error) {
	raw, err := c.do(withSkipMCPActivity(ctx), http.MethodGet, "/ops", nil)
	if err != nil {
		return nil, err
	}
	var payload struct {
		Ops []opDescriptor `json:"ops"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, &cliError{code: exitInternal, reason: "invalid_ops_payload", msg: err.Error()}
	}
	if !readOnly {
		return payload.Ops, nil
	}
	tightened := make([]opDescriptor, 0, len(payload.Ops))
	for _, op := range payload.Ops {
		if op.ReadOnly {
			tightened = append(tightened, op)
		}
	}
	return tightened, nil
}

func (c *client) callOp(opID, requestID string, params json.RawMessage) (json.RawMessage, error) {
	return c.callOpCtx(context.Background(), opID, requestID, params)
}

// maxWorkspaceResponseBytes is an intentional CLI safety ceiling for one
// workspace JSON response (covers default 64 MiB canvases plus JSON envelope
// overhead; workspaces configured above that should use canvas.digest or
// canvas.nodes.get).
const maxWorkspaceResponseBytes = 128 << 20

func (c *client) responseLimitBytes() int {
	if c != nil && c.maxResponseBytes > 0 {
		return c.maxResponseBytes
	}
	return maxWorkspaceResponseBytes
}

func readWorkspaceResponseBody(r io.Reader, limit int) ([]byte, error) {
	if limit <= 0 {
		limit = maxWorkspaceResponseBytes
	}
	raw, readErr := io.ReadAll(io.LimitReader(r, int64(limit)+1))
	if readErr != nil {
		return nil, &cliError{code: exitTransportFailure, reason: "read_failed", msg: readErr.Error()}
	}
	if len(raw) > limit {
		limitMiB := limit / (1 << 20)
		if limitMiB <= 0 {
			limitMiB = maxWorkspaceResponseBytes / (1 << 20)
		}
		return nil, &cliError{
			code:   exitInternal,
			reason: "response_too_large",
			msg:    fmt.Sprintf("工作区返回的结果超过 %d MiB；超大画布请改用 canvas.digest 概览或 canvas.nodes.get 按节点读取，媒体检查请缩小区间或减少检查模式", limitMiB),
		}
	}
	return raw, nil
}

func (c *client) callOpCtx(ctx context.Context, opID, requestID string, params json.RawMessage) (json.RawMessage, error) {
	body := map[string]any{"opId": requestID, "params": json.RawMessage(params)}
	return c.do(ctx, http.MethodPost, "/ops/"+opID, body)
}

func main() {
	args := os.Args[1:]
	if err := run(args); err != nil {
		code := exitInternal
		payload := map[string]any{"code": code, "reason": "internal_error", "message": err.Error()}
		var cliErr *cliError
		if ok := asCLIError(err, &cliErr); ok {
			code = cliErr.code
			payload = cliErr.machineError()
		}
		payload["exitCode"] = code
		if wantsJSON(args) && !(len(args) > 0 && args[0] == "mcp") {
			// --json 时失败也要机器可读：结构写 stdout，人话留 stderr。
			if encoded, marshalErr := json.Marshal(payload); marshalErr == nil {
				fmt.Println(string(encoded))
			}
		}
		fmt.Fprintf(os.Stderr, "beeftv: %v\n", err)
		os.Exit(code)
	}
	os.Exit(exitOK)
}

// wantsJSON 判断本次调用是否要求 JSON 输出（用于失败路径也给出机器可读结构）。
func wantsJSON(args []string) bool {
	for _, arg := range args {
		if arg == "--json" || arg == "-json" {
			return true
		}
	}
	return false
}

func asCLIError(err error, target **cliError) bool {
	if e, ok := err.(*cliError); ok {
		*target = e
		return true
	}
	return false
}

func run(args []string) error {
	if len(args) == 0 {
		usage()
		return &cliError{code: exitUsage, reason: "missing_command", msg: "需要一个子命令"}
	}
	// 顶层 --help/-h 与各子命令一致：打印用法后正常退出。
	if args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		usage()
		return nil
	}
	if args[0] == "--version" || args[0] == "version" {
		fmt.Println(buildinfo.Current().Version)
		return nil
	}
	if args[0] == "skills" {
		return runSkills(args[1:])
	}
	if args[0] == "diagnostics" {
		return runDiagnostics(args[1:])
	}
	if args[0] == "plugin" {
		return runPlugin(args[1:])
	}
	c, err := newClient()
	if err != nil {
		return err
	}
	switch args[0] {
	case "ops":
		if len(args) > 1 && args[1] == "call" {
			return runOpsCall(c, args[2:])
		}
		fs := flag.NewFlagSet("ops", flag.ContinueOnError)
		readOnly := fs.Bool("read-only", false, "只列出只读操作")
		jsonOut := fs.Bool("json", false, "输出 JSON")
		if err := fs.Parse(args[1:]); err != nil {
			return flagError(err)
		}
		ops, err := c.listOps(*readOnly)
		if err != nil {
			return err
		}
		if *jsonOut {
			return emitJSON(ops)
		}
		for _, op := range ops {
			kind := "write"
			if op.ReadOnly {
				kind = "read "
			}
			fmt.Printf("%-24s %s  scope=%s  %s\n", op.ID, kind, op.Scope, op.Summary)
		}
		return nil
	case "canvas":
		return runCanvas(c, args[1:])
	case "asset":
		return runAsset(c, args[1:])
	case "task":
		return runTask(c, args[1:])
	case "client":
		return runClient(c, args[1:])
	case "approve":
		return runApprove(c, args[1:])
	case "orders":
		return runOrders(c, args[1:])
	case "writes":
		return runExternalWrites(c, args[1:])
	case "undo":
		return runUndoExternalWrite(c, args[1:])
	case "mcp":
		return runMCP(c, args[1:])
	case "business":
		return runBusiness(c, args[1:])
	default:
		usage()
		return &cliError{code: exitUsage, reason: "unknown_command", msg: "未知子命令: " + args[0]}
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `beeftv — BeefTV 业务操作命令行（连接正在运行的本地工作区）

  beeftv skills help  （远程技能市场，无需运行桌面应用）
  beeftv diagnostics analyze --file <diagnostics.zip>  （离线分析，无需运行桌面应用）
  beeftv plugin validate|try <插件目录>  （离线检查接口插件、预览将发出的请求，无需运行桌面应用）
  beeftv ops [--read-only] [--json]
  beeftv ops call <operation> --params '<json>' [--operation-id <id>] [--json]
  beeftv business discover
  beeftv business call --tool <id> --params '<path/query/body json>' [--operation-id <id>]
  beeftv business upload --file <path> [--target resource|skill|plugin] [--params '<json>'] [--operation-id <id>]
  beeftv canvas create [--title <title>] [--canvas <id>] [--project <projectId>] [--folder <folderId>] --op-id <id> [--json]
  beeftv canvas get --canvas <id> [--json]
  beeftv canvas search [--query <q>] [--page N] [--page-size N] [--json]
  beeftv canvas node update --canvas <id> --node <id> --expected-revision N [--title T] [--prompt P] [--content C] --op-id <id>
  beeftv canvas nodes create --canvas <id> --expected-revision N --node <title:type[:prompt]>... --op-id <id>
  beeftv canvas edge create --canvas <id> --from <nodeId> --to <nodeId> --expected-revision N --op-id <id>
  beeftv asset list [--query <q>] [--kind <kind>] [--favorite] [--recent] [--project <name>] [--generated] [--json]
  beeftv asset get --asset <id> [--json]
  beeftv task get --task <id> [--json]
  beeftv orders [--canvas <id>] [--json]
  beeftv approve <proposalId> [--json]
  beeftv writes [--canvas <id>] [--json]
  beeftv undo <opId|latest> [--canvas <id>] [--json]
  beeftv client register --label <label> [--kind codex|claude|antigravity|cursor|other] [--mode read-only|read-write] [--approval ask|caller|auto]  （桌面版需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN，独立服务需 BEEFTV_OWNER_TOKEN；普通接入请在「设置 → 外部工具 (MCP)」一键接入）
  beeftv mcp serve [--read-only] [--all-ops] [--all-business-tools] [--transport stdio|http] [--listen 127.0.0.1:18390] [--http-path /mcp] [--http-token-file <path>]

连接哪个工作区：不设 BEEFTV_BASE_URL 时自动连正在运行的 BeefTV 桌面应用，端口是动态的。
beeftv mcp serve 在桌面端尚未打开时也会先完成 MCP 握手并暴露内置工具目录，打开或重启 BeefTV 后下一次调用自动连接并刷新目录。
BEEFTV_DATA_DIR 可以指向非默认数据目录；若仍指向迁移前的默认目录或上一版旧目录，会自动跟随到新目录。
Windows 从用户目录下 .beeftv/runtime 读取对应工作区的运行信息，其他平台读取数据目录里的 runtime.json。

凭据：在「设置 → 外部工具 (MCP)」新建连接，把它给出的 BEEFTV_CLIENT_ID 与 BEEFTV_CLIENT_TOKEN
填进环境变量即可，不需要桌面令牌。一键接入改用 BEEFTV_CLIENT_TOKEN_FILE 指向 BeefTV 数据目录里的
凭据文件，令牌不会出现在进程参数里；两者都给时以文件为准，文件不存在或为空按未授权处理。
新连接默认开放全部创作工具，操作审批由外部 Agent 管理。
MCP 默认只直接暴露 17 个高频核心操作，外加 beeftv_discover 与 beeftv_call 两个统一分类入口（工具名统一采用下划线，同时兼容旧的点号调用，按 7 个能力域发现并调用其余操作与全部底层业务接口）；
需要平铺列出全部工作区操作时加 --all-ops（或设 BEEFTV_MCP_ALL_OPS=1），需要把每个底层接口单独列成工具时加 --all-business-tools（或设 BEEFTV_MCP_ALL_BUSINESS_TOOLS=1）。
历史只读凭据继续保持只读；CLI 仍支持显式签发只读凭据。

写操作必须带幂等键（CLI 的 --op-id / --operation-id，MCP 工具参数里的 operationId）：重试同一操作要复用同一个值。
business call 提交生成（会扣费）时 --operation-id 必填，并作为任务的 clientOperationId。

环境变量：BEEFTV_BASE_URL、BEEFTV_DATA_DIR、BEEFTV_CLIENT_ID、BEEFTV_CLIENT_TOKEN、BEEFTV_CLIENT_TOKEN_FILE、
BEEFTV_MCP_TRANSPORT、BEEFTV_MCP_HTTP_LISTEN、BEEFTV_MCP_HTTP_PATH、BEEFTV_MCP_HTTP_TOKEN_FILE、BEEFTV_MCP_HTTP_TOKEN、
BEEFTV_OWNER_TOKEN（owner 可信通道）、BEEFTV_DESKTOP_TOKEN（桌面自身调用）
退出码：0 成功；2 用法；3 未找到；4 冲突；5 前置条件；6 只读/未授权；7 不支持；8 参数；9 连接失败；1 内部
`)
}

func emitJSON(value any) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return &cliError{code: exitInternal, reason: "encode_failed", msg: err.Error()}
	}
	fmt.Println(string(encoded))
	return nil
}

func runCanvas(c *client, args []string) error {
	if len(args) == 0 {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "canvas 需要 create|get|search|node|nodes|edge"}
	}
	switch args[0] {
	case "create":
		return runCanvasCreate(c, args[1:])
	case "get":
		fs := flag.NewFlagSet("canvas get", flag.ContinueOnError)
		canvasID := fs.String("canvas", "", "画布 ID")
		jsonOut := fs.Bool("json", false, "输出 JSON")
		if err := fs.Parse(args[1:]); err != nil {
			return flagError(err)
		}
		if *canvasID == "" {
			return &cliError{code: exitUsage, reason: "missing_flag", msg: "--canvas 必填"}
		}
		raw, err := c.callOp("canvas.get", "", mustJSON(map[string]any{"canvasId": *canvasID}))
		if err != nil {
			return err
		}
		return printResult(raw, *jsonOut)
	case "search":
		fs := flag.NewFlagSet("canvas search", flag.ContinueOnError)
		query := fs.String("query", "", "搜索关键字")
		page := fs.Int("page", 1, "页码")
		pageSize := fs.Int("page-size", 20, "每页数量")
		jsonOut := fs.Bool("json", false, "输出 JSON")
		if err := fs.Parse(args[1:]); err != nil {
			return flagError(err)
		}
		raw, err := c.callOp("canvas.search", "", mustJSON(map[string]any{"query": *query, "page": *page, "pageSize": *pageSize}))
		if err != nil {
			return err
		}
		return printResult(raw, *jsonOut)
	case "node":
		if err := requireVerb("node", args, "update"); err != nil {
			return err
		}
		return runCanvasNodeUpdate(c, args[2:])
	case "nodes":
		if err := requireVerb("nodes", args, "create"); err != nil {
			return err
		}
		return runCanvasNodesCreate(c, args[2:])
	case "edge":
		if err := requireVerb("edge", args, "create"); err != nil {
			return err
		}
		return runCanvasEdgeCreate(c, args[2:])
	default:
		return &cliError{code: exitUsage, reason: "unknown_subcommand", msg: "未知 canvas 子命令: " + args[0]}
	}
}

// requireVerb 校验二级子命令：缺失或未知动词直接按用法错误退出，绝不发 HTTP 请求。
func requireVerb(group string, args []string, verb string) error {
	if len(args) < 2 {
		return &cliError{code: exitUsage, reason: "missing_subcommand",
			msg: fmt.Sprintf("canvas %s 需要子命令 %s", group, verb)}
	}
	if args[1] != verb {
		return &cliError{code: exitUsage, reason: "unknown_subcommand",
			msg: fmt.Sprintf("未知的 canvas %s 子命令 %q（只支持 %s）", group, args[1], verb)}
	}
	return nil
}

// flagError 把 -h/--help 视为正常退出，其余解析失败按用法错误。
// 这里绝不能递归调用自己：非法 flag 会直接打爆栈，而不是给用户一条错误。
func flagError(err error) error {
	if errors.Is(err, flag.ErrHelp) {
		return nil
	}
	return &cliError{code: exitUsage, reason: "bad_flags", msg: err.Error()}
}

func runCanvasCreate(c *client, args []string) error {
	fs := flag.NewFlagSet("canvas create", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "可选自定义画布 ID")
	title := fs.String("title", "", "画布标题（默认：未命名画布）")
	projectID := fs.String("project", "", "可选关联项目 ID")
	folderID := fs.String("folder", "", "可选画布文件夹 ID")
	opID := fs.String("op-id", "", "幂等键（必填）")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	if *opID == "" {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "--op-id 必填"}
	}
	params := map[string]any{}
	if *canvasID != "" {
		params["canvasId"] = *canvasID
	}
	if *title != "" {
		params["title"] = *title
	}
	if *projectID != "" {
		params["projectId"] = *projectID
	}
	if *folderID != "" {
		params["folderId"] = *folderID
	}
	raw, err := c.callOp("canvas.create", *opID, mustJSON(params))
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runCanvasNodeUpdate(c *client, args []string) error {
	fs := flag.NewFlagSet("canvas node update", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "画布 ID")
	nodeID := fs.String("node", "", "节点 ID")
	revision := fs.Int64("expected-revision", 0, "读取画布时的 revision（必填）")
	title := fs.String("title", "", "新标题")
	prompt := fs.String("prompt", "", "新的生成提示词")
	content := fs.String("content", "", "新的内容")
	opID := fs.String("op-id", "", "幂等键（必填）")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	if *canvasID == "" || *nodeID == "" || *opID == "" || *revision <= 0 {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "--canvas/--node/--op-id/--expected-revision 均为必填"}
	}
	patch := map[string]any{}
	// 用「flags 是否出现」判断是否传参：显式传空串是清空语义，不允许用非空值猜测。
	fs.Visit(func(flagValue *flag.Flag) {
		switch flagValue.Name {
		case "title":
			patch["title"] = *title
		case "prompt":
			patch["prompt"] = *prompt
		case "content":
			patch["content"] = *content
		}
	})
	if len(patch) == 0 {
		return &cliError{code: exitUsage, reason: "empty_patch", msg: "至少要给出 --title/--prompt/--content 之一"}
	}
	raw, err := c.callOp("canvas.node.update", *opID, mustJSON(map[string]any{
		"canvasId": *canvasID, "nodeId": *nodeID, "expectedRevision": *revision, "patch": patch}))
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runCanvasNodesCreate(c *client, args []string) error {
	fs := flag.NewFlagSet("canvas nodes create", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "画布 ID")
	revision := fs.Int64("expected-revision", 0, "读取画布时的 revision（必填）")
	opID := fs.String("op-id", "", "幂等键（必填）")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	var specs stringList
	fs.Var(&specs, "node", "节点，格式 title:type[:prompt]，可重复")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	if *canvasID == "" || *opID == "" || *revision <= 0 || len(specs) == 0 {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "--canvas/--op-id/--expected-revision/--node 必填"}
	}
	nodes := make([]map[string]any, 0, len(specs))
	for _, spec := range specs {
		parts := strings.SplitN(spec, ":", 3)
		if len(parts) < 2 {
			return &cliError{code: exitUsage, reason: "bad_node_spec", msg: "节点格式应为 title:type[:prompt]：" + spec}
		}
		node := map[string]any{"title": parts[0], "type": parts[1]}
		if len(parts) == 3 {
			node["prompt"] = parts[2]
		}
		nodes = append(nodes, node)
	}
	raw, err := c.callOp("canvas.nodes.create", *opID, mustJSON(map[string]any{
		"canvasId": *canvasID, "expectedRevision": *revision, "nodes": nodes}))
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runCanvasEdgeCreate(c *client, args []string) error {
	fs := flag.NewFlagSet("canvas edge create", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "画布 ID")
	from := fs.String("from", "", "起点节点 ID")
	to := fs.String("to", "", "终点节点 ID")
	revision := fs.Int64("expected-revision", 0, "读取画布时的 revision（必填）")
	opID := fs.String("op-id", "", "幂等键（必填）")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	if *canvasID == "" || *from == "" || *to == "" || *opID == "" || *revision <= 0 {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "--canvas/--from/--to/--op-id/--expected-revision 必填"}
	}
	raw, err := c.callOp("canvas.edge.create", *opID, mustJSON(map[string]any{
		"canvasId": *canvasID, "fromNodeId": *from, "toNodeId": *to, "expectedRevision": *revision}))
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runAsset(c *client, args []string) error {
	if len(args) == 0 {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "asset 需要 list|get"}
	}
	switch args[0] {
	case "list":
		fs := flag.NewFlagSet("asset list", flag.ContinueOnError)
		query := fs.String("query", "", "搜索关键字")
		kind := fs.String("kind", "", "素材类型")
		favorite := fs.Bool("favorite", false, "只列出收藏")
		recent := fs.Bool("recent", false, "只列出最近使用")
		project := fs.String("project", "", "项目来源")
		generated := fs.Bool("generated", false, "只列出生成历史")
		page := fs.Int("page", 1, "页码")
		pageSize := fs.Int("page-size", 40, "每页数量")
		jsonOut := fs.Bool("json", false, "输出 JSON")
		if err := fs.Parse(args[1:]); err != nil {
			return flagError(err)
		}
		raw, err := c.callOp("asset.list", "", mustJSON(map[string]any{
			"query": *query, "kind": *kind, "favorite": *favorite, "recent": *recent, "project": *project, "generated": *generated,
			"page": *page, "pageSize": *pageSize,
		}))
		if err != nil {
			return err
		}
		return printResult(raw, *jsonOut)
	case "get":
		fs := flag.NewFlagSet("asset get", flag.ContinueOnError)
		assetID := fs.String("asset", "", "素材 ID")
		jsonOut := fs.Bool("json", false, "输出 JSON")
		if err := fs.Parse(args[1:]); err != nil {
			return flagError(err)
		}
		if *assetID == "" {
			return &cliError{code: exitUsage, reason: "missing_flag", msg: "--asset 必填"}
		}
		raw, err := c.callOp("asset.get", "", mustJSON(map[string]any{"assetId": *assetID}))
		if err != nil {
			return err
		}
		return printResult(raw, *jsonOut)
	default:
		return &cliError{code: exitUsage, reason: "unknown_subcommand", msg: "未知 asset 子命令: " + args[0]}
	}
}

func runTask(c *client, args []string) error {
	if len(args) == 0 || args[0] != "get" {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "task 需要 get"}
	}
	fs := flag.NewFlagSet("task get", flag.ContinueOnError)
	taskID := fs.String("task", "", "任务 ID")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args[1:]); err != nil {
		return flagError(err)
	}
	if *taskID == "" {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "--task 必填"}
	}
	raw, err := c.callOp("task.get", "", mustJSON(map[string]any{"taskId": *taskID}))
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runClient(c *client, args []string) error {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		fmt.Fprintln(os.Stderr, "用法: beeftv client register --label <名称> [--kind codex|claude|antigravity|cursor|other] [--mode read-only|read-write] [--approval ask|caller|auto] [--json]")
		fmt.Fprintln(os.Stderr)
		fmt.Fprintln(os.Stderr, "前提条件：外部 Agent 不能自行注册。普通接入请直接打开 BeefTV 桌面端，在「设置 → 外部工具 (MCP)」一键接入。")
		fmt.Fprintln(os.Stderr, "自动化脚本在桌面端模式下需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN（仅独立服务模式可单独使用 BEEFTV_OWNER_TOKEN）。")
		return nil
	}
	if len(args) == 0 || args[0] != "register" {
		return &cliError{code: exitUsage, reason: "missing_subcommand", msg: "client 需要 register"}
	}
	fs := flag.NewFlagSet("client register", flag.ContinueOnError)
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "用法: beeftv client register --label <名称> [--kind codex|claude|antigravity|cursor|other] [--mode read-only|read-write] [--approval ask|caller|auto] [--json]\n\n")
		fmt.Fprintf(fs.Output(), "前提条件：外部 Agent 不能自行注册。\n")
		fmt.Fprintf(fs.Output(), "- 普通接入：请打开 BeefTV 桌面端，在「设置 → 外部工具 (MCP)」选择对应工具一键接入，无需复制或发送任何令牌。\n")
		fmt.Fprintf(fs.Output(), "- 自动化脚本：桌面端模式需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN；独立服务模式（BEEFTV_BASE_URL）仅需 BEEFTV_OWNER_TOKEN。\n\n")
		fmt.Fprintf(fs.Output(), "参数：\n")
		fmt.Fprintf(fs.Output(), "  --label string      客户端名称\n")
		fmt.Fprintf(fs.Output(), "  --kind string       codex、claude、antigravity、cursor 或 other（默认 other）\n")
		fmt.Fprintf(fs.Output(), "  --mode string       read-only 或 read-write（默认 read-write）\n")
		fmt.Fprintf(fs.Output(), "  --approval string   生成审批模式：ask（每次问我）、caller（调用方自己批）或 auto（自动）（默认 caller）\n")
		fmt.Fprintf(fs.Output(), "  --json              输出 JSON\n")
	}
	label := fs.String("label", "", "客户端名称")
	mode := fs.String("mode", "read-write", "read-only 或 read-write")
	approval := fs.String("approval", "caller", "生成审批模式：ask（每次问我）、caller（调用方自己批）或 auto（自动）")
	kind := fs.String("kind", "other", "codex、claude、antigravity、cursor 或 other")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args[1:]); err != nil {
		return flagError(err)
	}
	if !c.fixedBaseURL && c.ownerToken == "" && c.desktopToken == "" {
		return &cliError{
			code:   exitForbidden,
			reason: "client_register_requires_desktop_trust",
			msg:    "外部客户端不能自行注册连接。请打开 BeefTV 桌面端，进入「设置 → 外部工具 (MCP)」一键接入对应工具（如接入 Codex、Claude Code 或 Antigravity）；桌面端自动化脚本需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN（仅独立服务模式可单独使用 BEEFTV_OWNER_TOKEN）。",
		}
	}
	raw, err := c.do(context.Background(), http.MethodPost, "/ops/clients", map[string]any{
		"label":        *label,
		"mode":         *mode,
		"approvalMode": *approval,
		"kind":         *kind,
	})
	if err != nil {
		if isExternalAuthCLIError(err) {
			cliErr := err.(*cliError)
			if c.ownerToken == "" && c.desktopToken == "" {
				return &cliError{
					code:   exitForbidden,
					reason: "client_register_requires_desktop_trust",
					msg:    "外部客户端不能自行注册连接。请打开 BeefTV 桌面端，进入「设置 → 外部工具 (MCP)」一键接入对应工具（如接入 Codex、Claude Code 或 Antigravity）；桌面端自动化脚本需同时提供 BEEFTV_OWNER_TOKEN 与 BEEFTV_DESKTOP_TOKEN（仅独立服务模式可单独使用 BEEFTV_OWNER_TOKEN）。",
				}
			}
			if c.ownerToken != "" && c.desktopToken == "" && cliErr.reason == "desktop_token_required" {
				return &cliError{
					code:   exitForbidden,
					reason: "desktop_token_required",
					msg:    "桌面端模式下登记客户端除 BEEFTV_OWNER_TOKEN 外，还需同时提供 BEEFTV_DESKTOP_TOKEN（仅独立服务模式可单独使用 BEEFTV_OWNER_TOKEN）；普通接入请直接在桌面端「设置 → 外部工具 (MCP)」一键接入。",
				}
			}
		}
		return err
	}
	return printResult(raw, *jsonOut)
}

func (c *client) ensureLocalOwnerToken() {
	if c.clientID != "" || c.token != "" || c.ownerToken != "" {
		return
	}
	if strings.TrimSpace(os.Getenv("BEEFTV_AGENT_TOKEN")) != "" || strings.TrimSpace(os.Getenv("BEEFTV_AGENT_TURN")) != "" || strings.TrimSpace(os.Getenv("BEEFTV_AGENT_DESKTOP_TOKEN")) != "" {
		return
	}
	dataDir, err := runtimeinfo.DefaultDataDir()
	if err != nil || strings.TrimSpace(dataDir) == "" {
		return
	}
	if migrated, ok := runtimeinfo.ResolveMigratedDataDir(dataDir); ok {
		if raw, migErr := os.ReadFile(filepath.Join(migrated, "agent_owner_token")); migErr == nil {
			if token := strings.TrimSpace(string(raw)); token != "" {
				c.ownerToken = token
				return
			}
		}
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, "agent_owner_token"))
	if err != nil {
		return
	}
	if token := strings.TrimSpace(string(raw)); token != "" {
		c.ownerToken = token
	}
}

func runApprove(c *client, args []string) error {
	jsonOut := false
	proposalID := ""
	for i := 0; i < len(args); i++ {
		arg := strings.TrimSpace(args[i])
		switch {
		case arg == "--help" || arg == "-h":
			fmt.Fprintln(os.Stderr, "用法: beeftv approve <proposalId> [--json]")
			return nil
		case arg == "--json" || arg == "-json":
			jsonOut = true
		case arg == "--proposal" || arg == "-proposal":
			if i+1 >= len(args) {
				return &cliError{code: exitUsage, reason: "missing_flag", msg: "--proposal 需要参数"}
			}
			i++
			proposalID = strings.TrimSpace(args[i])
		case strings.HasPrefix(arg, "--proposal="):
			proposalID = strings.TrimSpace(strings.TrimPrefix(arg, "--proposal="))
		case strings.HasPrefix(arg, "-"):
			return &cliError{code: exitUsage, reason: "bad_flags", msg: "未知参数: " + arg}
		case proposalID == "":
			proposalID = arg
		default:
			return &cliError{code: exitUsage, reason: "bad_flags", msg: "多余的参数: " + arg}
		}
	}
	if proposalID == "" {
		return &cliError{code: exitUsage, reason: "missing_flag", msg: "请提供生成单编号：beeftv approve <proposalId>"}
	}
	c.ensureLocalOwnerToken()
	raw, err := c.do(context.Background(), http.MethodPost, "/ops/orders/"+url.PathEscape(proposalID)+"/approve", map[string]any{})
	if err != nil {
		return err
	}
	return printResult(raw, jsonOut)
}

func runOrders(c *client, args []string) error {
	fs := flag.NewFlagSet("orders", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "按画布 ID 过滤")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	c.ensureLocalOwnerToken()
	path := "/ops/orders"
	if trimmed := strings.TrimSpace(*canvasID); trimmed != "" {
		path += "?canvasId=" + url.QueryEscape(trimmed)
	}
	raw, err := c.do(context.Background(), http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runExternalWrites(c *client, args []string) error {
	fs := flag.NewFlagSet("writes", flag.ContinueOnError)
	canvasID := fs.String("canvas", "", "按画布 ID 过滤")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return flagError(err)
	}
	c.ensureLocalOwnerToken()
	path := "/ops/external-writes"
	if trimmed := strings.TrimSpace(*canvasID); trimmed != "" {
		path += "?canvasId=" + url.QueryEscape(trimmed)
	}
	raw, err := c.do(context.Background(), http.MethodGet, path, nil)
	if err != nil {
		return err
	}
	return printResult(raw, *jsonOut)
}

func runUndoExternalWrite(c *client, args []string) error {
	jsonOut := false
	opID := ""
	canvasID := ""
	for i := 0; i < len(args); i++ {
		arg := strings.TrimSpace(args[i])
		switch {
		case arg == "--help" || arg == "-h":
			fmt.Fprintln(os.Stderr, "用法: beeftv undo <opId|latest> [--canvas <id>] [--json]")
			return nil
		case arg == "--json" || arg == "-json":
			jsonOut = true
		case arg == "--canvas" || arg == "-canvas":
			if i+1 >= len(args) {
				return &cliError{code: exitUsage, reason: "missing_flag", msg: "--canvas 需要参数"}
			}
			i++
			canvasID = strings.TrimSpace(args[i])
		case strings.HasPrefix(arg, "--canvas="):
			canvasID = strings.TrimSpace(strings.TrimPrefix(arg, "--canvas="))
		case arg == "--op-id" || arg == "-op-id":
			if i+1 >= len(args) {
				return &cliError{code: exitUsage, reason: "missing_flag", msg: "--op-id 需要参数"}
			}
			i++
			opID = strings.TrimSpace(args[i])
		case strings.HasPrefix(arg, "--op-id="):
			opID = strings.TrimSpace(strings.TrimPrefix(arg, "--op-id="))
		case strings.HasPrefix(arg, "-"):
			return &cliError{code: exitUsage, reason: "bad_flags", msg: "未知参数: " + arg}
		case opID == "":
			opID = arg
		default:
			return &cliError{code: exitUsage, reason: "bad_flags", msg: "多余的参数: " + arg}
		}
	}
	if opID == "" {
		if canvasID != "" {
			opID = "latest"
		} else {
			return &cliError{code: exitUsage, reason: "missing_flag", msg: "请提供写入 opId 或 --canvas：beeftv undo <opId> [--canvas <id>]"}
		}
	}
	c.ensureLocalOwnerToken()
	raw, err := c.do(context.Background(), http.MethodPost, "/ops/external-writes/"+url.PathEscape(opID)+"/undo", map[string]any{"canvasId": canvasID})
	if err != nil {
		return err
	}
	return printResult(raw, jsonOut)
}

func printResult(raw json.RawMessage, jsonOut bool) error {
	if jsonOut {
		fmt.Println(string(raw))
		return nil
	}
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, raw, "", "  "); err != nil {
		fmt.Println(string(raw))
		return nil
	}
	fmt.Println(pretty.String())
	return nil
}

func mustJSON(value any) json.RawMessage {
	encoded, err := json.Marshal(value)
	if err != nil {
		return json.RawMessage("{}")
	}
	return encoded
}

type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }

func (s *stringList) Set(value string) error {
	*s = append(*s, value)
	return nil
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
