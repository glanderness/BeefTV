package editing

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// DraftAppKind identifies supported desktop draft editors.
type DraftAppKind string

const (
	DraftAppJianying DraftAppKind = "jianying"
	DraftAppCapCut   DraftAppKind = "capcut"
)

// DraftTargetInfo describes a detected desktop editing app and its draft directory.
type DraftTargetInfo struct {
	App          DraftAppKind `json:"app"`
	Label        string       `json:"label"`
	Installed    bool         `json:"installed"`
	DraftRoot    string       `json:"draftRoot,omitempty"`
	DraftRootOK  bool         `json:"draftRootOk"`
	DefaultFound bool         `json:"defaultFound"`
}

func NormalizeDraftAppKind(raw string) (DraftAppKind, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "jianying", "jianyingpro", "jianying-pro", "剪映", "剪映专业版":
		return DraftAppJianying, nil
	case "capcut":
		return DraftAppCapCut, nil
	default:
		return "", fmt.Errorf("不支持的草稿目标：%s（仅支持 jianying 或 capcut）", strings.TrimSpace(raw))
	}
}

func DraftAppLabel(kind DraftAppKind) string {
	if kind == DraftAppCapCut {
		return "CapCut"
	}
	return "剪映专业版"
}

// ParseGlobalSettingDraftPath parses Qt-style INI lines like currentCustomDraftPath=...
// from JianyingPro / CapCut Config/globalSetting.
func ParseGlobalSettingDraftPath(content string) string {
	for _, rawLine := range strings.Split(content, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") || strings.HasPrefix(line, "[") {
			continue
		}
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if strings.TrimSpace(key) != "currentCustomDraftPath" {
			continue
		}
		unescaped := unescapeQtSettingValue(strings.TrimSpace(val))
		if unescaped != "" {
			return filepath.Clean(unescaped)
		}
	}
	return ""
}

func unescapeQtSettingValue(v string) string {
	if len(v) >= 2 && ((v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'')) {
		v = v[1 : len(v)-1]
	}
	var b strings.Builder
	b.Grow(len(v))
	for i := 0; i < len(v); i++ {
		if v[i] == '\\' && i+1 < len(v) {
			next := v[i+1]
			switch next {
			case '\\':
				b.WriteByte('\\')
				i++
			case 'x':
				if i+5 < len(v) {
					if code, err := strconv.ParseUint(v[i+2:i+6], 16, 32); err == nil {
						b.WriteRune(rune(code))
						i += 5
						continue
					}
				}
				if i+3 < len(v) {
					if code, err := strconv.ParseUint(v[i+2:i+4], 16, 32); err == nil {
						b.WriteRune(rune(code))
						i += 3
						continue
					}
				}
				b.WriteByte(v[i])
			default:
				b.WriteByte(next)
				i++
			}
			continue
		}
		b.WriteByte(v[i])
	}
	return strings.TrimSpace(b.String())
}

func candidateDraftRootDirs(kind DraftAppKind) (roots []string, settingsFiles []string, appPaths []string) {
	home, _ := os.UserHomeDir()
	localAppData := os.Getenv("LOCALAPPDATA")
	appDirName := "JianyingPro"
	macAppBundles := []string{"/Applications/VideoFusion-macOS.app", "/Applications/JianyingPro.app"}
	if kind == DraftAppCapCut {
		appDirName = "CapCut"
		macAppBundles = []string{"/Applications/CapCut.app"}
	}
	if runtime.GOOS == "darwin" && home != "" {
		base := filepath.Join(home, "Movies", appDirName, "User Data")
		roots = append(roots, filepath.Join(base, "Projects", "com.lveditor.draft"))
		settingsFiles = append(settingsFiles, filepath.Join(base, "Config", "globalSetting"))
		appPaths = append(appPaths, macAppBundles...)
		return roots, settingsFiles, appPaths
	}
	if runtime.GOOS == "windows" && localAppData != "" {
		base := filepath.Join(localAppData, appDirName, "User Data")
		roots = append(roots, filepath.Join(base, "Projects", "com.lveditor.draft"))
		settingsFiles = append(settingsFiles, filepath.Join(base, "Config", "globalSetting"))
		appPaths = append(appPaths,
			filepath.Join(localAppData, appDirName, "Apps", appDirName+".exe"),
			filepath.Join(localAppData, appDirName, appDirName+".exe"),
		)
		return roots, settingsFiles, appPaths
	}
	if home != "" {
		base := filepath.Join(home, "Movies", appDirName, "User Data")
		roots = append(roots, filepath.Join(base, "Projects", "com.lveditor.draft"))
		settingsFiles = append(settingsFiles, filepath.Join(base, "Config", "globalSetting"))
	}
	return roots, settingsFiles, appPaths
}

// DetectDraftTarget checks whether Jianying Pro or CapCut is installed and locates its draft root.
func DetectDraftTarget(kind DraftAppKind) DraftTargetInfo {
	info := DraftTargetInfo{
		App:   kind,
		Label: DraftAppLabel(kind),
	}
	roots, settingsFiles, appPaths := candidateDraftRootDirs(kind)
	for _, p := range appPaths {
		if _, err := os.Stat(p); err == nil {
			info.Installed = true
			break
		}
	}
	for _, sf := range settingsFiles {
		raw, err := os.ReadFile(sf)
		if err != nil {
			continue
		}
		if custom := ParseGlobalSettingDraftPath(string(raw)); custom != "" {
			if st, err := os.Stat(custom); err == nil && st.IsDir() {
				info.DraftRoot = custom
				info.DraftRootOK = true
				info.DefaultFound = true
				return info
			}
		}
	}
	for _, root := range roots {
		if st, err := os.Stat(root); err == nil && st.IsDir() {
			info.DraftRoot = root
			info.DraftRootOK = true
			info.DefaultFound = true
			return info
		}
	}
	if len(roots) > 0 {
		info.DraftRoot = roots[0]
	}
	return info
}

// DetectAllDraftTargets returns detection status for both Jianying Pro and CapCut.
func DetectAllDraftTargets() []DraftTargetInfo {
	return []DraftTargetInfo{
		DetectDraftTarget(DraftAppJianying),
		DetectDraftTarget(DraftAppCapCut),
	}
}

// ValidateSafeDraftRoot ensures the caller-provided or detected draft root is an absolute,
// canonicalized path without traversal segments, UNC/device prefixes, or symlinks.
func ValidateSafeDraftRoot(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("未指定草稿目录")
	}
	if strings.HasPrefix(trimmed, `\\`) || strings.HasPrefix(trimmed, "//") {
		return "", fmt.Errorf("不支持网络共享或设备路径作为草稿目录")
	}
	if strings.HasPrefix(trimmed, `\\.\`) || strings.HasPrefix(trimmed, `\\?\`) {
		return "", fmt.Errorf("不支持系统设备路径作为草稿目录")
	}
	for _, part := range strings.FieldsFunc(trimmed, func(r rune) bool { return r == '/' || r == '\\' }) {
		if part == ".." {
			return "", fmt.Errorf("草稿目录不能包含上级路径跳转")
		}
	}
	cleaned := filepath.Clean(trimmed)
	if !filepath.IsAbs(cleaned) {
		return "", fmt.Errorf("草稿目录必须是绝对路径")
	}
	// Reject explicit symlinks on the target or any existing parent segment and canonicalize the deepest existing ancestor.
	cur := cleaned
	var missing []string
	for {
		info, err := os.Lstat(cur)
		if err == nil {
			if info.Mode()&os.ModeSymlink != 0 {
				return "", fmt.Errorf("草稿目录不能指向符号链接")
			}
			resolved, evalErr := filepath.EvalSymlinks(cur)
			if evalErr != nil {
				return "", fmt.Errorf("无法解析草稿目录真实路径: %w", evalErr)
			}
			for i := len(missing) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, missing[i])
			}
			return resolved, nil
		}
		if !os.IsNotExist(err) {
			return "", fmt.Errorf("无法访问草稿目录: %w", err)
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return cleaned, nil
		}
		missing = append(missing, filepath.Base(cur))
		cur = parent
	}
}

// ValidateUserHomeDraftRoot validates that a caller-supplied custom draft root resolves
// strictly within the current user's home directory.
func ValidateUserHomeDraftRoot(raw string) (string, error) {
	safeRoot, err := ValidateSafeDraftRoot(raw)
	if err != nil {
		return "", err
	}
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return "", fmt.Errorf("无法确定当前用户主目录")
	}
	realHome, err := filepath.EvalSymlinks(home)
	if err != nil {
		realHome = filepath.Clean(home)
	}
	rel, err := filepath.Rel(realHome, safeRoot)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("自定义草稿目录必须位于当前用户主目录内")
	}
	return safeRoot, nil
}

// SanitizeDraftFolderTitle cleans a user project title for safe cross-platform directory creation.
func SanitizeDraftFolderTitle(title string) string {
	s := strings.TrimSpace(title)
	if s == "" {
		s = "BeefTV-草稿"
	}
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|', '\r', '\n', '\t':
			b.WriteByte('_')
		default:
			if r >= 32 {
				b.WriteRune(r)
			}
		}
	}
	out := strings.Trim(strings.TrimSpace(b.String()), ".")
	if out == "" {
		out = "BeefTV-草稿"
	}
	runes := []rune(out)
	if len(runes) > 48 {
		out = string(runes[:48])
	}
	return out
}
