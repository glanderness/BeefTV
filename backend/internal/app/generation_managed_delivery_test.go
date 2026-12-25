package app

import (
	"context"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

type stubDeliveryMedia struct{}

func (stubDeliveryMedia) PersistRemoteArtifact(_, _, _, _ string) (*model.Resource, error) {
	return nil, nil
}

func newAppTestRepo(t *testing.T) *repository.Repository {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	return repository.New(db)
}

func TestServiceRequiresManagedMediaDeliveryWiring(t *testing.T) {
	t.Run("desktop NewLocal stays false", func(t *testing.T) {
		svc := NewLocal(newAppTestRepo(t), t.TempDir())
		ctx := svc.bindGenerationRuntime(context.Background(), generation.CallMeta{UserID: "u1", TaskID: "t1"})
		rt, ok := generation.RuntimeFromContext(ctx)
		if !ok {
			t.Fatal("expected generation runtime in context")
		}
		if rt.RequireManagedMediaDelivery {
			t.Fatal("desktop NewLocal must keep RequireManagedMediaDelivery=false")
		}
	})

	t.Run("ProfileWeb NewLocal with web BeefTV is true", func(t *testing.T) {
		svc := NewLocal(newAppTestRepo(t), t.TempDir())
		webBeefTV, err := beeftv.NewWebService(beeftv.WebOptions{
			Origin:        "https://beeftv.cn",
			ClientVersion: "test",
		})
		if err != nil {
			t.Fatalf("NewWebService: %v", err)
		}
		t.Cleanup(webBeefTV.Close)
		svc.SetBeefTV(webBeefTV)
		ctx := svc.bindGenerationRuntime(context.Background(), generation.CallMeta{UserID: "u1", TaskID: "t1"})
		rt, ok := generation.RuntimeFromContext(ctx)
		if !ok {
			t.Fatal("expected generation runtime in context")
		}
		if !rt.RequireManagedMediaDelivery {
			t.Fatal("ProfileWeb NewLocal with web BeefTV must set RequireManagedMediaDelivery=true")
		}
	})

	t.Run("NewLocal with cloud delivery media is true", func(t *testing.T) {
		svc := NewLocal(newAppTestRepo(t), t.TempDir())
		svc.SetGenerationDeliveryMedia(stubDeliveryMedia{})
		ctx := svc.bindGenerationRuntime(context.Background(), generation.CallMeta{UserID: "u1", TaskID: "t1"})
		rt, ok := generation.RuntimeFromContext(ctx)
		if !ok {
			t.Fatal("expected generation runtime in context")
		}
		if !rt.RequireManagedMediaDelivery {
			t.Fatal("NewLocal with generationDeliveryMedia must set RequireManagedMediaDelivery=true")
		}
	})

	t.Run("hosted New is true", func(t *testing.T) {
		svc := New(newAppTestRepo(t), t.TempDir())
		ctx := svc.bindGenerationRuntime(context.Background(), generation.CallMeta{UserID: "u1", TaskID: "t1"})
		rt, ok := generation.RuntimeFromContext(ctx)
		if !ok {
			t.Fatal("expected generation runtime in context")
		}
		if !rt.RequireManagedMediaDelivery {
			t.Fatal("hosted New must set RequireManagedMediaDelivery=true")
		}
	})
}
