package director

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/depthcapture"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
)

const CloudScene3DModel = "scene-3d-beeftv"

type ResourceStore interface {
	Open(userID, resourceID string) (*model.Resource, io.ReadCloser, error)
	UploadLocalFile(userID string, fileName string, size int64, kind string, width int, height int, durationMs int64, file io.ReadSeeker, uploadIdentity ...string) (*model.Resource, error)
}

type CloudCredentialProvider interface {
	HasManagedCredential() bool
	ManagedSearchCredential() (baseURL string, apiKey string, err error)
}

type LocalDepthProvider interface {
	CaptureImageDepth(ctx context.Context, imagePath, outPath string) (depthcapture.ImageDepthResult, error)
}

type ReconstructRequest struct {
	UserID          string
	Mode            string // "cloud" (default) or "local"
	ImageResourceID string
	ImagePath       string
	ImageURL        string
}

type ReconstructResult struct {
	Mode            string  `json:"mode"`
	StageKind       string  `json:"stageKind"`
	DepthResourceID string  `json:"depthMapResourceId"`
	DepthStorageKey string  `json:"depthMapStorageKey"`
	DepthURL        string  `json:"depthMapUrl"`
	DepthEncoding   string  `json:"depthEncoding"`
	MinDepthM       float64 `json:"minDepthM,omitempty"`
	MaxDepthM       float64 `json:"maxDepthM,omitempty"`
	FOVDeg          float64 `json:"fovDeg,omitempty"`
	Width           int     `json:"width"`
	Height          int     `json:"height"`
	EngineLabel     string  `json:"engineLabel"`
}

type Reconstructor struct {
	Resources   ResourceStore
	Credentials CloudCredentialProvider
	LocalDepth  LocalDepthProvider
	HTTPClient  *http.Client
	LocalURLFn  func() string
}

func (r *Reconstructor) Reconstruct(ctx context.Context, req ReconstructRequest) (ReconstructResult, error) {
	if r == nil || r.Resources == nil {
		return ReconstructResult{}, errors.New("片场重建服务未初始化资源存储")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = ReconstructCloud
	}
	if mode != ReconstructCloud && mode != ReconstructLocal {
		return ReconstructResult{}, fmt.Errorf("不支持的重建模式：%s（仅支持 cloud 或 local）", mode)
	}

	rawImg, filename, err := r.loadSourceImageBytes(req)
	if err != nil {
		return ReconstructResult{}, err
	}

	switch mode {
	case ReconstructLocal:
		return r.reconstructLocal(ctx, req.UserID, rawImg, filename)
	default:
		return r.reconstructCloud(ctx, req.UserID, rawImg, filename)
	}
}

func (r *Reconstructor) loadSourceImageBytes(req ReconstructRequest) ([]byte, string, error) {
	resID := strings.TrimSpace(req.ImageResourceID)
	if resID == "" {
		resID = resourceIDFromPath(req.ImageURL)
	}
	if resID != "" {
		res, rc, err := r.Resources.Open(req.UserID, resID)
		if err != nil {
			return nil, "", fmt.Errorf("无法读取参考图片资源 %s: %w", resID, err)
		}
		defer rc.Close()
		data, err := io.ReadAll(io.LimitReader(rc, 32<<20))
		if err != nil || len(data) == 0 {
			return nil, "", fmt.Errorf("读取参考图片内容失败")
		}
		name := "scene.png"
		if res != nil {
			switch strings.ToLower(strings.TrimSpace(res.MimeType)) {
			case "image/jpeg", "image/jpg":
				name = "scene.jpg"
			case "image/webp":
				name = "scene.webp"
			}
		}
		return data, name, nil
	}
	if p := strings.TrimSpace(req.ImagePath); p != "" {
		data, err := os.ReadFile(p)
		if err != nil || len(data) == 0 {
			return nil, "", fmt.Errorf("无法读取本地图片：%w", err)
		}
		return data, filepath.Base(p), nil
	}
	return nil, "", errors.New("请先绑定或选择一张场景参考图（imageResourceId）再重建 3D 片场")
}

func resourceIDFromPath(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if !strings.HasPrefix(trimmed, "/api/resources/") {
		return ""
	}
	rest := strings.TrimPrefix(trimmed, "/api/resources/")
	parts := strings.Split(rest, "/")
	if len(parts) > 0 && parts[0] != "" {
		return parts[0]
	}
	return ""
}

func (r *Reconstructor) hasManagedCredential(ctx context.Context) bool {
	if r == nil || r.Credentials == nil {
		return false
	}
	if ctxAware, ok := r.Credentials.(interface {
		HasManagedCredentialContext(context.Context) bool
	}); ok {
		return ctxAware.HasManagedCredentialContext(ctx)
	}
	return r.Credentials.HasManagedCredential()
}

func (r *Reconstructor) managedCredential(ctx context.Context) (string, string, error) {
	if r == nil || r.Credentials == nil {
		return "", "", errors.New("not configured")
	}
	if ctxAware, ok := r.Credentials.(interface {
		ManagedSearchCredentialContext(context.Context) (string, string, error)
	}); ok {
		return ctxAware.ManagedSearchCredentialContext(ctx)
	}
	return r.Credentials.ManagedSearchCredential()
}

func (r *Reconstructor) localFallbackHint() string {
	if r != nil && r.LocalDepth != nil {
		return "，或在顶部切换为「本地免费深度」"
	}
	return ""
}

func (r *Reconstructor) resolveCloudEndpoint(ctx context.Context) (endpoint string, apiKey string, isLocalOverride bool, err error) {
	localOverride := ""
	if r.LocalURLFn != nil {
		localOverride = strings.TrimSpace(r.LocalURLFn())
	} else {
		localOverride = strings.TrimSpace(os.Getenv("BEEFTV_LOCAL_SCENE3D_URL"))
	}
	if localOverride != "" {
		base := strings.TrimRight(localOverride, "/")
		if strings.HasSuffix(base, "/v1/images/edits") {
			return base, "", true, nil
		}
		if strings.HasSuffix(base, "/v1") {
			return base + "/images/edits", "", true, nil
		}
		return base + "/v1/images/edits", "", true, nil
	}
	if !r.hasManagedCredential(ctx) {
		return "", "", false, fmt.Errorf("尚未连接 BeefTV 官方云端算力，无法调用云端 3D 重建（请先登录 BeefTV 账号%s）", r.localFallbackHint())
	}
	baseURL, key, credErr := r.managedCredential(ctx)
	if credErr != nil || strings.TrimSpace(baseURL) == "" || strings.TrimSpace(key) == "" {
		return "", "", false, fmt.Errorf("获取 BeefTV 云端凭据失败，请重新登录%s", r.localFallbackHint())
	}
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if strings.HasSuffix(base, "/v1") {
		return base + "/images/edits", key, false, nil
	}
	return base + "/v1/images/edits", key, false, nil
}

func (r *Reconstructor) httpClient() *http.Client {
	if r.HTTPClient != nil {
		return r.HTTPClient
	}
	return outbound.OutboundHTTPClient(60 * time.Second)
}

func (r *Reconstructor) cloudHTTPClient(allowLocalOverride bool) *http.Client {
	if r.HTTPClient != nil {
		return r.HTTPClient
	}
	if allowLocalOverride {
		return &http.Client{Timeout: 60 * time.Second}
	}
	return outbound.OutboundHTTPClient(60 * time.Second)
}

func (r *Reconstructor) reconstructCloud(ctx context.Context, userID string, rawImg []byte, filename string) (ReconstructResult, error) {
	endpoint, apiKey, allowLocalDownload, err := r.resolveCloudEndpoint(ctx)
	if err != nil {
		return ReconstructResult{}, err
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("model", CloudScene3DModel); err != nil {
		return ReconstructResult{}, err
	}
	part, err := writer.CreateFormFile("image", filename)
	if err != nil {
		return ReconstructResult{}, err
	}
	if _, err := part.Write(rawImg); err != nil {
		return ReconstructResult{}, err
	}
	if err := writer.Close(); err != nil {
		return ReconstructResult{}, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return ReconstructResult{}, err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}

	resp, err := r.cloudHTTPClient(allowLocalDownload).Do(req)
	if err != nil {
		return ReconstructResult{}, fmt.Errorf("云端 3D 重建连接失败，请检查网络%s：%w", r.localFallbackHint(), err)
	}
	defer resp.Body.Close()

	respBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if readErr != nil {
		return ReconstructResult{}, fmt.Errorf("读取云端 3D 重建响应失败：%w", readErr)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(respBytes))
		if len(msg) > 220 {
			msg = msg[:220]
		}
		return ReconstructResult{}, fmt.Errorf("云端 3D 重建返回错误 (%d)%s：%s", resp.StatusCode, r.localFallbackHint(), msg)
	}

	var parsed struct {
		Data []struct {
			B64JSON string `json:"b64_json"`
			URL     string `json:"url"`
		} `json:"data"`
		Scene3D struct {
			Encoding  string  `json:"encoding"`
			DepthMinM float64 `json:"depth_min_m"`
			DepthMaxM float64 `json:"depth_max_m"`
			FovYDeg   float64 `json:"fov_y_deg"`
			Width     int     `json:"width"`
			Height    int     `json:"height"`
		} `json:"scene_3d"`
	}
	if err := json.Unmarshal(respBytes, &parsed); err != nil || len(parsed.Data) == 0 {
		return ReconstructResult{}, errors.New("云端 3D 重建返回格式无效")
	}

	var pngBytes []byte
	item := parsed.Data[0]
	switch {
	case strings.TrimSpace(item.B64JSON) != "":
		pngBytes, err = base64.StdEncoding.DecodeString(strings.TrimSpace(item.B64JSON))
		if err != nil {
			return ReconstructResult{}, fmt.Errorf("解码云端深度图失败：%w", err)
		}
	case strings.TrimSpace(item.URL) != "":
		rawURL := strings.TrimSpace(item.URL)
		if err := validateCloudDepthURLContext(ctx, rawURL, allowLocalDownload); err != nil {
			return ReconstructResult{}, err
		}
		dlCtx := ctx
		if !allowLocalDownload {
			dlCtx = outbound.WithPublicHTTPS(ctx)
		}
		dlReq, err := http.NewRequestWithContext(dlCtx, http.MethodGet, rawURL, nil)
		if err != nil {
			return ReconstructResult{}, err
		}
		baseClient := r.cloudHTTPClient(allowLocalDownload)
		dlClient := *baseClient
		dlClient.CheckRedirect = func(next *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("下载云端深度图重定向次数过多")
			}
			if err := validateCloudDepthURLContext(next.Context(), next.URL.String(), allowLocalDownload); err != nil {
				return err
			}
			next.Header.Del("Authorization")
			return nil
		}
		dlResp, err := dlClient.Do(dlReq)
		if err != nil {
			return ReconstructResult{}, fmt.Errorf("下载云端深度图失败：%w", err)
		}
		defer dlResp.Body.Close()
		if dlResp.StatusCode < 200 || dlResp.StatusCode >= 300 {
			return ReconstructResult{}, fmt.Errorf("下载云端深度图失败 (%d)", dlResp.StatusCode)
		}
		pngBytes, err = io.ReadAll(io.LimitReader(dlResp.Body, 32<<20))
		if err != nil {
			return ReconstructResult{}, err
		}
	default:
		return ReconstructResult{}, errors.New("云端 3D 重建响应缺少深度图像数据")
	}

	w, h, cfgErr := pngDimensions(pngBytes)
	if cfgErr != nil {
		return ReconstructResult{}, cfgErr
	}
	if parsed.Scene3D.Width > 0 {
		w = parsed.Scene3D.Width
	}
	if parsed.Scene3D.Height > 0 {
		h = parsed.Scene3D.Height
	}
	minDepth := parsed.Scene3D.DepthMinM
	if minDepth <= 0 {
		minDepth = DefaultMinDepthM
	}
	maxDepth := parsed.Scene3D.DepthMaxM
	if maxDepth <= minDepth {
		maxDepth = DefaultMaxDepthM
	}
	fovY := parsed.Scene3D.FovYDeg
	if fovY <= 10 || fovY >= 140 {
		fovY = DefaultFOVDeg
	}
	enc := strings.TrimSpace(parsed.Scene3D.Encoding)
	if enc == "" {
		enc = DepthEncodingDA3Metric16
	}

	resource, err := r.Resources.UploadLocalFile(
		userID,
		"director-stage-metric-depth.png",
		int64(len(pngBytes)),
		"image",
		w,
		h,
		0,
		bytes.NewReader(pngBytes),
	)
	if err != nil {
		return ReconstructResult{}, fmt.Errorf("保存云端 3D 重建深度图失败：%w", err)
	}
	return ReconstructResult{
		Mode:            ReconstructCloud,
		StageKind:       StageKindMetric3D,
		DepthResourceID: resource.ID,
		DepthStorageKey: "resource:" + resource.ID,
		DepthURL:        "/api/resources/" + resource.ID + "/file",
		DepthEncoding:   enc,
		MinDepthM:       minDepth,
		MaxDepthM:       maxDepth,
		FOVDeg:          fovY,
		Width:           w,
		Height:          h,
		EngineLabel:     "BeefTV 云端 3D 重建",
	}, nil
}

func (r *Reconstructor) reconstructLocal(ctx context.Context, userID string, rawImg []byte, filename string) (ReconstructResult, error) {
	if r.LocalDepth == nil {
		return ReconstructResult{}, errors.New("本机尚未挂载免费本地深度组件")
	}
	tmpDir, err := os.MkdirTemp("", "beeftv-director-depth-*")
	if err != nil {
		return ReconstructResult{}, err
	}
	defer os.RemoveAll(tmpDir)

	ext := filepath.Ext(filename)
	if ext == "" {
		ext = ".png"
	}
	srcPath := filepath.Join(tmpDir, "source"+ext)
	outPath := filepath.Join(tmpDir, "depth.png")
	if err := os.WriteFile(srcPath, rawImg, 0o600); err != nil {
		return ReconstructResult{}, err
	}
	depthRes, err := r.LocalDepth.CaptureImageDepth(ctx, srcPath, outPath)
	if err != nil {
		return ReconstructResult{}, fmt.Errorf("本地免费深度提取失败：%w", err)
	}
	pngBytes, err := os.ReadFile(outPath)
	if err != nil || len(pngBytes) == 0 {
		return ReconstructResult{}, errors.New("本地免费深度未生成输出文件")
	}
	w, h, cfgErr := pngDimensions(pngBytes)
	if cfgErr != nil {
		if depthRes.Width > 0 && depthRes.Height > 0 {
			w, h = depthRes.Width, depthRes.Height
		} else {
			return ReconstructResult{}, cfgErr
		}
	}
	resource, err := r.Resources.UploadLocalFile(
		userID,
		"director-stage-local-depth.png",
		int64(len(pngBytes)),
		"image",
		w,
		h,
		0,
		bytes.NewReader(pngBytes),
	)
	if err != nil {
		return ReconstructResult{}, fmt.Errorf("保存本地深度图失败：%w", err)
	}
	return ReconstructResult{
		Mode:            ReconstructLocal,
		StageKind:       StageKindDepthMesh,
		DepthResourceID: resource.ID,
		DepthStorageKey: "resource:" + resource.ID,
		DepthURL:        "/api/resources/" + resource.ID + "/file",
		DepthEncoding:   DepthEncodingGray8,
		FOVDeg:          DefaultFOVDeg,
		Width:           w,
		Height:          h,
		EngineLabel:     "本地免费深度网格",
	}, nil
}

func validateCloudDepthURLContext(ctx context.Context, raw string, allowLocal bool) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
		return errors.New("云端深度图链接格式无效")
	}
	if !allowLocal {
		if parsed.Scheme != "https" {
			return errors.New("云端深度图链接必须使用 HTTPS")
		}
		host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
		if host == "" || host == "localhost" || host == "metadata.google.internal" {
			return errors.New("云端深度图链接主机不安全")
		}
		if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()) {
			return errors.New("云端深度图链接禁止访问内网或回环地址")
		}
		if _, err := outbound.ValidatePublicHTTPSURLContext(ctx, raw); err != nil {
			return fmt.Errorf("云端深度图链接未通过网络安全校验：%w", err)
		}
	} else if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return errors.New("本地测试深度图链接协议无效")
	}
	return nil
}

func validateCloudDepthURL(raw string, allowLocal bool) error {
	return validateCloudDepthURLContext(context.Background(), raw, allowLocal)
}

func pngDimensions(raw []byte) (int, int, error) {
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 {
		return 0, 0, fmt.Errorf("无效的深度图格式: %v", err)
	}
	return cfg.Width, cfg.Height, nil
}

// ApplyReconstruction updates a stage config in-place with reconstruction metadata.
func (s *StageConfig) ApplyReconstruction(res ReconstructResult) {
	if s == nil {
		return
	}
	s.Kind = res.StageKind
	s.ReconstructionMode = res.Mode
	s.DepthMapResourceID = res.DepthResourceID
	s.DepthMapStorageKey = res.DepthStorageKey
	s.DepthEncoding = res.DepthEncoding
	if res.MinDepthM > 0 {
		s.MinDepthM = res.MinDepthM
	}
	if res.MaxDepthM > 0 {
		s.MaxDepthM = res.MaxDepthM
	}
	if res.FOVDeg > 10 && res.FOVDeg < 140 {
		s.FOVDeg = res.FOVDeg
	}
}
