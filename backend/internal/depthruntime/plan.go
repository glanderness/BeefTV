package depthruntime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/desktopstorage"
)

const (
	officialCNBBase       = "https://cnb.cool/beeftv-downloads/desktop/-/releases/download/depth-runtime-v2/"
	officialCNBV3Base     = "https://cnb.cool/beeftv-downloads/desktop/-/releases/download/depth-runtime-v3/"
	officialCNBRecordName = "beeftv-depth-mirror.json"
	officialR2Base        = "https://updates.beeftv.app/beeftv/components/depth-runtime-v2/"
	officialR2V3Base      = "https://updates.beeftv.app/beeftv/components/depth-runtime-v3/"
	officialGHBase        = "https://github.com/glanderness/BeefTV/releases/download/depth-runtime-v2/"
	officialGHV3Base      = "https://github.com/glanderness/BeefTV/releases/download/depth-runtime-v3/"
	officialModelGH       = "https://github.com/glanderness/BeefTV/releases/download/v1.5.5/video_depth_anything_vits.pth"

	depthTagV2 = "depth-runtime-v2"
	depthTagV3 = "depth-runtime-v3"
)

type cnbDepthCacheEntry struct {
	expires time.Time
	assets  map[string]verifiedCNBAsset
}

var (
	depthCNBRecordURL    = officialCNBBase + officialCNBRecordName
	depthCNBV3RecordURL  = officialCNBV3Base + officialCNBRecordName
	depthCNBProbeTimeout = 1500 * time.Millisecond
	depthCNBCacheTTL     = 5 * time.Minute

	cnbDepthCacheMu sync.Mutex
	cnbDepthCache   = map[string]cnbDepthCacheEntry{}
)

var ErrNotInstalled = errors.New("深度捕捉组件尚未安装，请在设置的存储页面下载后再使用")

const modelSize = int64(116440756)
const modelSHA = "13379300b739e659f076a59d52e9801bd8d38c541a7e71f73bbca4dcfb013609"

type Plan struct {
	DownloadBytes int64  `json:"downloadBytes"`
	RequiredBytes int64  `json:"requiredBytes"`
	FreeBytes     uint64 `json:"freeBytes"`
}

// Inspect uses installed files only. It never fetches a manifest or runs Python.
func Inspect(ctx context.Context, dataDir, platform, variant string) (Installation, error) {
	paths, err := runtimeLayout(dataDir, platform, variant)
	if err != nil {
		return Installation{}, err
	}
	var expected Artifact
	hasReceipt := false
	if raw, err := os.ReadFile(filepath.Join(paths.Root, ".installation.json")); err == nil {
		var installed Artifact
		if json.Unmarshal(raw, &installed) == nil && installed.Size > 0 && len(installed.SHA256) == 64 {
			expected = installed
			hasReceipt = true
		}
	}
	if !hasReceipt {
		if platform == "windows-amd64" && variant == "directml" {
			return Installation{}, ErrNotInstalled
		}
		expected = Artifact{Size: modelSize, SHA256: modelSHA}
	}
	if !installedRuntime(paths, platform) {
		return Installation{}, ErrNotInstalled
	}
	if err := verifyFileContext(ctx, paths.ModelPath, expected); err != nil {
		return Installation{}, ErrNotInstalled
	}
	return Installation{Python: paths.Python, ToolDir: paths.ToolDir, ModelRuntime: paths.ModelRuntime}, nil
}

// DownloadPlan fetches metadata only, using the same signature checks as Ensure.
func DownloadPlan(ctx context.Context, options EnsureOptions) (Plan, error) {
	paths, err := runtimeLayout(options.DataDir, options.Platform, options.Variant)
	if err != nil {
		return Plan{}, err
	}
	manifest, artifact, err := loadArtifacts(ctx, options)
	if err != nil {
		return Plan{}, err
	}
	runtimeReady := installedRuntime(paths, options.Platform)
	archiveReady := runtimeReady || verifyFileContext(ctx, paths.Archive, artifact) == nil
	return installationPlan(options.DataDir, artifact, manifest.Model, archiveReady, verifyFileContext(ctx, paths.ModelPath, manifest.Model) == nil, runtimeReady)
}

func installedRuntime(paths runtimePaths, platform string) bool {
	pythonReady := pathExecutable(paths.Python) && pathExecutable(paths.BundledPython)
	if platform == "windows-amd64" {
		pythonReady = pathRegular(paths.Python) && pathRegular(paths.BundledPython)
	}
	info, err := os.Stat(filepath.Join(paths.ToolDir, "depth_capture"))
	return pythonReady && err == nil && info.IsDir()
}

// Metadata preview and installation must use the same version and trust rules.
func loadArtifacts(ctx context.Context, options EnsureOptions) (Manifest, Artifact, error) {
	windows := options.Platform == "windows-amd64"
	manifest, err := fetchManifestSources(ctx, options)
	if err != nil {
		if ctx.Err() != nil {
			return Manifest{}, Artifact{}, ctx.Err()
		}
		if windows || options.FallbackManifest == nil {
			return Manifest{}, Artifact{}, err
		}
		manifest = *options.FallbackManifest
	}
	expectedVersion := 1
	if windows {
		if options.Variant == "directml" {
			expectedVersion = 3
		} else {
			expectedVersion = 2
		}
	}
	if manifest.Version != expectedVersion {
		return Manifest{}, Artifact{}, fmt.Errorf("不支持的深度组件清单版本 %d", manifest.Version)
	}
	cnbTag := depthTagV2
	if expectedVersion == 3 {
		cnbTag = depthTagV3
	}
	var verifiedCNB map[string]verifiedCNBAsset
	if manifestHasOfficialDepthURLs(&manifest) {
		verifiedCNB = fetchVerifiedCNBDepthAssets(ctx, cnbTag)
	}
	normalizeManifestMirrors(&manifest, verifiedCNB)
	artifact := manifest.Runtime
	if windows {
		var ok bool
		artifact, ok = manifest.Runtimes[options.Platform+"/"+options.Variant]
		if !ok {
			return Manifest{}, Artifact{}, errors.New("深度组件清单缺少对应的 Windows 运行包")
		}
		if artifact.Files <= 0 || artifact.ExpandedSize <= 0 {
			return Manifest{}, Artifact{}, errors.New("Windows 深度组件清单缺少解压体积或文件数")
		}
	}
	if artifact.Size <= 0 || manifest.Model.Size <= 0 {
		return Manifest{}, Artifact{}, errors.New("深度组件清单缺少下载大小")
	}
	return manifest, artifact, nil
}

func installationPlan(dataDir string, artifact, model Artifact, archiveReady, modelReady, runtimeReady bool) (Plan, error) {
	var plan Plan
	if !archiveReady {
		plan.DownloadBytes += artifact.Size
		plan.RequiredBytes += artifact.Size
		if len(artifact.Parts) > 0 {
			plan.RequiredBytes += artifact.Size
		}
	}
	if !runtimeReady {
		plan.RequiredBytes += artifact.ExpandedSize
	}
	if !modelReady {
		plan.DownloadBytes += model.Size
		plan.RequiredBytes += model.Size
	}
	plan.RequiredBytes += 256 << 20
	// Query the containing volume without scanning the user's media library.
	var err error
	plan.FreeBytes, err = desktopstorage.FreeBytes(dataDir)
	return plan, err
}

type verifiedCNBAsset struct {
	Size   int64
	SHA256 string
}

type cnbDepthRecord struct {
	Schema       int    `json:"schema"`
	Repository   string `json:"repository"`
	Version      string `json:"version"`
	Verification string `json:"verification"`
	Assets       []struct {
		Name   string `json:"name"`
		Size   int64  `json:"size"`
		SHA256 string `json:"sha256"`
	} `json:"assets"`
}

func manifestHasOfficialDepthURLs(manifest *Manifest) bool {
	if manifest == nil {
		return false
	}
	check := func(artifact Artifact) bool {
		for _, raw := range artifact.URLs {
			if _, _, _, ok := classifyOfficialDepthURL(raw); ok {
				return true
			}
		}
		for _, part := range artifact.Parts {
			for _, raw := range part.URLs {
				if _, _, _, ok := classifyOfficialDepthURL(raw); ok {
					return true
				}
			}
		}
		return false
	}
	if check(manifest.Runtime) || check(manifest.Model) {
		return true
	}
	for _, item := range manifest.Runtimes {
		if check(item) {
			return true
		}
	}
	return false
}

func cloneVerifiedCNBAssets(src map[string]verifiedCNBAsset) map[string]verifiedCNBAsset {
	if len(src) == 0 {
		return nil
	}
	dst := make(map[string]verifiedCNBAsset, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func cnbRecordURLForTag(versionTag string) string {
	if versionTag == depthTagV3 {
		return strings.TrimSpace(depthCNBV3RecordURL)
	}
	return strings.TrimSpace(depthCNBRecordURL)
}

func fetchVerifiedCNBDepthAssets(ctx context.Context, versionTag string) map[string]verifiedCNBAsset {
	if versionTag == "" {
		versionTag = depthTagV2
	}
	target := cnbRecordURLForTag(versionTag)
	if target == "" {
		return nil
	}
	now := time.Now()
	cnbDepthCacheMu.Lock()
	if entry, ok := cnbDepthCache[target]; ok && now.Before(entry.expires) {
		cached := cloneVerifiedCNBAssets(entry.assets)
		cnbDepthCacheMu.Unlock()
		return cached
	}
	cnbDepthCacheMu.Unlock()

	storeCache := func(result map[string]verifiedCNBAsset) map[string]verifiedCNBAsset {
		if ctx.Err() != nil {
			return result
		}
		cnbDepthCacheMu.Lock()
		cnbDepthCache[target] = cnbDepthCacheEntry{
			expires: time.Now().Add(depthCNBCacheTTL),
			assets:  cloneVerifiedCNBAssets(result),
		}
		cnbDepthCacheMu.Unlock()
		return result
	}

	probeCtx, cancel := context.WithTimeout(ctx, depthCNBProbeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, target, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "BeefTV-DepthRuntime")
	resp, err := downloadClient.Do(req)
	if err != nil {
		return storeCache(nil)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return storeCache(nil)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return storeCache(nil)
	}
	var rec cnbDepthRecord
	if json.Unmarshal(body, &rec) != nil {
		return storeCache(nil)
	}
	if rec.Schema != 1 || rec.Repository != "beeftv-downloads/desktop" || rec.Version != versionTag || rec.Verification != "anonymous-resume-sha256" {
		return storeCache(nil)
	}
	verified := make(map[string]verifiedCNBAsset, len(rec.Assets))
	for _, item := range rec.Assets {
		name := strings.TrimSpace(item.Name)
		sha := strings.ToLower(strings.TrimSpace(item.SHA256))
		if name == "" || item.Size <= 0 || len(sha) != 64 {
			continue
		}
		verified[name] = verifiedCNBAsset{Size: item.Size, SHA256: sha}
	}
	return storeCache(verified)
}

func normalizeManifestMirrors(manifest *Manifest, verifiedCNB map[string]verifiedCNBAsset) {
	if manifest == nil {
		return
	}
	manifest.Runtime = normalizeArtifactMirrors(manifest.Runtime, verifiedCNB)
	manifest.Model = normalizeArtifactMirrors(manifest.Model, verifiedCNB)
	if len(manifest.Runtimes) > 0 {
		normalized := make(map[string]Artifact, len(manifest.Runtimes))
		for key, item := range manifest.Runtimes {
			normalized[key] = normalizeArtifactMirrors(item, verifiedCNB)
		}
		manifest.Runtimes = normalized
	}
}

func normalizeArtifactMirrors(artifact Artifact, verifiedCNB map[string]verifiedCNBAsset) Artifact {
	if len(artifact.URLs) > 0 {
		artifact.URLs = normalizeOfficialURLs(artifact.URLs, artifact.Size, artifact.SHA256, verifiedCNB)
	}
	if len(artifact.Parts) > 0 {
		parts := make([]ArtifactPart, len(artifact.Parts))
		for index, part := range artifact.Parts {
			part.URLs = normalizeOfficialURLs(part.URLs, part.Size, part.SHA256, verifiedCNB)
			parts[index] = part
		}
		artifact.Parts = parts
	}
	return artifact
}

func normalizeOfficialURLs(urls []string, expectedSize int64, expectedSHA256 string, verifiedCNB map[string]verifiedCNBAsset) []string {
	if len(urls) == 0 {
		return urls
	}
	var fileName, releaseTag string
	var buckets [4][]string
	for _, raw := range urls {
		bucket, tag, name, ok := classifyOfficialDepthURL(raw)
		if !ok {
			return urls
		}
		if fileName == "" {
			fileName = name
		} else if fileName != name {
			return urls
		}
		if releaseTag == "" {
			releaseTag = tag
		} else if releaseTag != tag {
			return urls
		}
		buckets[bucket] = append(buckets[bucket], strings.TrimSpace(raw))
	}
	if fileName == "" {
		return urls
	}
	cnbBase, r2Base, ghBase := officialCNBBase, officialR2Base, officialGHBase
	if releaseTag == depthTagV3 {
		cnbBase, r2Base, ghBase = officialCNBV3Base, officialR2V3Base, officialGHV3Base
	}
	cnbMatch, cnbOK := verifiedCNB[fileName]
	if cnbOK && cnbMatch.Size == expectedSize && strings.EqualFold(cnbMatch.SHA256, strings.TrimSpace(expectedSHA256)) {
		buckets[0] = append([]string{cnbBase + fileName}, buckets[0]...)
	} else {
		// Unverified CNB URLs are never placed ahead of live R2/GitHub mirrors.
		buckets[0] = nil
	}
	buckets[1] = append([]string{r2Base + fileName}, buckets[1]...)
	if len(buckets[2]) == 0 {
		if fileName == "video_depth_anything_vits.pth" && releaseTag != depthTagV3 {
			buckets[2] = []string{officialModelGH}
		} else {
			buckets[2] = []string{ghBase + fileName}
		}
	}
	seen := make(map[string]struct{}, len(urls)+3)
	ordered := make([]string, 0, len(urls)+3)
	for _, group := range buckets {
		for _, candidate := range group {
			if _, exists := seen[candidate]; exists {
				continue
			}
			seen[candidate] = struct{}{}
			ordered = append(ordered, candidate)
		}
	}
	return ordered
}

func classifyOfficialDepthURL(rawURL string) (bucket int, releaseTag string, fileName string, ok bool) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return -1, "", "", false
	}
	base := path.Base(parsed.Path)
	if base == "" || base == "." || base == "/" || strings.ContainsAny(base, `/\`) {
		return -1, "", "", false
	}
	switch {
	case parsed.Host == "cnb.cool" && strings.HasPrefix(parsed.Path, "/beeftv-downloads/desktop/-/releases/download/depth-runtime-v3/"):
		return 0, depthTagV3, base, true
	case parsed.Host == "cnb.cool" && strings.HasPrefix(parsed.Path, "/beeftv-downloads/"):
		return 0, depthTagV2, base, true
	case parsed.Host == "updates.beeftv.app" && strings.HasPrefix(parsed.Path, "/beeftv/components/depth-runtime-v3/"):
		return 1, depthTagV3, base, true
	case parsed.Host == "updates.beeftv.app" && strings.HasPrefix(parsed.Path, "/beeftv/components/depth-runtime-v2/"):
		return 1, depthTagV2, base, true
	case parsed.Host == "github.com" && strings.HasPrefix(parsed.Path, "/glanderness/BeefTV/releases/download/depth-runtime-v3/"):
		return 2, depthTagV3, base, true
	case parsed.Host == "github.com" && strings.HasPrefix(parsed.Path, "/glanderness/BeefTV/"):
		return 2, depthTagV2, base, true
	case parsed.Host == "huggingface.co":
		return 3, depthTagV2, base, true
	default:
		return -1, "", "", false
	}
}
