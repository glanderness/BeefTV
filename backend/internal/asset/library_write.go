package asset

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// UpsertUserAssetOptions controls privileged single-transaction write behaviors
// that are only enabled by verified manual callers (never untrusted API input).
type UpsertUserAssetOptions struct {
	AllowAtomicRelock bool
}

func (l *Library) UpsertUserAsset(userID string, raw json.RawMessage) (Summary, error) {
	return l.UpsertUserAssetWithOptions(userID, raw, UpsertUserAssetOptions{})
}

func (l *Library) UpsertUserAssetWithOptions(userID string, raw json.RawMessage, opts UpsertUserAssetOptions) (Summary, error) {
	if err := l.requireHost(); err != nil {
		return Summary{}, err
	}
	item, err := AssetFromJSON(userID, raw)
	if err != nil {
		return Summary{}, err
	}
	err = l.host.WithStorageLock(func() error {
		created, err := l.PrepareAssetWrites(userID, []model.Asset{item})
		if err != nil {
			return err
		}
		if err := l.repo.Transaction(func(tx *repository.Repository) error {
			return l.WithRepository(tx).persistPreparedAssetWithOptions(userID, &item, opts)
		}); err != nil {
			return err
		}
		if created > 0 {
			l.host.RecordActivity(userID, "asset", created)
		}
		return nil
	})
	if err != nil {
		return Summary{}, err
	}
	return summaryFromAsset(item), nil
}

func (l *Library) DeleteUserAsset(userID string, id string, expectedStatus ...string) error {
	if err := l.requireHost(); err != nil {
		return err
	}
	return l.host.WithStorageLock(func() error {
		return l.host.DeleteUserAssetWithResources(userID, id, expectedStatus...)
	})
}

// PrepareAssetWrites validates folder ownership and resource ownership, then
// checks aggregate quota once. Quota is check-only. Callers must already hold
// the storage lock. PersistPreparedAssets enforces the canvas-reference guard
// inside the caller's transaction before writing.
func (l *Library) PrepareAssetWrites(userID string, items []model.Asset) (int, error) {
	if err := l.requireHost(); err != nil {
		return 0, err
	}
	items, err := uniquePreparedAssets(items)
	if err != nil {
		return 0, err
	}
	created := 0
	var deltaBytes int64
	for index := range items {
		item := items[index]
		existingBytes, creating, err := l.prepareOwnedAssetWrite(userID, item)
		if err != nil {
			return 0, err
		}
		deltaBytes += int64(len([]byte(item.PayloadJSON))) - existingBytes
		if creating {
			created++
		}
	}
	if err := l.host.StructuredBatchQuota(userID, "asset", created, deltaBytes); err != nil {
		return 0, err
	}
	return created, nil
}

// PersistPreparedAssets writes already-parsed assets through the bound
// repository without opening a nested transaction or taking the storage lock.
// Canvas generated commits must call this on Library.WithRepository(tx) after
// PrepareAssetWrites so folder, resource and canvas-reference checks share
// that transaction.
func (l *Library) PersistPreparedAssets(userID string, items []model.Asset) (int, error) {
	if err := l.requireHost(); err != nil {
		return 0, err
	}
	items, err := uniquePreparedAssets(items)
	if err != nil {
		return 0, err
	}
	created := 0
	for index := range items {
		item := &items[index]
		_, existingErr := l.repo.AssetForUser(userID, item.ID)
		if existingErr != nil && !isNotFound(existingErr) {
			return 0, existingErr
		}
		if err := l.persistPreparedAsset(userID, item); err != nil {
			return 0, err
		}
		if isNotFound(existingErr) {
			created++
		}
	}
	return created, nil
}

func uniquePreparedAssets(items []model.Asset) ([]model.Asset, error) {
	seen := make(map[string]struct{}, len(items))
	for index := range items {
		id := strings.TrimSpace(items[index].ID)
		if id == "" {
			return nil, kernel.BadAuthRequest("素材 ID 无效")
		}
		if _, exists := seen[id]; exists {
			return nil, kernel.BadAuthRequest("素材列表包含重复 ID")
		}
		seen[id] = struct{}{}
	}
	return items, nil
}

func (l *Library) prepareOwnedAssetWrite(userID string, item model.Asset) (existingBytes int64, creating bool, err error) {
	if err := l.requireOwnedFolder(userID, item.FolderID); err != nil {
		return 0, false, err
	}
	existing, existingErr := l.repo.AssetForUser(userID, item.ID)
	if existingErr != nil && !isNotFound(existingErr) {
		return 0, false, existingErr
	}
	creating = isNotFound(existingErr)
	if err := l.validateOwnedResources(userID, item.PayloadJSON); err != nil {
		return 0, false, err
	}
	if existing != nil {
		existingBytes = int64(len([]byte(existing.PayloadJSON)))
	}
	return existingBytes, creating, nil
}

func (l *Library) persistPreparedAsset(userID string, item *model.Asset) error {
	return l.persistPreparedAssetWithOptions(userID, item, UpsertUserAssetOptions{})
}

func (l *Library) persistPreparedAssetWithOptions(userID string, item *model.Asset, opts UpsertUserAssetOptions) error {
	if err := l.requireOwnedFolder(userID, item.FolderID); err != nil {
		return err
	}
	if err := l.validateOwnedResources(userID, item.PayloadJSON); err != nil {
		return err
	}
	existing, existingErr := l.repo.AssetForUser(userID, item.ID)
	if existingErr != nil && !isNotFound(existingErr) {
		return existingErr
	}
	if existing != nil && (existing.Kind == "entity") != (item.Kind == "entity") {
		return kernel.BadAuthRequest("不能修改已有素材的类型（主体卡与媒体素材不可互转）")
	}
	if existing != nil && existing.Kind == "entity" && strings.TrimSpace(existing.PrimaryVersionID) != "" {
		return kernel.BadAuthRequest("项目版本化角色请通过项目角色工作台编辑")
	}
	if existing != nil && existing.Kind == "entity" && strings.TrimSpace(existing.PrimaryVersionID) == "" {
		if err := validateEntityVersionMonotonic(existing, item, opts.AllowAtomicRelock); err != nil {
			return err
		}
	}
	// Unified entity cards are mutable multi-resource containers; updating them
	// never deletes physical Resource blobs (deletion/GC is guarded in delete.go).
	// Only single-file media assets guard against in-place resource swaps.
	isEntity := existing != nil && existing.Kind == "entity"
	if !isEntity && existing != nil && existing.PayloadJSON != item.PayloadJSON && assetRemovesAnyResource(existing.PayloadJSON, item.PayloadJSON) {
		if err := l.GuardCanvasReferences(userID, *item); err != nil {
			return err
		}
	}
	return l.repo.UpsertAsset(item)
}

func validateEntityVersionMonotonic(existing, incoming *model.Asset, allowAtomicRelock bool) error {
	var oldMeta, newMeta struct {
		Data struct {
			Version          int             `json:"version"`
			Locked           bool            `json:"locked"`
			ProjectExclusive bool            `json:"projectExclusive"`
			Definition       json.RawMessage `json:"definition"`
			Representations  json.RawMessage `json:"representations"`
			Voice            json.RawMessage `json:"voice"`
		} `json:"data"`
	}
	_ = json.Unmarshal([]byte(existing.PayloadJSON), &oldMeta)
	_ = json.Unmarshal([]byte(incoming.PayloadJSON), &newMeta)
	oldVer := oldMeta.Data.Version
	if oldVer < 1 {
		oldVer = 1
	}
	newVer := newMeta.Data.Version
	if newVer < 1 {
		newVer = 1
	}
	if newVer < oldVer {
		return kernel.NewAppError(409, fmt.Sprintf("主体卡「%s」刚在其他地方更新过，请先刷新后再保存", existing.Title))
	}
	if !allowAtomicRelock && oldMeta.Data.Locked && newMeta.Data.Locked {
		protectedChanged := newVer > oldVer ||
			existing.Title != incoming.Title ||
			existing.Category != incoming.Category ||
			oldMeta.Data.ProjectExclusive != newMeta.Data.ProjectExclusive ||
			!sameEntityJSONField(oldMeta.Data.Definition, newMeta.Data.Definition) ||
			!sameEntityJSONField(oldMeta.Data.Representations, newMeta.Data.Representations) ||
			!sameEntityJSONField(oldMeta.Data.Voice, newMeta.Data.Voice)
		if protectedChanged {
			return kernel.NewAppError(409, fmt.Sprintf("主体卡「%s」已锁定定稿，请先解锁后再修改设定", existing.Title))
		}
	}
	return nil
}

func sameEntityJSONField(a, b json.RawMessage) bool {
	var va, vb any
	hasA := len(strings.TrimSpace(string(a))) > 0
	hasB := len(strings.TrimSpace(string(b))) > 0
	if hasA {
		if err := json.Unmarshal(a, &va); err != nil {
			return string(a) == string(b)
		}
	}
	if hasB {
		if err := json.Unmarshal(b, &vb); err != nil {
			return string(a) == string(b)
		}
	}
	if va == nil && vb == nil {
		return true
	}
	if isEmptyEntityField(va) && isEmptyEntityField(vb) {
		return true
	}
	return reflect.DeepEqual(va, vb)
}

func isEmptyEntityField(v any) bool {
	if v == nil {
		return true
	}
	switch x := v.(type) {
	case []any:
		return len(x) == 0
	case map[string]any:
		return len(x) == 0
	default:
		return false
	}
}

func assetRemovesAnyResource(beforeJSON, afterJSON string) bool {
	beforeIDs := map[string]struct{}{}
	if err := assets.CollectOwnedDocumentReferences(beforeJSON, beforeIDs); err != nil {
		return true
	}
	if len(beforeIDs) == 0 {
		return false
	}
	afterIDs := map[string]struct{}{}
	if err := assets.CollectOwnedDocumentReferences(afterJSON, afterIDs); err != nil {
		return true
	}
	for id := range beforeIDs {
		if _, kept := afterIDs[id]; !kept {
			return true
		}
	}
	return false
}

func (l *Library) requireOwnedFolder(userID, folderID string) error {
	if folderID == "" {
		return nil
	}
	if _, err := l.repo.AssetFolderForUser(userID, folderID); err != nil {
		if isNotFound(err) {
			return kernel.BadAuthRequest("素材分类不存在")
		}
		return err
	}
	return nil
}

func (l *Library) validateOwnedResources(userID, payloadJSON string) error {
	ids := map[string]struct{}{}
	if err := assets.CollectOwnedDocumentReferences(payloadJSON, ids); err != nil {
		return kernel.BadAuthRequest("素材数据无法解析")
	}
	if len(ids) == 0 {
		return nil
	}
	wanted := assets.SortedIDs(ids)
	if l != nil && l.cloud != nil {
		ctx := l.effectiveContext()
		for _, id := range wanted {
			resource, err := l.cloud.LookupResource(ctx, userID, id)
			if err != nil || resource == nil {
				return kernel.BadAuthRequest("素材引用的资源不存在或不属于当前用户")
			}
			if resource.Status != model.ResourceStatusReady {
				return kernel.BadAuthRequest("素材引用的资源尚未就绪")
			}
		}
		return nil
	}
	resources, err := l.repo.ResourcesForUserIDs(userID, wanted)
	if err != nil {
		return err
	}
	owned := make(map[string]model.Resource, len(resources))
	for _, resource := range resources {
		owned[resource.ID] = resource
	}
	for _, id := range wanted {
		resource, exists := owned[id]
		if !exists {
			return kernel.BadAuthRequest("素材引用的资源不存在或不属于当前用户")
		}
		if resource.Status != model.ResourceStatusReady {
			return kernel.BadAuthRequest("素材引用的资源尚未就绪")
		}
	}
	return nil
}
