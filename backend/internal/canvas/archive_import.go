package canvas

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	DefaultMaxArchiveManifestBytes   int64 = 16 << 20
	DefaultMaxArchiveSingleFileBytes int64 = 150 << 20
	DefaultMaxArchiveTotalMediaBytes int64 = 500 << 20
)

var archiveResourceURLRe = regexp.MustCompile(`^/api/resources/([^/?#]+)/file(?:\?.*)?$`)

// ArchiveImportSink stores extracted archive media bytes and returns the new
// owned resource ID (implementations should deduplicate by uploadKey).
type ArchiveImportSink interface {
	StoreArchiveMedia(ctx context.Context, kind, fileName, mimeType, uploadKey string, body io.Reader, size int64) (resourceID string, err error)
}

// ArchiveImportOptions configures canvas ZIP import limits and destination overrides.
type ArchiveImportOptions struct {
	TitleOverride      string
	ProjectID          string
	FolderID           string
	MaxManifestBytes   int64
	MaxSingleFileBytes int64
	MaxTotalMediaBytes int64
}

// ImportedProjectSummary holds one remapped canvas document ready for persistence.
type ImportedProjectSummary struct {
	CanvasID        string
	Title           string
	NodeCount       int
	ConnectionCount int
	Document        json.RawMessage
}

// ImportedProjectArchive is the result of importing an infinite-canvas v4 ZIP archive.
type ImportedProjectArchive struct {
	Projects     []ImportedProjectSummary
	ResourceIDs  []string
	SkippedFiles []string
}

type archiveManifest struct {
	App      string                 `json:"app"`
	Version  int                    `json:"version"`
	Projects []archiveManifestEntry `json:"projects"`
}

type archiveManifestEntry struct {
	Project map[string]any     `json:"project"`
	Files   []archiveFileEntry `json:"files"`
}

type archiveFileEntry struct {
	StorageKey string `json:"storageKey"`
	Path       string `json:"path"`
	MimeType   string `json:"mimeType"`
	Bytes      int64  `json:"bytes"`
}

func confinedZipEntryName(raw string) (string, error) {
	cleaned := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	if cleaned == "" || strings.HasPrefix(cleaned, "/") || strings.Contains(cleaned, "..") {
		return "", fmt.Errorf("工程包包含非法文件路径: %s", raw)
	}
	norm := path.Clean(cleaned)
	if norm == "." || norm == ".." || strings.HasPrefix(norm, "/") || strings.HasPrefix(norm, "../") {
		return "", fmt.Errorf("工程包包含非法文件路径: %s", raw)
	}
	return norm, nil
}

func archiveMediaKind(mimeType, filePath string) string {
	lowerMime := strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	switch {
	case strings.HasPrefix(lowerMime, "image/"):
		return "image"
	case strings.HasPrefix(lowerMime, "video/"):
		return "video"
	case strings.HasPrefix(lowerMime, "audio/"):
		return "audio"
	}
	switch strings.ToLower(path.Ext(filePath)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif":
		return "image"
	case ".mp4", ".webm", ".mov", ".mkv":
		return "video"
	case ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac":
		return "audio"
	default:
		return "file"
	}
}

func newImportedCanvasID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err == nil {
		return hex.EncodeToString(b[:])
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("canvas-import-%d", time.Now().UnixNano())))
	return hex.EncodeToString(sum[:16])
}

func readZipEntryLimited(f *zip.File, limit int64) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("工程包内文件超出大小限制: %s", f.Name)
	}
	return data, nil
}

func isResourceIDKey(k string) bool {
	return k == "resourceId" || strings.HasSuffix(k, "ResourceId")
}

func isResourceIDListKey(k string) bool {
	return k == "resourceIds" || strings.HasSuffix(k, "ResourceIds")
}

func remapArchiveTree(node any, keyToResID map[string]string, oldResIDToNew map[string]string) any {
	switch v := node.(type) {
	case map[string]any:
		out := make(map[string]any, len(v))
		// Check if this object carries a remapped storageKey so sibling url/content fields stay consistent.
		var siblingNewID string
		if rawKey, ok := v["storageKey"].(string); ok {
			if newID, mapped := keyToResID[rawKey]; mapped {
				siblingNewID = newID
			}
		}
		for k, val := range v {
			if k == "storageKey" {
				if rawKey, ok := val.(string); ok {
					if newID, mapped := keyToResID[rawKey]; mapped {
						out[k] = "resource:" + newID
						continue
					}
				}
			}
			if siblingNewID != "" && (k == "url" || k == "content" || k == "dataUrl" || k == "src") {
				if s, ok := val.(string); ok && strings.HasPrefix(s, "/api/resources/") {
					out[k] = "/api/resources/" + siblingNewID + "/file"
					continue
				}
			}
			if isResourceIDKey(k) {
				if oldID, ok := val.(string); ok {
					if newID, mapped := oldResIDToNew[oldID]; mapped {
						out[k] = newID
						continue
					}
				}
			}
			if isResourceIDListKey(k) {
				if list, ok := val.([]any); ok {
					remapped := make([]any, len(list))
					for i, item := range list {
						if oldID, ok := item.(string); ok {
							if newID, mapped := oldResIDToNew[oldID]; mapped {
								remapped[i] = newID
								continue
							}
						}
						remapped[i] = item
					}
					out[k] = remapped
					continue
				}
			}
			if s, ok := val.(string); ok {
				if m := archiveResourceURLRe.FindStringSubmatch(s); len(m) == 2 {
					if newID, mapped := oldResIDToNew[m[1]]; mapped {
						out[k] = "/api/resources/" + newID + "/file"
						continue
					}
				}
			}
			out[k] = remapArchiveTree(val, keyToResID, oldResIDToNew)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = remapArchiveTree(item, keyToResID, oldResIDToNew)
		}
		return out
	default:
		return node
	}
}

// ImportProjectArchive reads an infinite-canvas v4 ZIP archive, stores its
// media files through sink with SHA-256 deduplication, remaps all resource
// references, assigns fresh canvas IDs, and returns persistable documents.
func ImportProjectArchive(ctx context.Context, r io.ReaderAt, size int64, sink ArchiveImportSink, opts ArchiveImportOptions) (*ImportedProjectArchive, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if opts.MaxManifestBytes <= 0 {
		opts.MaxManifestBytes = DefaultMaxArchiveManifestBytes
	}
	if opts.MaxSingleFileBytes <= 0 {
		opts.MaxSingleFileBytes = DefaultMaxArchiveSingleFileBytes
	}
	if opts.MaxTotalMediaBytes <= 0 {
		opts.MaxTotalMediaBytes = DefaultMaxArchiveTotalMediaBytes
	}
	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, fmt.Errorf("工程包格式无效或已损坏: %w", err)
	}
	entries := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		norm, err := confinedZipEntryName(f.Name)
		if err != nil {
			return nil, err
		}
		if f.FileInfo().IsDir() {
			continue
		}
		entries[norm] = f
	}
	manifestFile, ok := entries["projects.json"]
	if !ok {
		return nil, fmt.Errorf("工程包缺少 projects.json")
	}
	manifestBytes, err := readZipEntryLimited(manifestFile, opts.MaxManifestBytes)
	if err != nil {
		return nil, err
	}
	var manifest archiveManifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		return nil, fmt.Errorf("解析 projects.json 失败: %w", err)
	}
	if manifest.App != "" && manifest.App != "infinite-canvas" {
		return nil, fmt.Errorf("不支持的工程包格式: %s", manifest.App)
	}
	if len(manifest.Projects) == 0 {
		return nil, fmt.Errorf("工程包内没有可导入的画布")
	}

	result := &ImportedProjectArchive{
		Projects: make([]ImportedProjectSummary, 0, len(manifest.Projects)),
	}
	seenRes := map[string]bool{}
	var totalBytes int64
	nowISO := time.Now().UTC().Format(time.RFC3339)

	for _, entry := range manifest.Projects {
		if entry.Project == nil {
			continue
		}
		keyToResID := map[string]string{}
		oldResIDToNew := map[string]string{}
		for _, fe := range entry.Files {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			normPath, err := confinedZipEntryName(fe.Path)
			if err != nil {
				return nil, err
			}
			zf, exists := entries[normPath]
			if !exists {
				result.SkippedFiles = append(result.SkippedFiles, normPath)
				continue
			}
			remainingTotal := opts.MaxTotalMediaBytes - totalBytes
			if remainingTotal <= 0 {
				return nil, fmt.Errorf("工程包解压媒体总大小超出上限")
			}
			entryLimit := opts.MaxSingleFileBytes
			if remainingTotal < entryLimit {
				entryLimit = remainingTotal
			}
			if fe.Bytes > entryLimit {
				if fe.Bytes > opts.MaxSingleFileBytes {
					return nil, fmt.Errorf("工程包媒体文件超过单文件上限: %s", normPath)
				}
				return nil, fmt.Errorf("工程包解压媒体总大小超出上限")
			}
			rawBytes, err := readZipEntryLimited(zf, entryLimit)
			if err != nil {
				return nil, err
			}
			totalBytes += int64(len(rawBytes))
			if totalBytes > opts.MaxTotalMediaBytes {
				return nil, fmt.Errorf("工程包解压媒体总大小超出上限")
			}
			mimeType := strings.TrimSpace(fe.MimeType)
			if mimeType == "" {
				if byExt := mime.TypeByExtension(path.Ext(normPath)); byExt != "" {
					mimeType = byExt
				} else {
					mimeType = http.DetectContentType(rawBytes)
				}
			}
			kind := archiveMediaKind(mimeType, normPath)
			sum := sha256.Sum256(rawBytes)
			uploadKey := "canvas-archive:sha256:" + hex.EncodeToString(sum[:])
			fileName := path.Base(normPath)
			if sink == nil {
				return nil, fmt.Errorf("当前工作区缺少媒体导入存储服务")
			}
			newResID, err := sink.StoreArchiveMedia(ctx, kind, fileName, mimeType, uploadKey, bytes.NewReader(rawBytes), int64(len(rawBytes)))
			if err != nil {
				return nil, err
			}
			keyToResID[fe.StorageKey] = newResID
			if strings.HasPrefix(fe.StorageKey, "resource:") {
				oldID := strings.TrimPrefix(fe.StorageKey, "resource:")
				if oldID != "" {
					oldResIDToNew[oldID] = newResID
				}
			}
			if !seenRes[newResID] {
				seenRes[newResID] = true
				result.ResourceIDs = append(result.ResourceIDs, newResID)
			}
		}

		remapped, _ := remapArchiveTree(entry.Project, keyToResID, oldResIDToNew).(map[string]any)
		if remapped == nil {
			return nil, fmt.Errorf("工程文档结构无效")
		}
		newID := newImportedCanvasID()
		remapped["id"] = newID
		remapped["revision"] = 0
		remapped["createdAt"] = nowISO
		remapped["updatedAt"] = nowISO
		delete(remapped, "remoteContentHash")
		delete(remapped, "folderId")
		delete(remapped, "projectId")
		if len(manifest.Projects) == 1 && strings.TrimSpace(opts.TitleOverride) != "" {
			remapped["title"] = strings.TrimSpace(opts.TitleOverride)
		}
		title, _ := remapped["title"].(string)
		if strings.TrimSpace(title) == "" {
			title = "导入画布"
			remapped["title"] = title
		}
		if p := strings.TrimSpace(opts.ProjectID); p != "" {
			remapped["projectId"] = p
		}
		if f := strings.TrimSpace(opts.FolderID); f != "" {
			remapped["folderId"] = f
		}
		docBytes, err := json.Marshal(remapped)
		if err != nil {
			return nil, err
		}
		nodes, _ := remapped["nodes"].([]any)
		conns, _ := remapped["connections"].([]any)
		result.Projects = append(result.Projects, ImportedProjectSummary{
			CanvasID:        newID,
			Title:           title,
			NodeCount:       len(nodes),
			ConnectionCount: len(conns),
			Document:        docBytes,
		})
	}
	if len(result.Projects) == 0 {
		return nil, fmt.Errorf("工程包内没有有效画布")
	}
	return result, nil
}

// ImportProjectArchiveFromPath opens a local ZIP archive file path and runs ImportProjectArchive.
func ImportProjectArchiveFromPath(ctx context.Context, filePath string, sink ArchiveImportSink, opts ArchiveImportOptions) (*ImportedProjectArchive, error) {
	cleaned := strings.TrimSpace(filePath)
	if !filepath.IsAbs(cleaned) {
		return nil, fmt.Errorf("工程包路径必须为绝对路径")
	}
	linfo, err := os.Lstat(cleaned)
	if err != nil {
		return nil, fmt.Errorf("无法读取工程包文件: %w", err)
	}
	if !linfo.Mode().IsRegular() || linfo.Size() <= 0 {
		return nil, fmt.Errorf("工程包文件必须是有效的非空常规文件")
	}
	maxZipBytes := opts.MaxTotalMediaBytes
	if maxZipBytes <= 0 {
		maxZipBytes = DefaultMaxArchiveTotalMediaBytes
	}
	if linfo.Size() > maxZipBytes {
		return nil, fmt.Errorf("工程包文件超过大小上限")
	}
	f, err := os.Open(cleaned)
	if err != nil {
		return nil, fmt.Errorf("无法读取工程包文件: %w", err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxZipBytes {
		return nil, fmt.Errorf("工程包文件无效、为空或超过大小上限")
	}
	return ImportProjectArchive(ctx, f, info.Size(), sink, opts)
}
