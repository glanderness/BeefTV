package operations

import (
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/timelinesources"

	"gorm.io/gorm"
)

// TimelineDraftResourceOpener opens an owned resource stream for copying into a desktop editing draft.
type TimelineDraftResourceOpener interface {
	Open(userID string, id string) (*model.Resource, io.ReadCloser, error)
}

type timelineDraftCanvasReader interface {
	UserCanvasProject(userID string, id string) (json.RawMessage, error)
}

type draftOwnedResourceAdapter struct {
	repo      *repository.Repository
	canvasSvc *canvas.Service
}

func (a draftOwnedResourceAdapter) OwnedReadyResource(userID, resourceID string) (*model.Resource, error) {
	return OwnedReadyResourceWithCanvas(a.repo, a.canvasSvc, userID, resourceID)
}

func resolveDraftMaterialExt(resource *model.Resource, fallbackKind string) string {
	if resource != nil {
		if ext := filepath.Ext(strings.TrimSpace(resource.ObjectKey)); ext != "" && len(ext) <= 10 {
			return ext
		}
		mime := strings.ToLower(strings.TrimSpace(resource.MimeType))
		switch {
		case strings.Contains(mime, "png"):
			return ".png"
		case strings.Contains(mime, "jpeg"), strings.Contains(mime, "jpg"):
			return ".jpg"
		case strings.Contains(mime, "webp"):
			return ".webp"
		case strings.Contains(mime, "wav"):
			return ".wav"
		case strings.Contains(mime, "mpeg"), strings.Contains(mime, "mp3"):
			return ".mp3"
		case strings.Contains(mime, "mp4"):
			if fallbackKind == editing.KindAudio {
				return ".m4a"
			}
			return ".mp4"
		case strings.Contains(mime, "quicktime"), strings.Contains(mime, "mov"):
			return ".mov"
		}
	}
	switch fallbackKind {
	case editing.KindImage:
		return ".png"
	case editing.KindAudio:
		return ".mp3"
	default:
		return ".mp4"
	}
}

func registerCanvasTimelineDraftOps(r *Registry) {
	r.Register(Op{
		ID:              "canvas.timeline.draft_targets",
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplaySafe:      true,
		NoTurnCanvas:    true,
		Scope:           ScopeWorkspaceRead,
		Summary:         "检测本机已安装的剪映专业版与 CapCut 及默认草稿根目录（桌面端可用）",
		Params:          json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{}}`),
		Handler:         opCanvasTimelineDraftTargets,
	})
	r.Register(Op{
		ID:              "canvas.timeline.export_draft",
		AssistantCanvas: true,
		ReplaySafe:      false,
		NoTurnCanvas:    true,
		Scope:           ScopeCanvas,
		Summary:         "将画布时间线导出为剪映专业版或 CapCut 桌面端默认草稿目录下的可打开草稿文件夹（拷贝素材，保留片段顺序、裁切、变速、音频与字幕）",
		Params: json.RawMessage(`{
			"type": "object",
			"additionalProperties": false,
			"properties": {
				"canvasId": {"type": "string", "description": "画布 ID"},
				"app": {"type": "string", "enum": ["jianying", "capcut"], "description": "目标剪辑软件：jianying（剪映专业版）或 capcut"},
				"title": {"type": "string", "description": "可选草稿显示名称；省略时沿用画布标题"}
			},
			"required": ["canvasId", "app"]
		}`),
		Handler: opCanvasTimelineExportDraft,
	})
}

func opCanvasTimelineDraftTargets(_ *Context, _ json.RawMessage) (any, error) {
	return map[string]any{
		"targets":         editing.DetectAllDraftTargets(),
		"webModeDisabled": false,
	}, nil
}

func opCanvasTimelineExportDraft(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID string `json:"canvasId"`
		App      string `json:"app"`
		Title    string `json:"title"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	canvasID := strings.TrimSpace(args.CanvasID)
	if canvasID == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	appKind, err := editing.NormalizeDraftAppKind(args.App)
	if err != nil {
		return nil, InvalidArg("invalid_app", err.Error())
	}
	opener := ctx.DirectorResources
	if opener == nil {
		return nil, PreconditionFailed("resource_store_unavailable", "本地媒体读取服务尚未就绪", nil)
	}
	return exportCanvasTimelineDraftWithPorts(ctx.UserID, canvasID, appKind, "", args.Title, nil, ctx.Domain, ctx.Domain, opener)
}

// ExportCanvasTimelineDraftDirect is called by the HTTP handler to export either the supplied draft timeline or the saved canvas timeline.
func ExportCanvasTimelineDraftDirect(
	userID string,
	canvasID string,
	appKind editing.DraftAppKind,
	draftRoot string,
	title string,
	overrideTimeline *editing.Project,
	db *gorm.DB,
	canvasSvc *canvas.Service,
	resourceSvc TimelineDraftResourceOpener,
) (*editing.DraftExportResult, error) {
	if IsWebMode() {
		return nil, PermissionDenied("web_mode_disabled", "网页版不支持直接写入本机剪映 / CapCut 草稿目录")
	}
	if db == nil || canvasSvc == nil || resourceSvc == nil {
		return nil, PreconditionFailed("service_unavailable", "草稿导出服务尚未就绪", nil)
	}
	return exportCanvasTimelineDraftWithPorts(
		userID,
		canvasID,
		appKind,
		draftRoot,
		title,
		overrideTimeline,
		canvasSvc,
		draftOwnedResourceAdapter{repo: repository.New(db), canvasSvc: canvasSvc},
		resourceSvc,
	)
}

func exportCanvasTimelineDraftWithPorts(
	userID string,
	canvasID string,
	appKind editing.DraftAppKind,
	draftRoot string,
	title string,
	overrideTimeline *editing.Project,
	canvasReader timelineDraftCanvasReader,
	resMeta timelinesources.OwnedReadyResourceLookup,
	opener TimelineDraftResourceOpener,
) (*editing.DraftExportResult, error) {
	docRaw, err := canvasReader.UserCanvasProject(userID, canvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(docRaw, &doc); err != nil {
		return nil, AsError(err)
	}
	var project editing.Project
	if overrideTimeline != nil {
		project = *overrideTimeline
	} else {
		rawTimeline, ok := doc["timeline"].(map[string]any)
		if !ok {
			return nil, InvalidArg("empty_timeline", "当前画布没有可导出的时间线")
		}
		tlBytes, err := json.Marshal(rawTimeline)
		if err != nil || json.Unmarshal(tlBytes, &project) != nil {
			return nil, InvalidArg("invalid_timeline", "当前时间线数据无法解析")
		}
	}
	sources, err := timelinesources.Resolve(userID, doc, &project, timelinesources.Ports{
		Resources: resMeta,
	}, timelinesources.Options{
		RequireCanvasDocumentMembership: false,
		RequireAssetLink:                false,
	})
	if err != nil {
		return nil, mapTimelineSourceError(err)
	}
	plan, err := editing.Compile(project, sources, editing.Options{PreserveSubtitles: true})
	if err != nil {
		return nil, InvalidArg("invalid_timeline", err.Error())
	}
	if !plan.HasMedia() {
		return nil, InvalidArg("empty_timeline", "时间线里还没有可导出的视频、图片或音频片段")
	}

	targetRoot := strings.TrimSpace(draftRoot)
	if targetRoot == "" {
		detected := editing.DetectDraftTarget(appKind)
		if !detected.DraftRootOK || detected.DraftRoot == "" {
			return nil, PreconditionFailed("draft_root_not_found", fmt.Sprintf("未检测到%s默认草稿目录，请先打开一次软件或手动指定草稿目录", editing.DraftAppLabel(appKind)), nil)
		}
		targetRoot = detected.DraftRoot
	}
	safeRoot, err := editing.ValidateSafeDraftRoot(targetRoot)
	if err != nil {
		return nil, InvalidArg("invalid_draft_root", err.Error())
	}

	draftTitle := strings.TrimSpace(title)
	if draftTitle == "" {
		if t, _ := doc["title"].(string); strings.TrimSpace(t) != "" {
			draftTitle = strings.TrimSpace(t)
		} else {
			draftTitle = "BeefTV-草稿"
		}
	}
	sourceNames := collectDraftSourceNames(doc, project)
	resourceIDs := collectDraftResourceIDs(project)
	sourceKind := map[string]string{}
	for _, seg := range plan.Segments {
		if seg.SourceID != "" && seg.Kind != editing.KindGap {
			sourceKind[seg.SourceID] = seg.Kind
		}
	}
	for _, clip := range plan.Audio {
		if clip.SourceID != "" {
			if _, exists := sourceKind[clip.SourceID]; !exists {
				sourceKind[clip.SourceID] = editing.KindAudio
			}
		}
	}

	sourceMeta := make(map[string]editing.SourceMeta, len(sources))
	for _, sm := range sources {
		if sm.ID != "" {
			sourceMeta[sm.ID] = sm
		}
	}
	res, err := editing.ExportDesktopDraft(editing.DraftExportRequest{
		App:         appKind,
		DraftRoot:   safeRoot,
		Title:       draftTitle,
		Plan:        *plan,
		SourceNames: sourceNames,
		SourceMeta:  sourceMeta,
		Open: func(sourceID string) (string, io.ReadCloser, error) {
			resID := sourceID
			if mapped := strings.TrimSpace(resourceIDs[sourceID]); mapped != "" {
				resID = mapped
			}
			resource, rc, openErr := opener.Open(userID, resID)
			if openErr != nil {
				return "", nil, openErr
			}
			return resolveDraftMaterialExt(resource, sourceKind[sourceID]), rc, nil
		},
	})
	if err != nil {
		return nil, InvalidArg("draft_export_failed", err.Error())
	}
	return res, nil
}

func collectDraftResourceIDs(project editing.Project) map[string]string {
	out := map[string]string{}
	for _, clip := range project.Clips {
		resID := ""
		if id, ok := editing.MediaResourceID(clip); ok {
			resID = id
		}
		if resID == "" && clip.DirectMedia != nil {
			resID = strings.TrimSpace(clip.DirectMedia.ID)
		}
		if resID == "" {
			continue
		}
		if clip.NodeID != "" {
			out[clip.NodeID] = resID
		}
		out[resID] = resID
		out["resource:"+resID] = resID
		if clip.DirectMedia != nil && strings.TrimSpace(clip.DirectMedia.ID) != "" {
			out[strings.TrimSpace(clip.DirectMedia.ID)] = resID
		}
	}
	return out
}

func collectDraftSourceNames(doc map[string]any, project editing.Project) map[string]string {
	titleByNode := map[string]string{}
	for _, raw := range canvasNodes(doc) {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		id, _ := m["id"].(string)
		title, _ := m["title"].(string)
		if id != "" && strings.TrimSpace(title) != "" {
			titleByNode[id] = strings.TrimSpace(title)
		}
	}
	names := map[string]string{}
	for _, clip := range project.Clips {
		label := strings.TrimSpace(clip.Title)
		if label == "" {
			label = titleByNode[clip.NodeID]
		}
		if label == "" {
			continue
		}
		if clip.NodeID != "" {
			names[clip.NodeID] = label
		}
		if clip.DirectMedia != nil {
			if srcID := strings.TrimSpace(clip.DirectMedia.ID); srcID != "" {
				names[srcID] = label
			}
		}
	}
	return names
}
