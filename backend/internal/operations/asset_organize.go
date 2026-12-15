package operations

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

const maxOrganizeAssets = 50

// AssetOrganizer is an optional capability exposed by operationSession to list,
// create, and assign personal asset folders within the current operation scope.
type AssetOrganizer interface {
	AssetFolders(userID string) ([]model.AssetFolder, error)
	CreateAssetFolder(userID string, req asset.CreateAssetFolderRequest) (model.AssetFolder, error)
	MoveUserAssetsToFolder(userID string, req asset.MoveUserAssetsRequest) error
}

func registerAssetOrganizeOps(r *Registry) {
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		NoTurnCanvas:    true,
		ID:              "asset.organize",
		Category:        "library",
		Summary:         "列出/创建素材文件夹，或批量整理素材的文件夹、分类、标签、标题与入库状态",
		Scope:           ScopeWorkspaceRead,
		Params: json.RawMessage(`{
			"type": "object",
			"additionalProperties": false,
			"properties": {
				"action": {"type": "string", "enum": ["list_folders", "create_folder", "organize"], "description": "操作类型：list_folders 列出文件夹；create_folder 创建文件夹；organize 整理素材（默认有 assetIds 时为 organize）"},
				"folderName": {"type": "string", "description": "创建文件夹时的名称，或在 organize 时按名称匹配/创建目标文件夹"},
				"parentFolderId": {"type": "string", "description": "create_folder 时可选父文件夹 ID"},
				"createFolderIfMissing": {"type": "boolean", "description": "按 folderName 整理且目录不存在时自动创建，默认 false"},
				"assetIds": {"type": "array", "maxItems": 50, "items": {"type": "string"}, "description": "待整理的素材 ID 列表（最多 50 个）"},
				"folderId": {"type": "string", "description": "目标文件夹 ID；传空字符串 \"\" 表示移出文件夹到未分类"},
				"category": {"type": "string", "enum": ["character", "environment", "prop", "material"], "description": "业务分类：character 角色、environment 场景、prop 道具、material 素材"},
				"title": {"type": "string", "description": "重命名标题（仅传单个 assetId 时可用）"},
				"tags": {"type": "array", "maxItems": 20, "items": {"type": "string"}, "description": "标签列表"},
				"appendTags": {"type": "boolean", "description": "是否追加到已有标签（默认 true；false 表示覆盖）"},
				"saveToLibrary": {"type": "boolean", "description": "设为 true 可将生成历史正式存入个人资产库"}
			}
		}`),
		Handler: opAssetOrganize,
	})
}

type assetOrganizeArgs struct {
	Action                string   `json:"action"`
	FolderName            string   `json:"folderName"`
	ParentFolderID        string   `json:"parentFolderId"`
	CreateFolderIfMissing bool     `json:"createFolderIfMissing"`
	AssetIDs              []string `json:"assetIds"`
	FolderID              *string  `json:"folderId"`
	Category              string   `json:"category"`
	Title                 *string  `json:"title"`
	Tags                  []string `json:"tags"`
	AppendTags            *bool    `json:"appendTags"`
	SaveToLibrary         *bool    `json:"saveToLibrary"`
}

func opAssetOrganize(ctx *Context, params json.RawMessage) (any, error) {
	var args assetOrganizeArgs
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	organizer, ok := ctx.Domain.(AssetOrganizer)
	if !ok || organizer == nil {
		return nil, newError(CodeInternal, "asset_organizer_unavailable", "当前工作区不支持素材文件夹整理", nil)
	}

	action := strings.TrimSpace(args.Action)
	if action == "" {
		if len(args.AssetIDs) > 0 {
			action = "organize"
		} else {
			action = "list_folders"
		}
	}

	switch action {
	case "list_folders":
		folders, err := organizer.AssetFolders(ctx.UserID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		return map[string]any{"folders": folders}, nil

	case "create_folder":
		name := strings.TrimSpace(args.FolderName)
		if name == "" {
			return nil, InvalidArg("invalid_params", "folderName 必填")
		}
		folder, err := organizer.CreateAssetFolder(ctx.UserID, asset.CreateAssetFolderRequest{
			Name:     name,
			ParentID: strings.TrimSpace(args.ParentFolderID),
		})
		if err != nil {
			return nil, mapDomainError(err)
		}
		return map[string]any{"folder": folder}, nil

	case "organize":
		return executeAssetOrganize(ctx, organizer, args)

	default:
		return nil, InvalidArg("invalid_params", "action 必须是 list_folders、create_folder 或 organize")
	}
}

func executeAssetOrganize(ctx *Context, organizer AssetOrganizer, args assetOrganizeArgs) (any, error) {
	ids := kernel.UniqueNonEmpty(args.AssetIDs)
	if len(ids) == 0 {
		return nil, InvalidArg("invalid_params", "assetIds 必填")
	}
	if len(ids) > maxOrganizeAssets {
		return nil, InvalidArg("invalid_params", fmt.Sprintf("单次最多整理 %d 个素材", maxOrganizeAssets))
	}

	titleTrimmed := ""
	hasTitle := args.Title != nil
	if hasTitle {
		titleTrimmed = strings.TrimSpace(*args.Title)
		if len(ids) != 1 {
			return nil, InvalidArg("invalid_params", "title 仅支持单个素材重命名（请只传一个 assetId）")
		}
		if titleTrimmed == "" {
			return nil, InvalidArg("invalid_params", "title 不能为空")
		}
		if utf8.RuneCountInString(titleTrimmed) > 120 {
			return nil, InvalidArg("invalid_params", "title 不能超过 120 个字符")
		}
	}

	category := strings.TrimSpace(args.Category)
	if category != "" && category != "character" && category != "environment" && category != "prop" && category != "material" {
		return nil, InvalidArg("invalid_params", "category 必须是 character、environment、prop 或 material")
	}

	hasTags := args.Tags != nil
	if hasTags && len(args.Tags) > 20 {
		return nil, InvalidArg("invalid_params", "tags 最多传 20 个标签")
	}
	saveToLibrary := args.SaveToLibrary != nil && *args.SaveToLibrary

	targetFolderID, createdFolder, hasFolderMove, err := resolveOrganizeTargetFolder(ctx.UserID, organizer, args)
	if err != nil {
		return nil, err
	}

	needsMetadataUpdate := hasTitle || category != "" || hasTags || saveToLibrary
	if !needsMetadataUpdate && !hasFolderMove {
		return nil, InvalidArg("invalid_params", "请至少指定 folderId/folderName、category、title、tags 或 saveToLibrary 中的一项改动")
	}

	upserter, hasUpserter := ctx.Domain.(AssetUpserter)
	if needsMetadataUpdate && (!hasUpserter || upserter == nil) {
		return nil, newError(CodeInternal, "asset_upserter_unavailable", "当前工作区不支持修改素材元信息", nil)
	}

	loadedAssets := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		raw, loadErr := ctx.Domain.UserAsset(ctx.UserID, id)
		if loadErr != nil {
			return nil, mapDomainError(loadErr)
		}
		var doc map[string]any
		if unmarshalErr := json.Unmarshal(raw, &doc); unmarshalErr != nil || doc == nil {
			return nil, newError(CodeInternal, "asset_decode_failed", "素材数据无法解析", nil)
		}
		kind, _ := doc["kind"].(string)
		if kind == "entity" {
			primaryVersionID, _ := doc["primaryVersionId"].(string)
			if needsMetadataUpdate && strings.TrimSpace(primaryVersionID) != "" {
				return nil, Conflict("entity_versioned_character", "项目版本化角色主体卡只能通过项目角色工作台或 project.character.lock 修改设定，不可直接改写元信息", map[string]any{"assetId": id})
			}
			dataMap, _ := doc["data"].(map[string]any)
			locked, _ := dataMap["locked"].(bool)
			if locked && (hasTitle || category != "") {
				return nil, Conflict("entity_card_locked", fmt.Sprintf("主体卡「%v」已定稿锁定，请通过 asset.entity.upsert 解锁后再修改标题或分类", doc["title"]), map[string]any{"assetId": id, "locked": true})
			}
		}
		loadedAssets = append(loadedAssets, doc)
	}

	if needsMetadataUpdate {
		appendTags := args.AppendTags == nil || *args.AppendTags
		now := time.Now().UTC().Format(time.RFC3339Nano)
		for _, doc := range loadedAssets {
			if hasTitle {
				doc["title"] = titleTrimmed
			}
			if category != "" {
				doc["category"] = category
			}
			if hasTags {
				existingTags := []string{}
				if appendTags {
					if rawTags, ok := doc["tags"].([]any); ok {
						for _, item := range rawTags {
							if s, ok := item.(string); ok {
								existingTags = append(existingTags, s)
							}
						}
					}
				}
				doc["tags"] = normalizeUniqueTags(append(existingTags, args.Tags...))
			}
			if saveToLibrary {
				meta, _ := doc["metadata"].(map[string]any)
				if meta == nil {
					meta = map[string]any{}
				}
				meta["savedToLibrary"] = true
				doc["metadata"] = meta
			}
			doc["updatedAt"] = now
			encoded, marshalErr := json.Marshal(doc)
			if marshalErr != nil {
				return nil, AsError(marshalErr)
			}
			if _, upsertErr := upserter.UpsertUserAsset(ctx.UserID, encoded); upsertErr != nil {
				return nil, mapDomainError(upsertErr)
			}
		}
	}

	if hasFolderMove {
		if moveErr := organizer.MoveUserAssetsToFolder(ctx.UserID, asset.MoveUserAssetsRequest{
			AssetIDs: ids,
			FolderID: targetFolderID,
		}); moveErr != nil {
			return nil, mapDomainError(moveErr)
		}
	}

	res := map[string]any{
		"updatedIds": ids,
		"count":      len(ids),
	}
	if hasFolderMove {
		res["folderId"] = targetFolderID
	}
	if createdFolder != nil {
		res["createdFolder"] = createdFolder
	}
	return res, nil
}

func resolveOrganizeTargetFolder(userID string, organizer AssetOrganizer, args assetOrganizeArgs) (folderID string, createdFolder *model.AssetFolder, hasMove bool, err error) {
	if args.FolderID != nil {
		return strings.TrimSpace(*args.FolderID), nil, true, nil
	}
	name := strings.TrimSpace(args.FolderName)
	if name == "" {
		return "", nil, false, nil
	}
	folders, listErr := organizer.AssetFolders(userID)
	if listErr != nil {
		return "", nil, false, mapDomainError(listErr)
	}
	nameLower := strings.ToLower(name)
	for _, folder := range folders {
		if strings.TrimSpace(folder.ParentID) == "" && strings.ToLower(strings.TrimSpace(folder.Name)) == nameLower {
			return folder.ID, nil, true, nil
		}
	}
	for _, folder := range folders {
		if strings.ToLower(strings.TrimSpace(folder.Name)) == nameLower {
			return folder.ID, nil, true, nil
		}
	}
	if !args.CreateFolderIfMissing {
		return "", nil, false, InvalidArg("folder_not_found", fmt.Sprintf("未找到名为「%s」的素材文件夹；如需自动创建请传 createFolderIfMissing: true", name))
	}
	created, createErr := organizer.CreateAssetFolder(userID, asset.CreateAssetFolderRequest{
		Name:     name,
		ParentID: strings.TrimSpace(args.ParentFolderID),
	})
	if createErr != nil {
		return "", nil, false, mapDomainError(createErr)
	}
	return created.ID, &created, true, nil
}
