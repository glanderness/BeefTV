package asset

import (
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

type CanvasMediaReference struct {
	AssetID    string
	ResourceID string
}

func CanvasMediaReferences(raw json.RawMessage) ([]CanvasMediaReference, error) {
	var payload struct {
		Nodes []struct {
			Type     string `json:"type"`
			Metadata struct {
				AssetID      string `json:"assetId"`
				StorageKey   string `json:"storageKey"`
				Content      string `json:"content"`
				ImageHistory []struct {
					AssetID    string `json:"assetId"`
					StorageKey string `json:"storageKey"`
					Content    string `json:"content"`
				} `json:"imageHistory"`
			} `json:"metadata"`
		} `json:"nodes"`
		Timeline struct {
			Clips []struct {
				DirectMedia *struct {
					Kind       string `json:"kind"`
					AssetID    string `json:"assetId"`
					StorageKey string `json:"storageKey"`
					URL        string `json:"url"`
					DataURL    string `json:"dataUrl"`
					Content    string `json:"content"`
				} `json:"directMedia"`
			} `json:"clips"`
		} `json:"timeline"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	references := make([]CanvasMediaReference, 0)
	for _, node := range payload.Nodes {
		if !isCanvasMediaKind(node.Type) {
			continue
		}
		if resourceID := firstCanvasResourceID(node.Metadata.StorageKey, node.Metadata.Content); resourceID != "" {
			references = append(references, CanvasMediaReference{
				AssetID: strings.TrimSpace(node.Metadata.AssetID), ResourceID: resourceID,
			})
		}
		if strings.EqualFold(strings.TrimSpace(node.Type), "image") {
			for _, hist := range node.Metadata.ImageHistory {
				histResID := firstCanvasResourceID(hist.StorageKey, hist.Content)
				if histResID == "" {
					continue
				}
				references = append(references, CanvasMediaReference{
					AssetID:    strings.TrimSpace(hist.AssetID),
					ResourceID: histResID,
				})
			}
		}
	}
	for _, clip := range payload.Timeline.Clips {
		media := clip.DirectMedia
		if media == nil || !isCanvasMediaKind(media.Kind) {
			continue
		}
		resourceID := firstCanvasResourceID(media.StorageKey, media.URL, media.DataURL, media.Content)
		if resourceID == "" {
			continue
		}
		references = append(references, CanvasMediaReference{
			AssetID: strings.TrimSpace(media.AssetID), ResourceID: resourceID,
		})
	}
	return references, nil
}

func (l *Library) GuardCanvasReferences(userID string, item model.Asset) error {
	if l == nil || l.repo == nil {
		return kernel.NewAppError(kernel.CodeInternal, "素材库暂不可用，请稍后重试")
	}
	if item.Kind == "entity" {
		return nil
	}
	canvases, err := l.repo.CanvasProjects(userID)
	if err != nil {
		return err
	}
	for _, project := range canvases {
		references, parseErr := CanvasMediaReferences(json.RawMessage(project.PayloadJSON))
		if parseErr != nil {
			return kernel.BadAuthRequest("已有画布媒体数据无法解析，已停止修改素材")
		}
		for _, reference := range references {
			if reference.AssetID == "" || reference.AssetID != item.ID {
				continue
			}
			if !assetKeepsCanvasResource(item.PayloadJSON, reference.ResourceID) {
				return kernel.BadAuthRequest("素材仍被画布引用，不能替换为其他资源")
			}
		}
	}
	return nil
}

func assetKeepsCanvasResource(payloadJSON, resourceID string) bool {
	return assets.DocumentReferences(payloadJSON, map[string]struct{}{resourceID: {}})
}

func firstCanvasResourceID(values ...string) string {
	for _, value := range values {
		if resourceID := assets.ResourceID(value); resourceID != "" {
			return resourceID
		}
	}
	return ""
}

func isCanvasMediaKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "image", "video", "audio":
		return true
	default:
		return false
	}
}
