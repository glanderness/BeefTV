package beeftv

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

const (
	ShowcaseBundleMaxBytes        = 150 << 20
	ShowcaseMediaMaxRedirects     = 3
	ShowcaseStaticCOSHost         = "beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com"
	ShowcaseStaticCOSPrefix       = "/static/showcase/"
	ShowcaseStaticTemplatesPrefix = "/static/showcase/templates/"
	ShowcaseCDNTemplatesBaseURL   = "https://cdn.beeftv.cn/static/showcase/templates/"
)

var safeTemplateSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,80}$`)

// IsAllowedShowcaseTemplateBundleURL reports whether parsed points to an
// official BeefTV showcase template ZIP on the trusted CDN or COS origin.
func IsAllowedShowcaseTemplateBundleURL(parsed *url.URL) bool {
	if parsed == nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if port := strings.TrimSpace(parsed.Port()); port != "" && port != "443" {
		return false
	}
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(parsed.Hostname()), "."))
	if host != "cdn.beeftv.cn" && host != ShowcaseStaticCOSHost {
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
	return strings.HasPrefix(parsed.Path, ShowcaseStaticTemplatesPrefix) &&
		path.Clean("/"+parsed.Path) == parsed.Path &&
		strings.HasSuffix(strings.ToLower(parsed.Path), ".zip")
}

func isCatalogTemplateBundleURL(ctx context.Context, connection *Service, rawURL string) bool {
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

// ValidateShowcaseBundleURL verifies rawURL is a strict public HTTPS URL either
// under the official template bundle prefix or listed in the live showcase catalog.
func ValidateShowcaseBundleURL(ctx context.Context, rawURL string, connection *Service) (*url.URL, error) {
	parsed, err := outbound.ValidateStrictPublicHTTPSURLContext(ctx, rawURL)
	if err != nil {
		return nil, err
	}
	if IsAllowedShowcaseTemplateBundleURL(parsed) {
		return parsed, nil
	}
	if isCatalogTemplateBundleURL(ctx, connection, parsed.String()) {
		return parsed, nil
	}
	return nil, kernel.BadAuthRequest("仅支持下载官方精选案例的同款画布包链接")
}

// ResolveShowcaseTemplateBundleURL maps a showcase case ID or slug to its
// templateBundleUrl from the showcase catalog, falling back to the official CDN
// URL only when the catalog is offline and templateID is a safe slug.
func ResolveShowcaseTemplateBundleURL(ctx context.Context, templateID string, connection *Service) (string, *ShowcaseCase, error) {
	id := strings.TrimSpace(templateID)
	if id == "" {
		return "", nil, kernel.BadAuthRequest("templateId 不能为空")
	}
	var catalog ShowcaseCatalogResult
	if connection != nil {
		catalog = connection.FetchShowcaseCatalog(ctx, false)
	} else {
		catalog = ShowcaseCatalogResult{Source: "offline"}
	}
	for i := range catalog.Cases {
		item := catalog.Cases[i]
		if strings.EqualFold(strings.TrimSpace(item.ID), id) || strings.EqualFold(strings.TrimSpace(item.Slug), id) {
			bundleURL := strings.TrimSpace(item.TemplateBundleURL)
			if bundleURL == "" {
				return "", &item, kernel.BadAuthRequest("该案例暂未提供可导入的同款画布包")
			}
			return bundleURL, &item, nil
		}
	}
	if catalog.Source == "offline" && safeTemplateSlugRe.MatchString(strings.ToLower(id)) {
		return ShowcaseCDNTemplatesBaseURL + strings.ToLower(id) + ".zip", nil, nil
	}
	return "", nil, kernel.NewAppError(http.StatusNotFound, "未找到对应的官方案例模板："+id)
}

// DownloadShowcaseBundleWithRedirectGuard fetches a validated template bundle
// while enforcing SSRF-safe transport and re-validating every redirect hop.
func DownloadShowcaseBundleWithRedirectGuard(ctx context.Context, parsed *url.URL, connection *Service) (*http.Response, error) {
	baseClient := outbound.StrictPublicHTTPSClient(90 * time.Second)
	client := &http.Client{
		Transport: baseClient.Transport,
		Timeout:   baseClient.Timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= ShowcaseMediaMaxRedirects {
				return kernel.BadAuthRequest("案例示例素材重定向次数过多")
			}
			_, err := ValidateShowcaseBundleURL(req.Context(), req.URL.String(), connection)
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

// IsAllowedShowcaseBundleHeaderMIME checks the HTTP Content-Type header for ZIP bundles.
func IsAllowedShowcaseBundleHeaderMIME(raw string) bool {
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

// ValidateShowcaseBundleZipArchive verifies the file is a readable ZIP archive
// containing projects.json without zip-slip entry paths.
func ValidateShowcaseBundleZipArchive(file *os.File, size int64) error {
	zr, err := zip.NewReader(file, size)
	if err != nil {
		return kernel.BadAuthRequest("同款画布包格式无效或已损坏，无法导入")
	}
	hasProjectsJSON := false
	for _, entry := range zr.File {
		name := strings.ReplaceAll(entry.Name, "\\", "/")
		if strings.HasPrefix(name, "/") || strings.Contains(name, "..") {
			return kernel.BadAuthRequest("同款画布包包含非法文件路径")
		}
		if entry.Name == "projects.json" {
			hasProjectsJSON = true
		}
	}
	if !hasProjectsJSON {
		return kernel.BadAuthRequest("同款画布包缺少 projects.json，无法导入")
	}
	return nil
}

// ShowcaseBundleFilename extracts a sanitized .zip filename from parsed.
func ShowcaseBundleFilename(parsed *url.URL) string {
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

// DownloadShowcaseBundleToTemp validates, downloads, sniffs, and validates a
// showcase template ZIP into a temporary file. Callers must remove tmpPath.
func DownloadShowcaseBundleToTemp(ctx context.Context, rawURL string, connection *Service, maxBytes int64) (tmpPath string, written int64, fileName string, err error) {
	if maxBytes <= 0 {
		maxBytes = ShowcaseBundleMaxBytes
	}
	parsed, err := ValidateShowcaseBundleURL(ctx, rawURL, connection)
	if err != nil {
		return "", 0, "", err
	}
	resp, err := DownloadShowcaseBundleWithRedirectGuard(ctx, parsed, connection)
	if err != nil {
		return "", 0, "", kernel.NewAppError(http.StatusBadGateway, "下载同款画布包失败，请稍后重试")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0, "", kernel.NewAppError(http.StatusBadGateway, "同款画布包暂不可用，请稍后重试")
	}
	headerMIME := strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0])
	if !IsAllowedShowcaseBundleHeaderMIME(headerMIME) {
		return "", 0, "", kernel.NewAppError(http.StatusBadGateway, "同款画布包格式无效，不是有效的 ZIP 文件")
	}
	if resp.ContentLength > maxBytes {
		return "", 0, "", kernel.BadAuthRequest("同款画布包体积超出限制")
	}
	magic := make([]byte, 4)
	if _, err := io.ReadFull(resp.Body, magic); err != nil || !bytes.Equal(magic, []byte{0x50, 0x4b, 0x03, 0x04}) {
		return "", 0, "", kernel.NewAppError(http.StatusBadGateway, "同款画布包格式无效，不是有效的 ZIP 压缩包")
	}
	tmpFile, err := os.CreateTemp("", "beeftv-showcase-bundle-*.zip")
	if err != nil {
		return "", 0, "", err
	}
	tmpPath = tmpFile.Name()
	keep := false
	defer func() {
		_ = tmpFile.Close()
		if !keep {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmpFile.Write(magic); err != nil {
		return "", 0, "", err
	}
	restWritten, err := io.Copy(tmpFile, io.LimitReader(resp.Body, maxBytes-int64(len(magic))+1))
	if err != nil {
		return "", 0, "", kernel.NewAppError(http.StatusBadGateway, "读取同款画布包失败，请稍后重试")
	}
	written = int64(len(magic)) + restWritten
	if written > maxBytes {
		return "", 0, "", kernel.BadAuthRequest("同款画布包体积超出限制")
	}
	if err := ValidateShowcaseBundleZipArchive(tmpFile, written); err != nil {
		return "", 0, "", err
	}
	keep = true
	return tmpPath, written, ShowcaseBundleFilename(parsed), nil
}
