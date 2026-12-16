package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	pickedFileTokenTTL  = 5 * time.Minute
	maxPickedFileTokens = 256
)

type DesktopFilePickerOptions struct {
	Title    string `json:"title,omitempty"`
	Accept   string `json:"accept,omitempty"`
	Multiple bool   `json:"multiple,omitempty"`
}

type DesktopPickedFile struct {
	Token        string `json:"token"`
	Name         string `json:"name"`
	MimeType     string `json:"mimeType"`
	Size         int64  `json:"size"`
	LastModified int64  `json:"lastModified"`
}

type DesktopPickedFilesResult struct {
	Cancelled bool                `json:"cancelled"`
	Files     []DesktopPickedFile `json:"files,omitempty"`
}

type pickedFileGrant struct {
	path      string
	name      string
	mimeType  string
	expiresAt time.Time
}

var (
	pickerExtPattern   = regexp.MustCompile(`^\.[a-z0-9]{1,16}$`)
	pickerTokenPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// PickLocalFiles opens the host OS file dialog instead of WebView2's built-in
// `<input type="file">` picker, issuing short-lived local asset tokens so the
// renderer can stream selected files back into a DOM `File` without large IPC
// base64 payloads.
func (a *DesktopApp) PickLocalFiles(options DesktopFilePickerOptions) (DesktopPickedFilesResult, error) {
	ctx, err := a.dialogContext()
	if err != nil {
		return DesktopPickedFilesResult{}, err
	}
	if !a.filePickerMu.TryLock() {
		return DesktopPickedFilesResult{Cancelled: true}, nil
	}
	defer a.filePickerMu.Unlock()

	dialogOptions := a.buildNativeFilePickerDialogOptions(options)
	paths, err := a.promptPickFiles(ctx, dialogOptions, options.Multiple)
	if err != nil {
		return DesktopPickedFilesResult{}, err
	}
	if err := ctx.Err(); err != nil {
		return DesktopPickedFilesResult{}, errors.New("应用已关闭，无法选择文件")
	}

	cleanedPaths := make([]string, 0, len(paths))
	for _, raw := range paths {
		if trimmed := strings.TrimSpace(raw); trimmed != "" {
			cleanedPaths = append(cleanedPaths, trimmed)
		}
	}
	if len(cleanedPaths) == 0 {
		return DesktopPickedFilesResult{Cancelled: true}, nil
	}

	picked := make([]DesktopPickedFile, 0, len(cleanedPaths))
	for _, filePath := range cleanedPaths {
		info, statErr := os.Stat(filePath)
		if statErr != nil {
			return DesktopPickedFilesResult{}, statErr
		}
		if !info.Mode().IsRegular() {
			return DesktopPickedFilesResult{}, errors.New("所选路径不是有效文件")
		}
		mimeType := detectPickedFileMimeType(filePath)
		name := filepath.Base(filePath)
		token, grantErr := a.registerPickedFileGrant(pickedFileGrant{
			path:     filePath,
			name:     name,
			mimeType: mimeType,
		})
		if grantErr != nil {
			return DesktopPickedFilesResult{}, grantErr
		}
		picked = append(picked, DesktopPickedFile{
			Token:        token,
			Name:         name,
			MimeType:     mimeType,
			Size:         info.Size(),
			LastModified: info.ModTime().UnixMilli(),
		})
	}
	return DesktopPickedFilesResult{
		Cancelled: false,
		Files:     picked,
	}, nil
}

func (a *DesktopApp) buildNativeFilePickerDialogOptions(options DesktopFilePickerOptions) wailsruntime.OpenDialogOptions {
	title := strings.TrimSpace(options.Title)
	if title == "" {
		title = "选择文件"
	}
	dialogOptions := wailsruntime.OpenDialogOptions{
		Title:   title,
		Filters: buildFilePickerFilters(options.Accept),
	}
	if defaultDir := strings.TrimSpace(a.defaultModelImportDir()); defaultDir != "" {
		dialogOptions.DefaultDirectory = defaultDir
	}
	return dialogOptions
}

func (a *DesktopApp) promptPickFiles(ctx context.Context, options wailsruntime.OpenDialogOptions, multiple bool) ([]string, error) {
	a.mu.RLock()
	chooseMulti := a.chooseOpenFiles
	chooseSingle := a.chooseOpenFile
	a.mu.RUnlock()

	if multiple {
		if chooseMulti != nil {
			return chooseMulti(ctx, options)
		}
		return wailsruntime.OpenMultipleFilesDialog(ctx, options)
	}
	var chosen string
	var err error
	if chooseSingle != nil {
		chosen, err = chooseSingle(ctx, options)
	} else {
		chosen, err = wailsruntime.OpenFileDialog(ctx, options)
	}
	if err != nil || strings.TrimSpace(chosen) == "" {
		return nil, err
	}
	return []string{chosen}, nil
}

func (a *DesktopApp) registerPickedFileGrant(grant pickedFileGrant) (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	token := hex.EncodeToString(raw[:])
	now := a.pickedNow()
	grant.expiresAt = now.Add(pickedFileTokenTTL)

	a.pickedFilesMu.Lock()
	defer a.pickedFilesMu.Unlock()
	if a.pickedFileTokens == nil {
		a.pickedFileTokens = make(map[string]pickedFileGrant)
	}
	a.prunePickedFileTokensLocked(now)
	for len(a.pickedFileTokens) >= maxPickedFileTokens {
		evictOldestPickedTokenLocked(a.pickedFileTokens)
	}
	a.pickedFileTokens[token] = grant
	return token, nil
}

func (a *DesktopApp) servePickedFile(w http.ResponseWriter, r *http.Request, rawToken string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	token := strings.TrimSpace(rawToken)
	if !pickerTokenPattern.MatchString(token) {
		http.NotFound(w, r)
		return
	}
	consumeOnRead := r.Method == http.MethodGet && strings.TrimSpace(r.Header.Get("Range")) == ""

	a.pickedFilesMu.Lock()
	now := a.pickedNow()
	a.prunePickedFileTokensLocked(now)
	grant, ok := a.pickedFileTokens[token]
	if ok && consumeOnRead {
		delete(a.pickedFileTokens, token)
	}
	a.pickedFilesMu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}

	file, err := os.Open(grant.path)
	if err != nil {
		a.deletePickedFileToken(token)
		http.NotFound(w, r)
		return
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		a.deletePickedFileToken(token)
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if grant.mimeType != "" {
		w.Header().Set("Content-Type", grant.mimeType)
	}
	http.ServeContent(w, r, grant.name, info.ModTime(), file)
}

func (a *DesktopApp) deletePickedFileToken(token string) {
	a.pickedFilesMu.Lock()
	delete(a.pickedFileTokens, token)
	a.pickedFilesMu.Unlock()
}

func (a *DesktopApp) clearPickedFileTokens() {
	a.pickedFilesMu.Lock()
	a.pickedFileTokens = nil
	a.pickedFilesMu.Unlock()
}

func (a *DesktopApp) pickedNow() time.Time {
	a.mu.RLock()
	nowFn := a.pickedFileNow
	a.mu.RUnlock()
	if nowFn != nil {
		return nowFn()
	}
	return time.Now()
}

func (a *DesktopApp) prunePickedFileTokensLocked(now time.Time) {
	for token, grant := range a.pickedFileTokens {
		if !now.Before(grant.expiresAt) {
			delete(a.pickedFileTokens, token)
		}
	}
}

func evictOldestPickedTokenLocked(tokens map[string]pickedFileGrant) {
	var oldestToken string
	var oldestTime time.Time
	for token, grant := range tokens {
		if oldestToken == "" || grant.expiresAt.Before(oldestTime) {
			oldestToken = token
			oldestTime = grant.expiresAt
		}
	}
	if oldestToken != "" {
		delete(tokens, oldestToken)
	}
}

var pickerMimeExtensionMap = map[string][]string{
	"image/*": {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".svg", ".heic", ".heif"},
	"video/*": {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpeg", ".mpg"},
	"audio/*": {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus", ".webm"},
	"image/png":   {".png"},
	"image/jpeg":  {".jpg", ".jpeg"},
	"image/webp":  {".webp"},
	"image/gif":   {".gif"},
	"image/bmp":   {".bmp"},
	"image/avif":  {".avif"},
	"image/svg+xml": {".svg"},
	"image/tiff":  {".tif", ".tiff"},
	"video/mp4":       {".mp4"},
	"video/quicktime": {".mov"},
	"video/webm":      {".webm"},
	"audio/mpeg":      {".mp3"},
	"audio/mp3":       {".mp3"},
	"audio/wav":       {".wav"},
	"audio/x-wav":     {".wav"},
	"audio/wave":      {".wav"},
	"audio/mp4":       {".m4a"},
	"audio/x-m4a":     {".m4a"},
	"audio/ogg":       {".ogg"},
	"audio/flac":      {".flac"},
	"text/plain":      {".txt"},
	"text/markdown":   {".md", ".markdown"},
	"text/csv":        {".csv"},
	"application/zip": {".zip"},
	"application/x-zip-compressed": {".zip"},
	"application/json": {".json"},
	"application/pdf":  {".pdf"},
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": {".docx"},
	"model/gltf-binary": {".glb"},
	"model/gltf+json":   {".gltf"},
}

func buildFilePickerFilters(accept string) []wailsruntime.FileFilter {
	var patterns []string
	seen := make(map[string]struct{})
	addExt := func(ext string) {
		normalized := strings.ToLower(strings.TrimSpace(ext))
		if !pickerExtPattern.MatchString(normalized) {
			return
		}
		pat := "*" + normalized
		if _, exists := seen[pat]; exists {
			return
		}
		seen[pat] = struct{}{}
		patterns = append(patterns, pat)
	}

	for _, rawToken := range strings.Split(accept, ",") {
		token := strings.ToLower(strings.TrimSpace(rawToken))
		if token == "" || token == "*/*" {
			continue
		}
		if mapped, ok := pickerMimeExtensionMap[token]; ok {
			for _, ext := range mapped {
				addExt(ext)
			}
			continue
		}
		if pickerExtPattern.MatchString(token) {
			addExt(token)
		}
	}

	allFiles := wailsruntime.FileFilter{
		DisplayName: "所有文件 (*.*)",
		Pattern:     "*.*",
	}
	if len(patterns) == 0 {
		return []wailsruntime.FileFilter{allFiles}
	}
	joined := strings.Join(patterns, ";")
	display := "支持的文件 (" + joined + ")"
	if len(patterns) > 6 {
		display = "支持的文件 (" + strings.Join(patterns[:6], ";") + ";...)"
	}
	return []wailsruntime.FileFilter{
		{
			DisplayName: display,
			Pattern:     joined,
		},
		allFiles,
	}
}

var pickedExtraMimeTypes = map[string]string{
	".avif":     "image/avif",
	".webp":     "image/webp",
	".heic":     "image/heic",
	".heif":     "image/heif",
	".mkv":      "video/x-matroska",
	".m4v":      "video/x-m4v",
	".mov":      "video/quicktime",
	".mp4":      "video/mp4",
	".m4a":      "audio/mp4",
	".flac":     "audio/flac",
	".opus":     "audio/opus",
	".md":       "text/markdown",
	".markdown": "text/markdown",
	".glb":      "model/gltf-binary",
	".gltf":     "model/gltf+json",
}

func detectPickedFileMimeType(filePath string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	if mimeType := mime.TypeByExtension(ext); mimeType != "" {
		if semi := strings.IndexByte(mimeType, ';'); semi >= 0 {
			mimeType = strings.TrimSpace(mimeType[:semi])
		}
		if mimeType != "" {
			return mimeType
		}
	}
	if mimeType, ok := pickedExtraMimeTypes[ext]; ok {
		return mimeType
	}
	file, err := os.Open(filePath)
	if err == nil {
		defer file.Close()
		var buf [512]byte
		n, readErr := file.Read(buf[:])
		if n > 0 && (readErr == nil || errors.Is(readErr, io.EOF)) {
			return http.DetectContentType(buf[:n])
		}
	}
	return "application/octet-stream"
}
