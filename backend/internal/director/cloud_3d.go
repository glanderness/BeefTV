package director

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"infinite-canvas/backend/internal/outbound"
)

const (
	Cloud3DFlashModel  = "hy-3d-3.6-flash"
	Cloud3DFullModel   = "hy-3d-3.6"
	Cloud3DSeed3DModel = "doubao-seed3d-3.0"

	cloud3DPollInterval = 2 * time.Second
	cloud3DMaxWait      = 6 * time.Minute
	cloud3DMaxInputImg  = 10 << 20
	cloud3DMaxGLBBytes  = 96 << 20
	cloud3DMaxPrevBytes = 16 << 20
)

type GenerateCloud3DPropRequest struct {
	UserID            string `json:"-"`
	IdempotencyKey    string `json:"-"`
	Model             string `json:"model,omitempty"`
	Prompt            string `json:"prompt,omitempty"`
	ImageResourceID   string `json:"imageResourceId,omitempty"`
	ImageURL          string `json:"imageUrl,omitempty"`
	EnablePBR         *bool  `json:"enablePbr,omitempty"`
	FaceCount         int    `json:"faceCount,omitempty"`
	GenerateType      string `json:"generateType,omitempty"`
	GeometryQuality   string `json:"geometryQuality,omitempty"`
	TextureResolution string `json:"textureResolution,omitempty"`
	PropName          string `json:"propName,omitempty"`
}

type GenerateCloud3DPropResult struct {
	ResourceID        string  `json:"resourceId"`
	StorageKey        string  `json:"storageKey"`
	URL               string  `json:"url"`
	PreviewResourceID string  `json:"previewResourceId,omitempty"`
	PreviewURL        string  `json:"previewUrl,omitempty"`
	Model             string  `json:"model"`
	TaskID            string  `json:"taskId"`
	CreditsConsumed   int     `json:"creditsConsumed,omitempty"`
	GeometryTokens    int     `json:"geometryTokens,omitempty"`
	TextureTokens     int     `json:"textureTokens,omitempty"`
	TotalTokens       int     `json:"totalTokens,omitempty"`
	CostCNY           float64 `json:"costCny,omitempty"`
}

func NormalizeCloud3DModel(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return Cloud3DFlashModel, nil
	}
	switch trimmed {
	case Cloud3DFlashModel, Cloud3DFullModel, Cloud3DSeed3DModel:
		return trimmed, nil
	default:
		return "", fmt.Errorf("不支持的云端 3D 道具模型 %q（仅支持 %s、%s 或 %s）", raw, Cloud3DFlashModel, Cloud3DFullModel, Cloud3DSeed3DModel)
	}
}

func (r *Reconstructor) resolveCloud3DV1Base(ctx context.Context) (v1Base string, apiKey string, isLocalOverride bool, err error) {
	if localOverride := strings.TrimSpace(os.Getenv("BEEFTV_LOCAL_CLOUD3D_URL")); localOverride != "" {
		base := strings.TrimRight(localOverride, "/")
		if strings.HasSuffix(base, "/v1") {
			return base, "", true, nil
		}
		return base + "/v1", "", true, nil
	}
	if !r.hasManagedCredential(ctx) {
		return "", "", false, errors.New("尚未连接 BeefTV 官方云端算力，无法调用混元 3D 道具生成（请先登录 BeefTV 账号）")
	}
	baseURL, key, credErr := r.managedCredential(ctx)
	if credErr != nil || strings.TrimSpace(baseURL) == "" || strings.TrimSpace(key) == "" {
		return "", "", false, errors.New("获取 BeefTV 云端凭据失败，请重新登录后重试")
	}
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/v1") {
		return base, key, false, nil
	}
	return base + "/v1", key, false, nil
}

// GenerateCloud3DProp calls /v1/3d/tasks on BeefTV Cloud (Hunyuan 3D 3.6 / 3.6 Flash),
// polls until completion, persists the GLB asset and optional preview image in ResourceStore,
// and returns the saved resource references + billing receipt.
func (r *Reconstructor) GenerateCloud3DProp(ctx context.Context, req GenerateCloud3DPropRequest) (GenerateCloud3DPropResult, error) {
	if r == nil || r.Resources == nil {
		return GenerateCloud3DPropResult{}, errors.New("片场 3D 道具服务未初始化资源存储")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	modelName, err := NormalizeCloud3DModel(req.Model)
	if err != nil {
		return GenerateCloud3DPropResult{}, err
	}
	prompt := strings.TrimSpace(req.Prompt)
	imageDataURI, err := r.resolveCloud3DImageInput(req)
	if err != nil {
		return GenerateCloud3DPropResult{}, err
	}
	if modelName == Cloud3DSeed3DModel {
		if imageDataURI == "" {
			return GenerateCloud3DPropResult{}, errors.New("豆包 Seed3D 3.0 仅支持参考图生 3D，请选择画布图片节点，或改用混元 3D 3.6 使用文字描述")
		}
	} else if prompt == "" && imageDataURI == "" {
		return GenerateCloud3DPropResult{}, errors.New("请提供 3D 道具文字描述（prompt）或参考图（imageResourceId / imageUrl）")
	}

	v1Base, apiKey, allowLocalOverride, err := r.resolveCloud3DV1Base(ctx)
	if err != nil {
		return GenerateCloud3DPropResult{}, err
	}

	payload := map[string]any{
		"model": modelName,
	}
	if modelName == Cloud3DSeed3DModel {
		payload["image_url"] = imageDataURI
		payload["file_format"] = "glb"
		gq := strings.ToLower(strings.TrimSpace(req.GeometryQuality))
		if gq == "" {
			gq = "low"
		}
		switch gq {
		case "low", "medium", "high", "xhigh", "ultra":
		default:
			return GenerateCloud3DPropResult{}, fmt.Errorf("豆包 Seed3D 3.0 几何精度仅支持 low / medium / high / xhigh / ultra（当前：%q）", req.GeometryQuality)
		}
		payload["geometry_quality"] = gq
		tr := strings.ToLower(strings.TrimSpace(req.TextureResolution))
		if tr != "" && tr != "4k" && tr != "8k" {
			return GenerateCloud3DPropResult{}, fmt.Errorf("豆包 Seed3D 3.0 贴图分辨率仅支持 4k 或 8k（当前：%q）", req.TextureResolution)
		}
		if req.EnablePBR != nil {
			payload["enable_pbr"] = *req.EnablePBR
			if *req.EnablePBR && tr != "" {
				payload["texture_resolution"] = tr
			}
		} else if strings.EqualFold(strings.TrimSpace(req.GenerateType), "Geometry") {
			payload["generate_type"] = "Geometry"
		} else if tr != "" {
			payload["texture_resolution"] = tr
		}
	} else {
		if prompt != "" {
			payload["prompt"] = prompt
		}
		if imageDataURI != "" {
			payload["image_url"] = imageDataURI
		}
		if req.EnablePBR != nil {
			payload["enable_pbr"] = *req.EnablePBR
		}
		if req.FaceCount > 0 {
			payload["face_count"] = req.FaceCount
		}
		if gt := strings.TrimSpace(req.GenerateType); gt != "" {
			payload["generate_type"] = gt
		}
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return GenerateCloud3DPropResult{}, err
	}
	createReq, err := http.NewRequestWithContext(ctx, http.MethodPost, v1Base+"/3d/tasks", bytes.NewReader(bodyBytes))
	if err != nil {
		return GenerateCloud3DPropResult{}, err
	}
	createReq.Header.Set("Content-Type", "application/json")
	idemKey := strings.TrimSpace(req.IdempotencyKey)
	if idemKey == "" {
		idemKey = newCloud3DIdempotencyKey()
	}
	createReq.Header.Set("Idempotency-Key", idemKey)
	if apiKey != "" {
		createReq.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := r.cloudHTTPClient(allowLocalOverride).Do(createReq)
	if err != nil {
		return GenerateCloud3DPropResult{}, fmt.Errorf("连接云端混元 3D 服务失败：%w", err)
	}
	defer resp.Body.Close()
	createRaw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return GenerateCloud3DPropResult{}, fmt.Errorf("读取云端 3D 任务创建响应失败：%w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return GenerateCloud3DPropResult{}, fmt.Errorf("云端 3D 生成请求被拒绝 (%d)：%s", resp.StatusCode, truncateCloud3DMsg(createRaw))
	}

	var created struct {
		TaskID string `json:"task_id"`
		ID     string `json:"id"`
	}
	if err := json.Unmarshal(createRaw, &created); err != nil {
		return GenerateCloud3DPropResult{}, errors.New("云端 3D 任务创建响应格式无效")
	}
	taskID := strings.TrimSpace(created.TaskID)
	if taskID == "" {
		taskID = strings.TrimSpace(created.ID)
	}
	if taskID == "" {
		return GenerateCloud3DPropResult{}, errors.New("云端 3D 任务缺少 task_id")
	}

	pollInterval := cloud3DPollInterval
	if os.Getenv("BEEFTV_CLOUD3D_FAST_POLL") == "1" {
		pollInterval = 10 * time.Millisecond
	}
	pollCtx, cancel := context.WithTimeout(ctx, cloud3DMaxWait)
	defer cancel()

	var creditsConsumed int
	var geometryTokens int
	var textureTokens int
	var totalTokens int
	var costCNY float64
	var hasPreview bool
	pollEndpoint := v1Base + "/3d/tasks/" + url.PathEscape(taskID)
	for {
		status, err := r.queryCloud3DTask(pollCtx, pollEndpoint, apiKey, allowLocalOverride)
		if err != nil {
			return GenerateCloud3DPropResult{}, err
		}
		switch strings.ToLower(strings.TrimSpace(status.Status)) {
		case "completed", "succeeded":
			creditsConsumed = status.CreditsConsumed
			geometryTokens = status.GeometryTokens
			textureTokens = status.TextureTokens
			totalTokens = status.TotalTokens
			costCNY = status.CostCNY
			hasPreview = strings.TrimSpace(status.PreviewURL) != ""
			goto ready
		case "failed", "error", "cancelled", "canceled":
			msg := strings.TrimSpace(status.Error.Message)
			if msg == "" {
				msg = "云端 3D 生成失败"
			}
			return GenerateCloud3DPropResult{}, errors.New(msg)
		}
		select {
		case <-pollCtx.Done():
			return GenerateCloud3DPropResult{}, errors.New("云端 3D 生成等待超时（超过 6 分钟），可在片场稍后重试")
		case <-time.After(pollInterval):
		}
	}

ready:
	glbURL := v1Base + "/3d/tasks/" + url.PathEscape(taskID) + "/content?format=glb"
	glbBytes, err := r.downloadCloud3DBytes(ctx, glbURL, apiKey, cloud3DMaxGLBBytes, allowLocalOverride)
	if err != nil {
		return GenerateCloud3DPropResult{}, fmt.Errorf("下载云端 3D GLB 模型失败：%w", err)
	}
	if looksLikeHTMLOrJSONError(glbBytes) {
		return GenerateCloud3DPropResult{}, fmt.Errorf("云端返回的不是有效 GLB 资产：%s", truncateCloud3DMsg(glbBytes))
	}
	glbName := buildCloud3DFilename(req.PropName, taskID, ".glb")
	glbRes, err := r.Resources.UploadLocalFile(
		req.UserID,
		glbName,
		int64(len(glbBytes)),
		"file",
		0,
		0,
		0,
		bytes.NewReader(glbBytes),
	)
	if err != nil {
		return GenerateCloud3DPropResult{}, fmt.Errorf("保存 3D GLB 模型失败：%w", err)
	}

	result := GenerateCloud3DPropResult{
		ResourceID:      glbRes.ID,
		StorageKey:      "resource:" + glbRes.ID,
		URL:             "/api/resources/" + glbRes.ID + "/file",
		Model:           modelName,
		TaskID:          taskID,
		CreditsConsumed: creditsConsumed,
		GeometryTokens:  geometryTokens,
		TextureTokens:   textureTokens,
		TotalTokens:     totalTokens,
		CostCNY:         costCNY,
	}

	if hasPreview {
		prevURL := v1Base + "/3d/tasks/" + url.PathEscape(taskID) + "/content?format=preview"
		if prevBytes, dlErr := r.downloadCloud3DBytes(ctx, prevURL, apiKey, cloud3DMaxPrevBytes, allowLocalOverride); dlErr == nil && len(prevBytes) > 0 {
			if cfg, _, cfgErr := image.DecodeConfig(bytes.NewReader(prevBytes)); cfgErr == nil && cfg.Width > 0 && cfg.Height > 0 {
				if prevRes, upErr := r.Resources.UploadLocalFile(
					req.UserID,
					buildCloud3DFilename(req.PropName, taskID, "-preview.png"),
					int64(len(prevBytes)),
					"image",
					cfg.Width,
					cfg.Height,
					0,
					bytes.NewReader(prevBytes),
				); upErr == nil && prevRes != nil {
					result.PreviewResourceID = prevRes.ID
					result.PreviewURL = "/api/resources/" + prevRes.ID + "/file"
				}
			}
		}
	}
	return result, nil
}

type cloud3DPollStatus struct {
	Status          string  `json:"status"`
	PreviewURL      string  `json:"preview_url"`
	CreditsConsumed int     `json:"credits_consumed"`
	GeometryTokens  int     `json:"geometry_tokens"`
	TextureTokens   int     `json:"texture_tokens"`
	TotalTokens     int     `json:"total_tokens"`
	CostCNY         float64 `json:"cost_cny"`
	Error           struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (r *Reconstructor) queryCloud3DTask(ctx context.Context, endpoint, apiKey string, allowLocalOverride bool) (cloud3DPollStatus, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return cloud3DPollStatus{}, err
	}
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := r.cloudHTTPClient(allowLocalOverride).Do(req)
	if err != nil {
		return cloud3DPollStatus{}, fmt.Errorf("查询云端 3D 生成进度失败：%w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return cloud3DPollStatus{}, fmt.Errorf("读取云端 3D 进度响应失败：%w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return cloud3DPollStatus{}, fmt.Errorf("查询云端 3D 进度失败 (%d)：%s", resp.StatusCode, truncateCloud3DMsg(raw))
	}
	var status cloud3DPollStatus
	if err := json.Unmarshal(raw, &status); err != nil {
		return cloud3DPollStatus{}, errors.New("云端 3D 进度响应格式无效")
	}
	return status, nil
}

func (r *Reconstructor) downloadCloud3DBytes(ctx context.Context, endpoint, apiKey string, maxBytes int64, allowLocalOverride bool) ([]byte, error) {
	reqCtx := ctx
	if !allowLocalOverride {
		reqCtx = outbound.WithPublicHTTPS(ctx)
	}
	initialParsed, err := url.Parse(endpoint)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	baseClient := r.cloudHTTPClient(allowLocalOverride)
	dlClient := *baseClient
	dlClient.Timeout = 180 * time.Second
	dlClient.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("下载云端 3D 资产重定向次数过多")
		}
		if !allowLocalOverride {
			if _, err := outbound.ValidatePublicHTTPSURLContext(next.Context(), next.URL.String()); err != nil {
				return err
			}
		}
		if !strings.EqualFold(next.URL.Host, initialParsed.Host) || next.URL.Scheme != initialParsed.Scheme {
			next.Header.Del("Authorization")
		}
		return nil
	}
	resp, err := dlClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, truncateCloud3DMsg(body))
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("下载文件超出上限 (%d MB)", maxBytes>>20)
	}
	if len(raw) == 0 {
		return nil, errors.New("下载内容为空")
	}
	return raw, nil
}

func (r *Reconstructor) resolveCloud3DImageInput(req GenerateCloud3DPropRequest) (string, error) {
	resID := strings.TrimSpace(req.ImageResourceID)
	rawURL := strings.TrimSpace(req.ImageURL)
	if resID == "" {
		resID = resourceIDFromPath(rawURL)
	}
	if resID != "" {
		res, rc, err := r.Resources.Open(req.UserID, resID)
		if err != nil {
			return "", fmt.Errorf("无法读取道具参考图片 %s：%w", resID, err)
		}
		defer rc.Close()
		data, err := io.ReadAll(io.LimitReader(rc, cloud3DMaxInputImg+1))
		if err != nil || len(data) == 0 {
			return "", errors.New("读取道具参考图片失败")
		}
		if len(data) > cloud3DMaxInputImg {
			return "", errors.New("道具参考图片超过 10MB 上限")
		}
		mimeType := "image/png"
		if res != nil && strings.HasPrefix(strings.ToLower(strings.TrimSpace(res.MimeType)), "image/") {
			mimeType = strings.TrimSpace(strings.Split(res.MimeType, ";")[0])
		} else {
			detected := http.DetectContentType(data)
			if strings.HasPrefix(detected, "image/") {
				mimeType = detected
			}
		}
		return "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data), nil
	}
	if rawURL == "" {
		return "", nil
	}
	if strings.HasPrefix(rawURL, "data:image/") {
		return rawURL, nil
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", errors.New("imageUrl 必须是本地画布资源（imageResourceId）或安全的 HTTPS 图片链接")
	}
	return rawURL, nil
}

func looksLikeHTMLOrJSONError(raw []byte) bool {
	trimmed := strings.TrimSpace(string(raw[:min(len(raw), 128)]))
	lower := strings.ToLower(trimmed)
	return strings.HasPrefix(lower, "<!doctype") || strings.HasPrefix(lower, "<html") || strings.HasPrefix(trimmed, "{")
}

func buildCloud3DFilename(propName, taskID, suffix string) string {
	cleaned := strings.TrimSpace(propName)
	var b strings.Builder
	for _, r := range cleaned {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else if b.Len() > 0 && b.String()[b.Len()-1] != '-' {
			b.WriteByte('-')
		}
		if b.Len() >= 28 {
			break
		}
	}
	stem := strings.Trim(b.String(), "-")
	if stem == "" {
		stem = "director-prop"
	}
	shortID := strings.TrimSpace(taskID)
	if len(shortID) > 12 {
		shortID = shortID[:12]
	}
	if shortID != "" {
		stem += "-" + shortID
	}
	return stem + suffix
}

func truncateCloud3DMsg(raw []byte) string {
	s := strings.TrimSpace(string(raw))
	if len(s) > 220 {
		return s[:220]
	}
	return s
}

func newCloud3DIdempotencyKey() string {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("director-3d-%d", time.Now().UnixNano())
	}
	return "director-3d-" + hex.EncodeToString(raw[:])
}
