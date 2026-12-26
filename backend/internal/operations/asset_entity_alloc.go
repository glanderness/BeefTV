package operations

import (
	"strings"

	"infinite-canvas/backend/internal/model"
)

// allocateEntityImageBudgets distributes remainingSlots across entity cards using
// two-pass round-robin allocation so an early multi-view card can never starve later
// cards of their primary cover image.
func allocateEntityImageBudgets(candidateCounts []int, remainingSlots int, capDeclared bool) []int {
	budgets := make([]int, len(candidateCounts))
	if len(candidateCounts) == 0 {
		return budgets
	}
	if !capDeclared {
		// When model capability is undeclared, include at most 1 preferred cover per entity.
		for i, c := range candidateCounts {
			if c > 0 {
				budgets[i] = 1
			}
		}
		return budgets
	}
	if remainingSlots <= 0 {
		return budgets
	}
	// Pass 1: give every entity with at least one image its primary cover first.
	left := remainingSlots
	for i, c := range candidateCounts {
		if left <= 0 {
			break
		}
		if c > 0 {
			budgets[i] = 1
			left--
		}
	}
	// Pass 2: round-robin supplemental views across entities with remaining candidates.
	for left > 0 {
		progressed := false
		for i, c := range candidateCounts {
			if left <= 0 {
				break
			}
			if budgets[i] < c {
				budgets[i]++
				left--
				progressed = true
			}
		}
		if !progressed {
			break
		}
	}
	return budgets
}

func isEntityCardNode(meta map[string]any) bool {
	return dependencyString(meta, "workflowKind") == "character" && strings.TrimSpace(dependencyString(meta, "characterAssetId")) != ""
}

func entityRoleLabelForCategory(category string) string {
	switch normalizeEntityCategory(category) {
	case "environment":
		return "场景"
	case "prop":
		return "道具"
	default:
		return "角色"
	}
}

func computeEntityImageBudgetsForTargets(
	userID string,
	target GenerationTarget,
	nodes map[string]map[string]any,
	limits entityMediaRefLimits,
	lookupAsset func(userID, assetID string) (*model.Asset, error),
	input map[string]any,
) map[string]int {
	existingImages, _ := input["referenceImages"].([]any)
	nonEntityImages := len(existingImages)
	entityIDs := make([]string, 0)
	counts := make([]int, 0)
	for _, id := range target.ReferenceNodeIDs {
		node := nodes[id]
		meta := dependencyMetadata(node)
		if isEntityCardNode(meta) {
			resolved, err := resolveEntityCardReferenceAssets(userID, node, lookupAsset)
			if err != nil {
				continue
			}
			if target.Kind == "audio" && (resolved.voiceSampleRID != "" || resolved.voiceKey != "") {
				continue
			}
			entityIDs = append(entityIDs, id)
			counts = append(counts, len(resolved.imageCandidates))
			continue
		}
		if matched := strings.ToLower(strings.TrimSpace(dependencyString(node, "type"))); matched == "image" || matched == "drawing" || matched == "colorgrade" {
			nonEntityImages++
		} else if matched == "media-conversion" {
			state, _ := meta["mediaConversion"].(map[string]any)
			if !strings.EqualFold(strings.TrimSpace(dependencyString(state, "outputKind")), "video") {
				nonEntityImages++
			}
		}
	}
	budgets := allocateEntityImageBudgets(counts, limits.maxImages-nonEntityImages, limits.imageCapDeclared)
	out := make(map[string]int, len(entityIDs))
	for i, id := range entityIDs {
		out[id] = budgets[i]
	}
	return out
}
