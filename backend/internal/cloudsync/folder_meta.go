package cloudsync

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

// SyncFolderMeta is the transient project-folder envelope embedded into wire
// payload_json during cloud sync so project folders, names, covers, and LWW
// timestamps travel atomically with each canvas without persisting duplicate
// folder copies inside local canvas_projects.payload_json.
type SyncFolderMeta struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	CoverResourceID string `json:"coverResourceId,omitempty"`
	CreatedAt       string `json:"createdAt,omitempty"`
	UpdatedAt       string `json:"updatedAt,omitempty"`
}

func (s *Service) loadLocalFolderMap(localUserID string) (map[string]model.CanvasLibraryFolder, error) {
	result := map[string]model.CanvasLibraryFolder{}
	if s == nil || s.db == nil || !s.db.Migrator().HasTable(&model.CanvasLibraryFolder{}) {
		return result, nil
	}
	var folders []model.CanvasLibraryFolder
	if err := s.db.Where("user_id = ? AND deleted_at IS NULL", localUserID).Find(&folders).Error; err != nil {
		return nil, err
	}
	for _, folder := range folders {
		result[folder.ID] = folder
	}
	return result, nil
}

func (s *Service) loadLocalFolder(localUserID, folderID string) (*model.CanvasLibraryFolder, error) {
	cleanID := strings.TrimSpace(folderID)
	if cleanID == "" || s == nil || s.db == nil || !s.db.Migrator().HasTable(&model.CanvasLibraryFolder{}) {
		return nil, nil
	}
	var folder model.CanvasLibraryFolder
	err := s.db.Where("user_id = ? AND id = ? AND deleted_at IS NULL", localUserID, cleanID).First(&folder).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("读取本地项目文件夹失败: %w", err)
	}
	return &folder, nil
}

func isLocalFolderModifiedAfterSync(localFolder *model.CanvasLibraryFolder, state model.CloudSyncCanvasState) bool {
	return localFolder != nil && (state.UpdatedAt.IsZero() || localFolder.UpdatedAt.After(state.UpdatedAt))
}

func isLocalCanvasModifiedSinceSync(
	local model.CanvasProject,
	localFolder *model.CanvasLibraryFolder,
	localDrawingRefs []SyncDrawingRef,
	localWireHash string,
	state model.CloudSyncCanvasState,
) bool {
	if state.LastSyncedContentHash == "" {
		return local.Revision > state.LastSyncedLocalRev || isLocalFolderModifiedAfterSync(localFolder, state)
	}
	if localWireHash == state.LastSyncedContentHash {
		return false
	}
	// Upgrade compatibility with pre-project-folder (v2.9.4) sync states whose
	// stored hash excluded transient libraryFolder metadata: if neither the
	// canvas revision nor the folder row changed locally after state.UpdatedAt,
	// a matching legacy hash means there are no unsynced local edits.
	if local.Revision <= state.LastSyncedLocalRev && !isLocalFolderModifiedAfterSync(localFolder, state) {
		legacyHash := ComputeContentHash(local.Title, local.PayloadJSON, localDrawingRefs)
		if legacyHash == state.LastSyncedContentHash {
			return false
		}
	}
	return true
}

func buildSyncPayload(payloadJSON, folderID string, folder *model.CanvasLibraryFolder) string {
	cleanFolderID := strings.TrimSpace(folderID)
	trimmed := strings.TrimSpace(payloadJSON)
	var payload map[string]json.RawMessage
	if trimmed == "" {
		payload = map[string]json.RawMessage{
			"nodes":       json.RawMessage("[]"),
			"connections": json.RawMessage("[]"),
		}
	} else if err := json.Unmarshal([]byte(trimmed), &payload); err != nil || payload == nil {
		return payloadJSON
	}

	payload["folderId"], _ = json.Marshal(cleanFolderID)
	if cleanFolderID != "" && folder != nil {
		meta := SyncFolderMeta{
			ID:              cleanFolderID,
			Name:            strings.TrimSpace(folder.Name),
			CoverResourceID: strings.TrimSpace(folder.CoverResourceID),
		}
		if !folder.CreatedAt.IsZero() {
			meta.CreatedAt = folder.CreatedAt.UTC().Format(time.RFC3339Nano)
		}
		if !folder.UpdatedAt.IsZero() {
			meta.UpdatedAt = folder.UpdatedAt.UTC().Format(time.RFC3339Nano)
		}
		payload["libraryFolder"], _ = json.Marshal(meta)
	} else {
		delete(payload, "libraryFolder")
	}

	encoded, err := json.Marshal(payload)
	if err != nil {
		return payloadJSON
	}
	return string(encoded)
}

// normalizeRemotePayloadFolder reconciles mixed-version payloads when the
// authoritative server column carries a non-empty folder_id (for example,
// preserved across a legacy v2.9.4 PUT that wrote "folderId":"" into
// payload_json). It restores the authoritative folderId in-memory so both
// fast-forward Pull and 3-way Merge agree with LIST grouping.
func normalizeRemotePayloadFolder(payloadJSON, serverFolderID, serverFolderName string) string {
	cleanID := strings.TrimSpace(serverFolderID)
	if cleanID == "" || strings.TrimSpace(payloadJSON) == "" {
		return payloadJSON
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil || payload == nil {
		return payloadJSON
	}
	curID := ""
	if rawID, ok := payload["folderId"]; ok {
		var parsed string
		if json.Unmarshal(rawID, &parsed) == nil {
			curID = strings.TrimSpace(parsed)
		}
	}
	if curID == cleanID {
		return payloadJSON
	}
	payload["folderId"], _ = json.Marshal(cleanID)
	if rawLF, ok := payload["libraryFolder"]; ok {
		var lf SyncFolderMeta
		if json.Unmarshal(rawLF, &lf) == nil {
			if strings.TrimSpace(lf.ID) != "" && strings.TrimSpace(lf.ID) != cleanID {
				delete(payload, "libraryFolder")
			} else if strings.TrimSpace(lf.Name) == "" && strings.TrimSpace(serverFolderName) != "" {
				lf.ID = cleanID
				lf.Name = strings.TrimSpace(serverFolderName)
				payload["libraryFolder"], _ = json.Marshal(lf)
			}
		}
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return payloadJSON
	}
	return string(encoded)
}

func extractFolderMetaFromPayload(payloadJSON, fallbackFolderID, fallbackFolderName string) (string, *canvas.SyncedCanvasFolder) {
	fallbackID := strings.TrimSpace(fallbackFolderID)
	fallbackName := strings.TrimSpace(fallbackFolderName)

	var raw map[string]json.RawMessage
	if trimmed := strings.TrimSpace(payloadJSON); trimmed != "" {
		_ = json.Unmarshal([]byte(trimmed), &raw)
	}

	hasExplicitFolderID := false
	folderID := ""
	if raw != nil {
		if rawID, ok := raw["folderId"]; ok {
			hasExplicitFolderID = true
			var parsed string
			if json.Unmarshal(rawID, &parsed) == nil {
				folderID = strings.TrimSpace(parsed)
			}
		}
	}

	var lf SyncFolderMeta
	hasLF := false
	if raw != nil {
		if rawLF, ok := raw["libraryFolder"]; ok {
			trimmedLF := bytes.TrimSpace(rawLF)
			if len(trimmedLF) > 0 && !bytes.Equal(trimmedLF, []byte("null")) {
				if json.Unmarshal(trimmedLF, &lf) == nil {
					hasLF = true
				}
			}
		}
	}

	if hasExplicitFolderID {
		if folderID == "" {
			return "", nil
		}
	} else {
		if hasLF && strings.TrimSpace(lf.ID) != "" {
			folderID = strings.TrimSpace(lf.ID)
		} else {
			folderID = fallbackID
		}
		if folderID == "" {
			return "", nil
		}
	}

	meta := &canvas.SyncedCanvasFolder{
		ID: folderID,
	}
	if hasLF && (strings.TrimSpace(lf.ID) == "" || strings.TrimSpace(lf.ID) == folderID) {
		meta.Name = strings.TrimSpace(lf.Name)
		meta.CoverResourceID = strings.TrimSpace(lf.CoverResourceID)
		meta.CreatedAt = parseSyncFolderTime(lf.CreatedAt)
		meta.UpdatedAt = parseSyncFolderTime(lf.UpdatedAt)
	}
	if meta.Name == "" && fallbackName != "" && (fallbackID == "" || fallbackID == folderID) {
		meta.Name = fallbackName
	}
	return folderID, meta
}

func parseSyncFolderTime(raw string) time.Time {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return time.Time{}
	}
	for _, layout := range []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999Z07:00",
		"2006-01-02 15:04:05",
	} {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return parsed.UTC()
		}
	}
	return time.Time{}
}
