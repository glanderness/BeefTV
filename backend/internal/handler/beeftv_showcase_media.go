package handler

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

const (
	showcaseMediaImportBodyCap    = 4 << 10
	showcaseMediaMaxBytes         = 50 << 20
	showcaseBundleMaxBytes        = 150 << 20
	showcaseMediaMaxRedirects     = 3
	showcaseStaticCOSHost         = "beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com"
	showcaseStaticCOSPrefix       = "/static/showcase/"
	showcaseStaticTemplatesPrefix = "/static/showcase/templates/"
)

type showcaseMediaImporter struct {
	validateURL       func(ctx context.Context, rawURL string, connection *beeftv.Service) (*url.URL, error)
	validateBundleURL func(ctx context.Context, rawURL string, connection *beeftv.Service) (*url.URL, error)
	download          func(ctx context.Context, parsed *url.URL, connection *beeftv.Service) (*http.Response, error)
	downloadBundle    func(ctx context.Context, parsed *url.URL, connection *beeftv.Service) (*http.Response, error)
	bundleMaxBytes    int64
}

func defaultShowcaseMediaImporter() showcaseMediaImporter {
	return showcaseMediaImporter{
		validateURL:       validateShowcaseMediaURL,
		validateBundleURL: validateShowcaseBundleURL,
		download:          downloadShowcaseMediaWithRedirectGuard,
		downloadBundle:    downloadShowcaseBundleWithRedirectGuard,
		bundleMaxBytes:    showcaseBundleMaxBytes,
	}
}

func isAllowedStaticShowcaseURL(parsed *url.URL) bool {
	if parsed == nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if port := strings.TrimSpace(parsed.Port()); port != "" && port != "443" {
		return false
	}
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(parsed.Hostname()), "."))
	if host == "" {
		return false
	}
	if host == showcaseStaticCOSHost {
		lowerRawPath := strings.ToLower(parsed.EscapedPath())
		if strings.Contains(lowerRawPath, "..") ||
			strings.Contains(lowerRawPath, "\\") ||
			strings.Contains(lowerRawPath, "%2e") ||
			strings.Contains(lowerRawPath, "%2f") ||
			strings.Contains(lowerRawPath, "%5c") {
			return false
		}
		return strings.HasPrefix(parsed.Path, showcaseStaticCOSPrefix) &&
			path.Clean("/"+parsed.Path) == parsed.Path
	}
	return host == "beeftv.cn" || strings.HasSuffix(host, ".beeftv.cn") || host == "media.beeftv.app"
}

func isAllowedStaticTemplateBundleURL(parsed *url.URL) bool {
	if parsed == nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if port := strings.TrimSpace(parsed.Port()); port != "" && port != "443" {
		return false
	}
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(parsed.Hostname()), "."))
	if host != "cdn.beeftv.cn" && host != showcaseStaticCOSHost {
		return false
	}
	lowerRawPath := strings.ToLower(parsed.EscapedPath())
	if strings.Contains(lowerRawPath, "..") ||
		strings.Contains(lowerRawPath, "\\") ||
		strings.Contains(lowerRawPath, "%2e") ||
		strings.Contains(lowerRawPath, "%2f") ||
		strings.Contains(lowerRawPath, "%5c") {
		return false
	}
	return strings.HasPrefix(parsed.Path, showcaseStaticTemplatesPrefix) &&
		path.Clean("/"+parsed.Path) == parsed.Path &&
		strings.HasSuffix(strings.ToLower(parsed.Path), ".zip")
}

func isCatalogShowcaseURL(ctx context.Context, connection *beeftv.Service, rawURL string) bool {
	if connection == nil {
		return false
	}
	target := strings.TrimSpace(rawURL)
	if target == "" {
		return false
	}
	catalog := connection.FetchShowcaseCatalog(ctx, false)
	for _, item := range catalog.Cases {
		if strings.TrimSpace(item.PreviewVideoURL) == target ||
			strings.TrimSpace(item.ReferenceVideoURL) == target ||
			strings.TrimSpace(item.PosterURL) == target {
			return true
		}
		for _, starter := range item.StarterAssets {
			if strings.TrimSpace(starter.URL) == target {
				return true
			}
		}
	}
	return false
}

func isCatalogTemplateBundleURL(ctx context.Context, connection *beeftv.Service, rawURL string) bool {
	if connection == nil {
		return false
	}
	target := strings.TrimSpace(rawURL)
	if target == "" {
		return false
	}
	catalog := connection.FetchShowcaseCatalog(ctx, false)
	for _, item := range catalog.Cases {
		if strings.TrimSpace(item.TemplateBundleURL) == target {
			return true
		}
	}
	return false
}

func validateShowcaseMediaURL(ctx context.Context, rawURL string, connection *beeftv.Service) (*url.URL, error) {
	parsed, err := outbound.ValidateStrictPublicHTTPSURLContext(ctx, rawURL)
	if err != nil {
		return nil, err
	}
	if isAllowedStaticShowcaseURL(parsed) {
		return parsed, nil
	}
	if isCatalogShowcaseURL(ctx, connection, parsed.String()) {
		return parsed, nil
	}
	return nil, kernel.BadAuthRequest("仅支持导入官方精选案例示例素材链接")
}

func validateShowcaseBundleURL(ctx context.Context, rawURL string, connection *beeftv.Service) (*url.URL, error) {
	parsed, err := outbound.ValidateStrictPublicHTTPSURLContext(ctx, rawURL)
	if err != nil {
		return nil, err
	}
	if isAllowedStaticTemplateBundleURL(parsed) {
		return parsed, nil
	}
	if isCatalogTemplateBundleURL(ctx, connection, parsed.String()) {
		return parsed, nil
	}
	return nil, kernel.BadAuthRequest("仅支持下载官方精选案例的同款画布包链接")
}

func downloadShowcaseURLWithRedirectGuard(
	ctx context.Context,
	parsed *url.URL,
	connection *beeftv.Service,
	timeout time.Duration,
	validator func(ctx context.Context, rawURL string, connection *beeftv.Service) (*url.URL, error),
) (*http.Response, error) {
	baseClient := outbound.StrictPublicHTTPSClient(timeout)
	client := &http.Client{
		Transport: baseClient.Transport,
		Timeout:   baseClient.Timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= showcaseMediaMaxRedirects {
				return kernel.BadAuthRequest("案例示例素材重定向次数过多")
			}
			_, err := validator(req.Context(), req.URL.String(), connection)
			return err
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, kernel.BadAuthRequest("案例示例素材地址无效")
	}
	req.Header.Set("User-Agent", outbound.DefaultOutboundUserAgent)
	return client.Do(req)
}

func downloadShowcaseMediaWithRedirectGuard(ctx context.Context, parsed *url.URL, connection *beeftv.Service) (*http.Response, error) {
	return downloadShowcaseURLWithRedirectGuard(ctx, parsed, connection, 30*time.Second, validateShowcaseMediaURL)
}

func downloadShowcaseBundleWithRedirectGuard(ctx context.Context, parsed *url.URL, connection *beeftv.Service) (*http.Response, error) {
	return downloadShowcaseURLWithRedirectGuard(ctx, parsed, connection, 90*time.Second, validateShowcaseBundleURL)
}

func validateShowcaseBundleZipArchive(file *os.File, size int64) error {
	zr, err := zip.NewReader(file, size)
	if err != nil {
		return kernel.BadAuthRequest("同款画布包格式无效或已损坏，无法导入")
	}
	hasProjectsJSON := false
	for _, entry := range zr.File {
		if entry.Name == "projects.json" {
			hasProjectsJSON = true
			break
		}
	}
	if !hasProjectsJSON {
		return kernel.BadAuthRequest("同款画布包缺少 projects.json，无法导入")
	}
	return nil
}

func isAllowedShowcaseBundleHeaderMIME(raw string) bool {
	mediaType := strings.ToLower(strings.TrimSpace(strings.Split(raw, ";")[0]))
	if mediaType == "" {
		return true
	}
	switch mediaType {
	case "application/zip", "application/x-zip-compressed", "application/octet-stream", "binary/octet-stream":
		return true
	default:
		return false
	}
}

func showcaseBundleFilename(parsed *url.URL) string {
	base := ""
	if parsed != nil {
		base = path.Base(strings.TrimSpace(parsed.Path))
	}
	var cleaned strings.Builder
	for _, r := range base {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			cleaned.WriteRune(r)
		}
	}
	name := strings.Trim(cleaned.String(), ".")
	if name == "" {
		return "beeftv-template.zip"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".zip") {
		name += ".zip"
	}
	return name
}

func showcaseUploadFilename(parsed *url.URL, kind string) string {
	base := ""
	if parsed != nil {
		base = path.Base(strings.TrimSpace(parsed.Path))
	}
	if base == "" || base == "." || base == "/" {
		switch kind {
		case "video":
			return "showcase-reference.mp4"
		case "audio":
			return "showcase-reference.mp3"
		default:
			return "showcase-reference.webp"
		}
	}
	return base
}

func isAllowedShowcaseMIME(kind, raw string) bool {
	mediaType := strings.ToLower(strings.TrimSpace(strings.Split(raw, ";")[0]))
	if mediaType == "" {
		return false
	}
	switch kind {
	case "image":
		switch mediaType {
		case "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif":
			return true
		}
	case "video":
		switch mediaType {
		case "video/mp4", "video/webm", "video/quicktime", "video/x-matroska":
			return true
		}
	case "audio":
		switch mediaType {
		case "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/mp4", "audio/aac", "audio/ogg", "audio/flac", "audio/webm":
			return true
		}
	}
	return false
}

func inspectShowcasePayloadMIME(file io.ReadSeeker, fileName, headerMIME, kind string) (string, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	sniffBuf := make([]byte, 512)
	n, readErr := io.ReadFull(file, sniffBuf)
	if readErr != nil && !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
		return "", readErr
	}
	sniffBuf = sniffBuf[:n]
	sniffed := strings.ToLower(strings.TrimSpace(strings.Split(http.DetectContentType(sniffBuf), ";")[0]))
	if strings.HasPrefix(sniffed, "text/") || sniffed == "application/xml" || sniffed == "image/svg+xml" ||
		bytes.Contains(bytes.ToLower(sniffBuf), []byte("<svg")) ||
		bytes.Contains(bytes.ToLower(sniffBuf), []byte("<html")) {
		return "", kernel.BadAuthRequest("案例示例素材格式与类型不匹配")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	resolved := strings.ToLower(strings.TrimSpace(strings.Split(
		localasset.DetectUploadedMimeType(file, fileName, headerMIME),
		";",
	)[0]))
	if !isAllowedShowcaseMIME(kind, resolved) {
		if isAllowedShowcaseMIME(kind, sniffed) {
			resolved = sniffed
		} else {
			return "", kernel.BadAuthRequest("案例示例素材格式与类型不匹配")
		}
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	return resolved, nil
}

func RegisterBeefTVShowcaseMediaRoutes(r *gin.RouterGroup, owners workspaceOwners, resources *localasset.Service, connections beefTVConnections) {
	registerBeefTVShowcaseMediaRoutesWithImporter(r, owners, resources, connections, defaultShowcaseMediaImporter())
}

func registerBeefTVShowcaseMediaRoutesWithImporter(
	r *gin.RouterGroup,
	owners workspaceOwners,
	resources *localasset.Service,
	connections beefTVConnections,
	importer showcaseMediaImporter,
) {
	r.POST("/beeftv/showcase/import-media", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if resources == nil {
			failService(c, localasset.ResourceMissing())
			return
		}
		if !enforceRateLimit(c, "beeftv-showcase-import:"+user.ID, 30, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, showcaseMediaImportBodyCap)
		var req struct {
			URL  string `json:"url"`
			Kind string `json:"kind"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("案例素材导入参数无效"))
			return
		}
		kind := strings.ToLower(strings.TrimSpace(req.Kind))
		if kind != "image" && kind != "video" && kind != "audio" {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("不支持的案例素材类型"))
			return
		}
		connection, _ := requestBeefTV(c, connections)
		parsed, err := importer.validateURL(c.Request.Context(), req.URL, connection)
		if err != nil {
			failService(c, err)
			return
		}
		resp, err := importer.download(c.Request.Context(), parsed, connection)
		if err != nil {
			fail(c, http.StatusBadGateway, errors.New("拉取案例示例素材失败，请稍后重试"))
			return
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			fail(c, http.StatusBadGateway, kernel.BadAuthRequest("案例示例素材暂不可用，请稍后重试"))
			return
		}
		headerMIME := strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0])
		if headerMIME != "" && !strings.EqualFold(headerMIME, "application/octet-stream") && !isAllowedShowcaseMIME(kind, headerMIME) {
			fail(c, http.StatusBadGateway, kernel.BadAuthRequest("案例示例素材响应格式与类型不匹配"))
			return
		}
		if resp.ContentLength > showcaseMediaMaxBytes {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("案例示例素材体积超出 50MB 限制"))
			return
		}

		tmpFile, err := os.CreateTemp("", "beeftv-showcase-*")
		if err != nil {
			failService(c, err)
			return
		}
		tmpPath := tmpFile.Name()
		defer func() {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}()

		written, err := io.Copy(tmpFile, io.LimitReader(resp.Body, showcaseMediaMaxBytes+1))
		if err != nil {
			fail(c, http.StatusBadGateway, errors.New("读取案例示例素材失败，请稍后重试"))
			return
		}
		if written <= 0 || written > showcaseMediaMaxBytes {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("案例示例素材大小无效或超出 50MB 限制"))
			return
		}

		fileName := showcaseUploadFilename(parsed, kind)
		resolvedMIME, err := inspectShowcasePayloadMIME(tmpFile, fileName, headerMIME, kind)
		if err != nil {
			failService(c, err)
			return
		}

		rawKey := strings.TrimSpace(c.GetHeader("X-Idempotency-Key"))
		sum := sha256.Sum256([]byte(rawKey + "\n" + kind + "\n" + parsed.String()))
		uploadKey := "showcase-media:" + hex.EncodeToString(sum[:])

		scopedResources := resources.WithContext(c.Request.Context())
		resource, _, err := scopedResources.StoreLocalFileWithUploadKey(
			user.ID,
			kind,
			fileName,
			resolvedMIME,
			written,
			0,
			0,
			0,
			tmpFile,
			uploadKey,
		)
		if err != nil {
			failService(c, err)
			return
		}
		if probed, probeErr := scopedResources.EnsureMediaMetadata(c.Request.Context(), user.ID, resource.ID); probeErr == nil && probed != nil {
			resource = probed
		}
		ok(c, gin.H{"resource": resource})
	})

	r.POST("/beeftv/showcase/fetch-bundle", func(c *gin.Context) {
		user, err := currentUser(c, owners)
		if err != nil {
			failService(c, err)
			return
		}
		if !enforceRateLimit(c, "beeftv-showcase-bundle:"+user.ID, 15, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, showcaseMediaImportBodyCap)
		var req struct {
			URL string `json:"url"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("同款画布包参数无效"))
			return
		}
		connection, _ := requestBeefTV(c, connections)
		bundleValidator := importer.validateBundleURL
		if bundleValidator == nil {
			bundleValidator = validateShowcaseBundleURL
		}
		parsed, err := bundleValidator(c.Request.Context(), req.URL, connection)
		if err != nil {
			failService(c, err)
			return
		}
		bundleDownloader := importer.downloadBundle
		if bundleDownloader == nil {
			bundleDownloader = importer.download
		}
		maxBytes := importer.bundleMaxBytes
		if maxBytes <= 0 {
			maxBytes = showcaseBundleMaxBytes
		}
		resp, err := bundleDownloader(c.Request.Context(), parsed, connection)
		if err != nil {
			fail(c, http.StatusBadGateway, errors.New("下载同款画布包失败，请稍后重试"))
			return
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			fail(c, http.StatusBadGateway, kernel.BadAuthRequest("同款画布包暂不可用，请稍后重试"))
			return
		}
		headerMIME := strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0])
		if !isAllowedShowcaseBundleHeaderMIME(headerMIME) {
			fail(c, http.StatusBadGateway, kernel.BadAuthRequest("同款画布包格式无效，不是有效的 ZIP 文件"))
			return
		}
		if resp.ContentLength > maxBytes {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("同款画布包体积超出限制"))
			return
		}

		// Sniff ZIP local-file-header magic before buffering up to 150 MiB to disk.
		magic := make([]byte, 4)
		if _, err := io.ReadFull(resp.Body, magic); err != nil || !bytes.Equal(magic, []byte{0x50, 0x4b, 0x03, 0x04}) {
			fail(c, http.StatusBadGateway, kernel.BadAuthRequest("同款画布包格式无效，不是有效的 ZIP 压缩包"))
			return
		}

		tmpFile, err := os.CreateTemp("", "beeftv-showcase-bundle-*.zip")
		if err != nil {
			failService(c, err)
			return
		}
		tmpPath := tmpFile.Name()
		defer func() {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}()

		if _, err := tmpFile.Write(magic); err != nil {
			failService(c, err)
			return
		}
		restWritten, err := io.Copy(tmpFile, io.LimitReader(resp.Body, maxBytes-int64(len(magic))+1))
		if err != nil {
			fail(c, http.StatusBadGateway, errors.New("读取同款画布包失败，请稍后重试"))
			return
		}
		written := int64(len(magic)) + restWritten
		if written > maxBytes {
			fail(c, http.StatusBadRequest, kernel.BadAuthRequest("同款画布包体积超出限制"))
			return
		}
		if err := validateShowcaseBundleZipArchive(tmpFile, written); err != nil {
			fail(c, http.StatusBadGateway, err)
			return
		}
		if _, err := tmpFile.Seek(0, io.SeekStart); err != nil {
			failService(c, err)
			return
		}

		fileName := showcaseBundleFilename(parsed)
		c.Header("Cache-Control", "no-store")
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Disposition", `attachment; filename="`+fileName+`"`)
		c.DataFromReader(http.StatusOK, written, "application/zip", tmpFile, nil)
	})
}
