package cloudmedia

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/skills"
)

const (
	sandboxRunPath          = "/v1/beeftv/sandbox/skill-script/run"
	defaultSandboxHTTPGrace = 30 * time.Second
	maxSandboxRespBytes     = 16 << 20
	maxSandboxOutputBytes   = 10 << 20
)

// SandboxSpaceStore resolves caller credentials and registers COS output blobs.
type SandboxSpaceStore interface {
	ResolveMediaCredential(ctx context.Context, userID, teamID string) (beeftv.Credential, string, error)
	RegisterUploadedBlob(ctx context.Context, userID, teamID, shaHex, objectKey, mimeType string, sizeBytes, maxBytes int64, identity string) (*model.Resource, error)
}

// SandboxExecutor implements skills.RemoteScriptExecutor against the control-plane
// isolated sandbox endpoint so ProfileWeb never executes scripts on the web host.
type SandboxExecutor struct {
	space               SandboxSpaceStore
	httpClient          *http.Client
	allowUnsafeTestURLs bool
}

var _ skills.RemoteScriptExecutor = (*SandboxExecutor)(nil)

func NewSandboxExecutor(space SandboxSpaceStore, httpClient *http.Client, allowUnsafeTestURLs bool) *SandboxExecutor {
	if httpClient == nil {
		httpClient = outbound.OutboundHTTPClient(180 * time.Second)
		httpClient.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}
	return &SandboxExecutor{
		space:               space,
		httpClient:          httpClient,
		allowUnsafeTestURLs: allowUnsafeTestURLs,
	}
}

type sandboxFileDTO struct {
	Path          string `json:"path"`
	ContentBase64 string `json:"content_base64"`
}

type sandboxRunRequestDTO struct {
	TeamID       string           `json:"team_id,omitempty"`
	Interpreter  string           `json:"interpreter"`
	ScriptPath   string           `json:"script_path"`
	Files        []sandboxFileDTO `json:"files"`
	Args         []string         `json:"args,omitempty"`
	Stdin        string           `json:"stdin,omitempty"`
	TimeoutSec   int              `json:"timeout_sec,omitempty"`
	UseOutputDir bool             `json:"use_output_dir,omitempty"`
}

type sandboxRunResponseDTO struct {
	ExitCode        int    `json:"exit_code"`
	TimedOut        bool   `json:"timed_out"`
	DurationMs      int64  `json:"duration_ms"`
	Stdout          string `json:"stdout"`
	Stderr          string `json:"stderr"`
	StdoutTruncated bool   `json:"stdout_truncated,omitempty"`
	StderrTruncated bool   `json:"stderr_truncated,omitempty"`
	OutputFiles     []struct {
		Path      string `json:"path"`
		Size      int64  `json:"size"`
		SHA256    string `json:"sha256,omitempty"`
		ObjectKey string `json:"object_key,omitempty"`
		MimeType  string `json:"mime_type,omitempty"`
	} `json:"output_files,omitempty"`
}

func (e *SandboxExecutor) sandboxEndpoint(origin string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(origin), "/")
	if trimmed == "" {
		return "", cloudsync.ErrNotConnected()
	}
	if !e.allowUnsafeTestURLs {
		if _, err := outbound.ValidateOutboundURL(trimmed); err != nil {
			return "", kernel.BadAuthRequest("云端沙箱服务地址无效")
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", kernel.NewAppError(http.StatusBadRequest, "云端沙箱服务地址无效")
	}
	p := strings.TrimRight(u.Path, "/")
	if strings.HasSuffix(strings.ToLower(p), "/v1") {
		p = p[:len(p)-3]
	}
	u.Path = p + sandboxRunPath
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func (e *SandboxExecutor) ExecuteRemoteScript(ctx context.Context, req skills.RemoteScriptRequest) (*skills.ScriptRunResult, error) {
	if e == nil || e.space == nil {
		return nil, kernel.NewAppError(http.StatusServiceUnavailable, "云端技能沙箱未配置")
	}
	cred, _, err := e.space.ResolveMediaCredential(ctx, req.UserID, "")
	if err != nil {
		return nil, err
	}
	endpoint, err := e.sandboxEndpoint(cred.BaseURL)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(cred.APIKey) == "" {
		return nil, cloudsync.ErrNotConnected()
	}

	files := make([]sandboxFileDTO, 0, len(req.Files))
	for _, f := range req.Files {
		files = append(files, sandboxFileDTO{
			Path:          f.Path,
			ContentBase64: base64.StdEncoding.EncodeToString(f.Data),
		})
	}
	payload := sandboxRunRequestDTO{
		TeamID:       strings.TrimSpace(cred.ActiveTeamID),
		Interpreter:  req.Interpreter,
		ScriptPath:   req.ScriptPath,
		Files:        files,
		Args:         req.Args,
		Stdin:        req.Stdin,
		TimeoutSec:   req.TimeoutSec,
		UseOutputDir: req.UseOutputDir,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	timeoutSec := req.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 60
	}
	callCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec)*time.Second+defaultSandboxHTTPGrace)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(callCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	outbound.ApplyDefaultOutboundHeaders(httpReq)
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cred.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	if teamID := strings.TrimSpace(cred.ActiveTeamID); teamID != "" {
		httpReq.Header.Set(beeftv.TeamIDHeader, teamID)
	}

	resp, err := e.httpClient.Do(httpReq)
	if err != nil {
		return nil, &kernel.AppError{
			Status:  http.StatusBadGateway,
			Code:    http.StatusBadGateway,
			Reason:  "sandbox_network_error",
			Message: "无法连接云端隔离沙箱服务，请稍后重试",
			Cause:   err,
		}
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxSandboxRespBytes+1))
	if err != nil || len(raw) > maxSandboxRespBytes {
		return nil, kernel.NewAppError(http.StatusBadGateway, "读取云端沙箱响应失败")
	}
	var env apiEnvelope
	parseErr := json.Unmarshal(raw, &env)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || (parseErr == nil && !env.Success) {
		return nil, mapMediaAPIError(resp.StatusCode, env, parseErr)
	}
	if parseErr != nil {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端沙箱返回了无效响应")
	}
	var dto sandboxRunResponseDTO
	if err := json.Unmarshal(env.Data, &dto); err != nil {
		return nil, kernel.NewAppError(http.StatusBadGateway, "解析云端沙箱结果失败")
	}
	stdout := dto.Stdout
	stdoutTrunc := dto.StdoutTruncated
	if len(stdout) > skills.MaxScriptOutputBytes {
		stdout = strings.ToValidUTF8(stdout[:skills.MaxScriptOutputBytes], "") + skills.ScriptOutputTruncNotice
		stdoutTrunc = true
	}
	stderr := dto.Stderr
	stderrTrunc := dto.StderrTruncated
	if len(stderr) > skills.MaxScriptOutputBytes {
		stderr = strings.ToValidUTF8(stderr[:skills.MaxScriptOutputBytes], "") + skills.ScriptOutputTruncNotice
		stderrTrunc = true
	}

	outFiles := make([]skills.ScriptOutputFile, 0, len(dto.OutputFiles))
	propID := strings.TrimSpace(req.ProposalID)
	teamID := strings.TrimSpace(cred.ActiveTeamID)
	for i, f := range dto.OutputFiles {
		cleanPath := strings.TrimSpace(f.Path)
		if cleanPath == "" || strings.HasPrefix(cleanPath, "/") || strings.Contains(cleanPath, "\\") {
			continue
		}
		normPath := path.Clean(cleanPath)
		if normPath == "." || normPath == ".." || strings.HasPrefix(normPath, "../") || strings.Contains(normPath, "/../") {
			continue
		}
		item := skills.ScriptOutputFile{
			Path:     normPath,
			Size:     f.Size,
			MimeType: f.MimeType,
		}
		if f.SHA256 != "" && f.ObjectKey != "" && f.Size > 0 {
			identity := ""
			if propID != "" {
				identity = fmt.Sprintf("script-output:%s:%d:%s", propID, i, normPath)
			}
			res, regErr := e.space.RegisterUploadedBlob(ctx, req.UserID, teamID, f.SHA256, f.ObjectKey, f.MimeType, f.Size, maxSandboxOutputBytes, identity)
			if regErr != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				log.Printf("sandbox_output_register_failed user=%s path=%s err=%v", req.UserID, normPath, regErr)
			} else if res != nil {
				item.ResourceID = res.ID
				item.MimeType = res.MimeType
			}
		}
		outFiles = append(outFiles, item)
	}
	return &skills.ScriptRunResult{
		ExitCode:        dto.ExitCode,
		TimedOut:        dto.TimedOut,
		DurationMs:      dto.DurationMs,
		Stdout:          stdout,
		Stderr:          stderr,
		StdoutTruncated: stdoutTrunc,
		StderrTruncated: stderrTrunc,
		OutputFiles:     outFiles,
	}, nil
}
