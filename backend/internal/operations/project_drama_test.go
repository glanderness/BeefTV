package operations_test

import (
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestProjectDramaOpsRegisteredWithAssistantVisibility(t *testing.T) {
	registry := operations.NewRegistry(nil, nil)
	operations.RegisterDefaultOps(registry)
	desc := registry.List(operations.ExternalCaller(false))
	for _, id := range []string{
		"project.drama.upsert",
		"project.unit.shots_upsert",
		"project.character.lock",
		"project.delivery.precheck",
	} {
		found := false
		for _, item := range desc {
			if item.ID == id {
				found = true
				if item.Replay != "safe" {
					t.Fatalf("%s must be replay safe, got %+v", id, item)
				}
			}
		}
		if !found {
			t.Fatalf("missing descriptor %s", id)
		}
	}
}
