package operations

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// ProjectArchiveEnv supplies the minimal workspace handles needed by canvas
// archive export/import and showcase catalog operations without bloating internal/app.
type ProjectArchiveEnv struct {
	BeefTV             *beeftv.Service
	Resources          *localasset.Service
	Repo               *repository.Repository
	DataDir            string
	GeneratedLimitMB   int64
	StoredLimitGB      int64
	DailyUploadLimitMB int64
}

type archiveSourcesAdapter struct {
	domain Domain
	env    ProjectArchiveEnv
	userID string
}

func (a archiveSourcesAdapter) OpenArchiveMedia(ctx context.Context, resourceID string) (canvas.ArchiveMedia, error) {
	if err := ctx.Err(); err != nil {
		return canvas.ArchiveMedia{}, err
	}
	res, err := a.domain.OwnedReadyResource(a.userID, resourceID)
	if err != nil {
		return canvas.ArchiveMedia{}, err
	}
	_, body, err := localasset.OpenOwnedResourceWithRepo(ctx, a.env.Resources, a.env.Repo, a.env.DataDir, a.userID, resourceID)
	if err != nil {
		return canvas.ArchiveMedia{}, err
	}
	return canvas.ArchiveMedia{Body: body, MimeType: res.MimeType, Bytes: res.Size}, nil
}

// ExportCanvasProjectWithEnv streams a canvas ZIP archive through localasset using env.
func ExportCanvasProjectWithEnv(ctx context.Context, domain Domain, env ProjectArchiveEnv, userID, operationID string, document json.RawMessage) (*model.Resource, error) {
	return localasset.ExportArchiveWithService(ctx, env.Resources, env.Repo, env.DataDir, userID, operationID,
		env.GeneratedLimitMB, env.StoredLimitGB, env.DailyUploadLimitMB,
		func(w io.Writer) error {
			if err := canvas.WriteProjectArchive(ctx, w, document, archiveSourcesAdapter{domain: domain, env: env, userID: userID}); err != nil {
				return PreconditionFailed("project_export_source_unavailable", err.Error(), nil)
			}
			return nil
		})
}

// ArchiveEnvProvider is implemented by *app.operationSession.
type ArchiveEnvProvider interface {
	ProjectArchiveEnv(ctx context.Context) (ProjectArchiveEnv, error)
}

// CanvasProjectImportRequest describes one of four mutually exclusive archive sources.
type CanvasProjectImportRequest struct {
	TemplateID string
	BundleURL  string
	ResourceID string
	FilePath   string
	Title      string
	ProjectID  string
	FolderID   string
}

// CanvasShowcaseCatalogProvider returns the official showcase catalog.
type CanvasShowcaseCatalogProvider interface {
	ShowcaseCatalog(ctx context.Context, refresh bool) beeftv.ShowcaseCatalogResult
}

// CanvasProjectImporter imports a portable infinite-canvas v4 ZIP archive into
// the user's workspace (uploading bundled media and remapping resource references).
type CanvasProjectImporter interface {
	ImportCanvasProjectArchive(ctx context.Context, userID, zipPath string, opts canvas.ArchiveImportOptions) (*canvas.ImportedProjectArchive, error)
	OpenArchiveResourceToTemp(ctx context.Context, userID, resourceID string) (tmpPath string, err error)
	DownloadShowcaseBundleToTemp(ctx context.Context, templateID, bundleURL string) (tmpPath string, resolvedTemplateID string, err error)
	UpsertUserCanvasProject(userID string, raw json.RawMessage) (canvas.UserDataSummary, error)
}

func registerCanvasProjectImportOps(r *Registry) {
	r.Register(Op{
		ID:              "canvas.showcase.catalog",
		Summary:         "查询官方精选案例与可导入同款画布模板目录",
		ReadOnly:        true,
		AssistantCanvas: true,
		Scope:           ScopeWorkspaceRead,
		Params:          json.RawMessage(`{"type":"object","properties":{"query":{"type":"string","description":"按标题、副标题、分类或工作流摘要筛选"},"category":{"type":"string","description":"按分类筛选"},"hasTemplate":{"type":"boolean","description":"为 true 时仅返回提供可导入同款画布包的案例"},"refresh":{"type":"boolean","description":"强制刷新线上目录缓存"}},"additionalProperties":false}`),
		Handler:         opCanvasShowcaseCatalog,
	})
	r.Register(Op{
		ID:           "canvas.project.import",
		Summary:      "导入同款案例或工程 ZIP 为新画布（支持 templateId、bundleUrl、resourceId 或桌面端本机 filePath，四选一；自动恢复素材并重写引用）",
		Scope:        ScopeCanvas,
		NoTurnCanvas: true,
		ReplaySafe:   true,
		Params:       json.RawMessage(`{"type":"object","properties":{"templateId":{"type":"string","description":"官方案例 ID 或 slug（来自 canvas.showcase.catalog）"},"bundleUrl":{"type":"string","description":"官方 cdn.beeftv.cn 或案例目录返回的同款画布 ZIP HTTPS 链接"},"resourceId":{"type":"string","description":"已上传到工作区的工程 ZIP 资源 ID（来自 POST /resources/uploads 或 canvas.project.export）"},"filePath":{"type":"string","description":"仅桌面端：本机工程 ZIP 绝对路径"},"title":{"type":"string","description":"可选：覆盖单画布导入后的标题"},"projectId":{"type":"string","description":"可选：归入指定项目 ID"},"folderId":{"type":"string","description":"可选：归入指定画布文件夹 ID"}},"additionalProperties":false}`),
		Handler:      opCanvasProjectImport,
	})
}

func opCanvasShowcaseCatalog(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		Query       string `json:"query"`
		Category    string `json:"category"`
		HasTemplate bool   `json:"hasTemplate"`
		Refresh     bool   `json:"refresh"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	var catalog beeftv.ShowcaseCatalogResult
	switch p := ctx.Domain.(type) {
	case CanvasShowcaseCatalogProvider:
		catalog = p.ShowcaseCatalog(ctx.Context, args.Refresh)
	case ArchiveEnvProvider:
		env, err := p.ProjectArchiveEnv(ctx.Context)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if env.BeefTV != nil {
			catalog = env.BeefTV.FetchShowcaseCatalog(ctx.Context, args.Refresh)
		} else {
			catalog = beeftv.ShowcaseCatalogResult{Source: "offline", Cases: []beeftv.ShowcaseCase{}}
		}
	default:
		return nil, Unsupported("showcase_catalog_unavailable", "当前工作区无法查询官方案例目录")
	}
	q := strings.ToLower(strings.TrimSpace(args.Query))
	cat := strings.ToLower(strings.TrimSpace(args.Category))
	items := make([]map[string]any, 0, len(catalog.Cases))
	for _, item := range catalog.Cases {
		if args.HasTemplate && strings.TrimSpace(item.TemplateBundleURL) == "" {
			continue
		}
		if cat != "" && strings.ToLower(strings.TrimSpace(item.Category)) != cat {
			continue
		}
		if q != "" {
			haystack := strings.ToLower(strings.Join([]string{item.ID, item.Slug, item.Title, item.Subtitle, item.Category, item.WorkflowSummary}, " "))
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		row := map[string]any{
			"id":                item.ID,
			"slug":              item.Slug,
			"title":             item.Title,
			"subtitle":          item.Subtitle,
			"category":          item.Category,
			"aspect":            item.Aspect,
			"durationLabel":     item.DurationLabel,
			"hasTemplate":       strings.TrimSpace(item.TemplateBundleURL) != "",
			"templateBundleUrl": item.TemplateBundleURL,
			"defaultImageModel": item.DefaultImageModel,
			"defaultVideoModel": item.DefaultVideoModel,
			"skillId":           item.SkillID,
		}
		if item.HasAudio != nil {
			row["hasAudio"] = *item.HasAudio
		}
		if len(item.FeaturedModels) > 0 {
			row["featuredModels"] = item.FeaturedModels
		}
		if strings.TrimSpace(item.WorkflowSummary) != "" {
			row["workflowSummary"] = item.WorkflowSummary
		}
		if len(item.ReplacementHints) > 0 {
			row["replacementHints"] = item.ReplacementHints
		}
		items = append(items, row)
	}
	return map[string]any{
		"source":     catalog.Source,
		"revision":   catalog.Revision,
		"categories": catalog.Categories,
		"count":      len(items),
		"cases":      items,
	}, nil
}

func opCanvasProjectImport(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		TemplateID string `json:"templateId"`
		BundleURL  string `json:"bundleUrl"`
		ResourceID string `json:"resourceId"`
		FilePath   string `json:"filePath"`
		Title      string `json:"title"`
		ProjectID  string `json:"projectId"`
		FolderID   string `json:"folderId"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	req := CanvasProjectImportRequest{
		TemplateID: strings.TrimSpace(args.TemplateID),
		BundleURL:  strings.TrimSpace(args.BundleURL),
		ResourceID: strings.TrimSpace(args.ResourceID),
		FilePath:   strings.TrimSpace(args.FilePath),
		Title:      strings.TrimSpace(args.Title),
		ProjectID:  strings.TrimSpace(args.ProjectID),
		FolderID:   strings.TrimSpace(args.FolderID),
	}
	provided := 0
	for _, v := range []string{req.TemplateID, req.BundleURL, req.ResourceID, req.FilePath} {
		if v != "" {
			provided++
		}
	}
	if provided != 1 {
		return nil, InvalidArg("invalid_params", "必须在 templateId、bundleUrl、resourceId、filePath 中且仅提供一项")
	}
	if req.FilePath != "" && IsWebMode() {
		return nil, Unsupported("local_file_unavailable", "云端模式不支持读取本机 filePath，请先上传工程 ZIP 后传 resourceId，或传 templateId / bundleUrl")
	}
	var zipPath, source, templateID, cleanupPath string
	var imported *canvas.ImportedProjectArchive
	var err error
	var saveCanvas func(userID string, raw json.RawMessage) (canvas.UserDataSummary, error)
	if importer, ok := ctx.Domain.(CanvasProjectImporter); ok {
		saveCanvas = importer.UpsertUserCanvasProject
		switch {
		case req.TemplateID != "":
			source = "templateId"
			zipPath, templateID, err = importer.DownloadShowcaseBundleToTemp(ctx.Context, req.TemplateID, "")
			cleanupPath = zipPath
		case req.BundleURL != "":
			source = "bundleUrl"
			zipPath, _, err = importer.DownloadShowcaseBundleToTemp(ctx.Context, "", req.BundleURL)
			cleanupPath = zipPath
		case req.ResourceID != "":
			source = "resourceId"
			zipPath, err = importer.OpenArchiveResourceToTemp(ctx.Context, ctx.UserID, req.ResourceID)
			cleanupPath = zipPath
		default:
			source = "filePath"
			zipPath = req.FilePath
		}
		if err != nil {
			return nil, mapDomainError(err)
		}
		if cleanupPath != "" {
			defer os.Remove(cleanupPath)
		}
		imported, err = importer.ImportCanvasProjectArchive(ctx.Context, ctx.UserID, zipPath, canvas.ArchiveImportOptions{
			TitleOverride: req.Title,
			ProjectID:     req.ProjectID,
			FolderID:      req.FolderID,
		})
	} else if envProv, ok := ctx.Domain.(ArchiveEnvProvider); ok {
		env, envErr := envProv.ProjectArchiveEnv(ctx.Context)
		if envErr != nil {
			return nil, mapDomainError(envErr)
		}
		switch {
		case req.TemplateID != "":
			source = "templateId"
			templateID = req.TemplateID
			var bundleURL string
			bundleURL, _, err = beeftv.ResolveShowcaseTemplateBundleURL(ctx.Context, req.TemplateID, env.BeefTV)
			if err == nil {
				zipPath, _, _, err = beeftv.DownloadShowcaseBundleToTemp(ctx.Context, bundleURL, env.BeefTV, beeftv.ShowcaseBundleMaxBytes)
				cleanupPath = zipPath
			}
		case req.BundleURL != "":
			source = "bundleUrl"
			zipPath, _, _, err = beeftv.DownloadShowcaseBundleToTemp(ctx.Context, req.BundleURL, env.BeefTV, beeftv.ShowcaseBundleMaxBytes)
			cleanupPath = zipPath
		case req.ResourceID != "":
			source = "resourceId"
			if _, err = ctx.Domain.OwnedReadyResource(ctx.UserID, req.ResourceID); err == nil {
				_, body, openErr := localasset.OpenOwnedResourceWithRepo(ctx.Context, env.Resources, env.Repo, env.DataDir, ctx.UserID, req.ResourceID)
				if openErr != nil {
					err = openErr
				} else {
					zipPath, _, err = localasset.CopyToTempFile(body, "beeftv-archive-import-*.zip", beeftv.ShowcaseBundleMaxBytes)
					_ = body.Close()
					cleanupPath = zipPath
				}
			}
		default:
			source = "filePath"
			zipPath = req.FilePath
		}
		if err != nil {
			return nil, mapDomainError(err)
		}
		if cleanupPath != "" {
			defer os.Remove(cleanupPath)
		}
		sink := localasset.ArchiveMediaSink{
			Svc: env.Resources, Repo: env.Repo, DataDir: env.DataDir, UserID: ctx.UserID,
			GeneratedLimitMB: env.GeneratedLimitMB, StoredLimitGB: env.StoredLimitGB, DailyUploadLimitMB: env.DailyUploadLimitMB,
		}
		imported, err = canvas.ImportProjectArchiveFromPath(ctx.Context, zipPath, sink, canvas.ArchiveImportOptions{
			TitleOverride: req.Title, ProjectID: req.ProjectID, FolderID: req.FolderID,
		})
		if upserter, ok := ctx.Domain.(interface{ UpsertUserCanvasProject(string, json.RawMessage) (canvas.UserDataSummary, error) }); ok {
			saveCanvas = upserter.UpsertUserCanvasProject
		}
	} else {
		return nil, Unsupported("project_import_unavailable", "当前工作区无法导入工程包")
	}
	if err != nil {
		return nil, mapDomainError(err)
	}
	if saveCanvas == nil {
		return nil, Unsupported("project_import_unavailable", "当前工作区无法保存导入画布")
	}
	canvasIDs := make([]string, 0, len(imported.Projects))
	canvases := make([]map[string]any, 0, len(imported.Projects))
	for _, p := range imported.Projects {
		summary, err := saveCanvas(ctx.UserID, p.Document)
		if err != nil {
			return nil, mapDomainError(err)
		}
		canvasIDs = append(canvasIDs, summary.ID)
		canvases = append(canvases, map[string]any{
			"canvasId":        summary.ID,
			"title":           summary.Title,
			"revision":        summary.Revision,
			"nodeCount":       p.NodeCount,
			"connectionCount": p.ConnectionCount,
		})
	}
	res := map[string]any{
		"count":       len(canvases),
		"canvasIds":   canvasIDs,
		"canvases":    canvases,
		"resourceIds": imported.ResourceIDs,
		"source":      source,
		"charged":     false,
	}
	if len(canvasIDs) > 0 {
		res["canvasId"] = canvasIDs[0]
	}
	if templateID != "" {
		res["templateId"] = templateID
	}
	if len(imported.SkippedFiles) > 0 {
		res["skippedFiles"] = imported.SkippedFiles
	}
	return res, nil
}
