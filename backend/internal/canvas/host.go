package canvas

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/platform"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/resource"
)

// Host 由组合根注入，避免 canvas → service 回环。
type Host interface {
	EncryptSecret(value string) (string, error)
	DecryptSecret(value string) (string, error)
	OpenResourceRange(userID string, resource *model.Resource, rangeHeader string) (*assets.ResourceStream, error)
	PrepareResourceDelivery(userID string, resource *model.Resource, options assets.ResourceDeliveryOptions) (*assets.ResourceDelivery, error)
	WithStorageLock(fn func() error) error
	StructuredQuota(userID, kind string, creating bool, deltaBytes int64) error
	StructuredBatchQuota(userID, kind string, createdCount int, deltaBytes int64) error
	AdmitStructuredQuota(loadUsage func() (repository.UserStorageUsage, error), kind string, creating bool, deltaBytes int64) error
	StructuredReplacementQuota(userID, kind string, count int, bytes int64) error
	DeleteUserAssetWithResources(ctx context.Context, userID, assetID string, expectedStatus ...string) error
	RecordActivity(userID, event string, count int)
}

type nopHost struct{}

func (nopHost) EncryptSecret(value string) (string, error) { return value, nil }
func (nopHost) DecryptSecret(value string) (string, error) { return value, nil }
func (nopHost) OpenResourceRange(string, *model.Resource, string) (*assets.ResourceStream, error) {
	return nil, nil
}
func (nopHost) PrepareResourceDelivery(string, *model.Resource, assets.ResourceDeliveryOptions) (*assets.ResourceDelivery, error) {
	return nil, nil
}
func (nopHost) WithStorageLock(fn func() error) error {
	if fn == nil {
		return nil
	}
	return fn()
}
func (nopHost) StructuredQuota(string, string, bool, int64) error     { return nil }
func (nopHost) StructuredBatchQuota(string, string, int, int64) error { return nil }
func (nopHost) AdmitStructuredQuota(func() (repository.UserStorageUsage, error), string, bool, int64) error {
	return nil
}
func (nopHost) StructuredReplacementQuota(string, string, int, int64) error  { return nil }
func (nopHost) DeleteUserAssetWithResources(context.Context, string, string, ...string) error {
	return nil
}
func (nopHost) RecordActivity(string, string, int)                           {}

type Service struct {
	repo    *repository.Repository
	host    Host
	library *asset.Library
	cloud   CloudBackend
	ctx     context.Context
}

type canvasLibraryHost struct {
	service *Service
}

func (h *canvasLibraryHost) WithStorageLock(fn func() error) error {
	return h.service.host.WithStorageLock(fn)
}
func (h *canvasLibraryHost) StructuredBatchQuota(userID, kind string, createdCount int, deltaBytes int64) error {
	return h.service.host.StructuredBatchQuota(userID, kind, createdCount, deltaBytes)
}
func (h *canvasLibraryHost) StructuredReplacementQuota(userID, kind string, count int, bytes int64) error {
	return h.service.host.StructuredReplacementQuota(userID, kind, count, bytes)
}
func (h *canvasLibraryHost) DeleteUserAssetWithResources(userID, assetID string, expectedStatus ...string) error {
	return h.service.host.DeleteUserAssetWithResources(h.service.effectiveContext(), userID, assetID, expectedStatus...)
}
func (h *canvasLibraryHost) RecordActivity(userID, event string, count int) {
	h.service.host.RecordActivity(userID, event, count)
}

var _ asset.Host = (*canvasLibraryHost)(nil)

// WithHost 返回使用指定 host 的服务副本；host 提供配额、存储锁与资源访问等真实校验。
func (s *Service) WithHost(host Host) *Service {
	if s == nil {
		return New(nil, host)
	}
	next := New(s.repo, host)
	next.cloud = s.cloud
	next.ctx = s.ctx
	if s.library != nil {
		next.library = s.library.WithHost(&canvasLibraryHost{service: next})
	}
	return next
}

// WithRepository 返回绑定到指定仓储（可为事务）的服务副本。
func (s *Service) WithRepository(repo *repository.Repository) *Service {
	if s == nil {
		return New(repo, nil)
	}
	host := s.host
	if binder, ok := host.(interface{ WithRepository(*repository.Repository) Host }); ok {
		host = binder.WithRepository(repo)
	}
	next := New(repo, host)
	next.cloud = s.cloud
	next.ctx = s.ctx
	if s.library != nil {
		next.library = s.library.WithRepository(repo).WithHost(&canvasLibraryHost{service: next})
	}
	return next
}

// SetCloudBackend attaches the direct Cloud-Space persistence backend used in ProfileWeb.
func (s *Service) SetCloudBackend(cloud CloudBackend) {
	if s == nil {
		return
	}
	s.cloud = cloud
}

// HasCloudBackend reports whether canvas reads/writes route through a remote CloudBackend.
func (s *Service) HasCloudBackend() bool {
	return s != nil && s.cloud != nil
}

// WithContext returns a shallow request-scoped view of Service carrying ctx for outbound calls.
func (s *Service) WithContext(ctx context.Context) *Service {
	if s == nil || ctx == nil {
		return s
	}
	copied := *s
	copied.ctx = ctx
	if s.library != nil {
		copied.library = s.library.WithHost(&canvasLibraryHost{service: &copied}).WithContext(ctx)
	}
	return &copied
}

// WithGormTxContext binds the statement context of a GORM tx onto the Service when available.
func (s *Service) WithGormTxContext(tx *gorm.DB) *Service {
	if tx != nil && tx.Statement != nil && tx.Statement.Context != nil {
		return s.WithContext(tx.Statement.Context)
	}
	return s
}

func (s *Service) effectiveContext() context.Context {
	if s != nil && s.ctx != nil {
		return s.ctx
	}
	return context.Background()
}

// CloudOwnedReadyResource resolves a ready resource in the active CloudBackend space.
func (s *Service) CloudOwnedReadyResource(userID, resourceID string) (*model.Resource, error) {
	if s == nil || s.cloud == nil {
		return nil, nil
	}
	return s.cloud.OwnedReadyResource(s.effectiveContext(), userID, resourceID)
}

// LoadCanvasProjectModel loads the canvas project model from CloudBackend or repo.
func (s *Service) LoadCanvasProjectModel(userID, canvasID string) (*model.CanvasProject, error) {
	return s.loadCanvasProjectModel(userID, canvasID)
}

// UserCanvasProjectContext loads a canvas document using the supplied request/team context.
func (s *Service) UserCanvasProjectContext(ctx context.Context, userID, id string) (json.RawMessage, error) {
	return s.WithContext(ctx).UserCanvasProject(userID, id)
}

// HostConfig 聚合组合根注入给画布领域的回调，支持随事务仓储自动重绑。
type HostConfig struct {
	Repo                        *repository.Repository
	EncryptSecret               func(value string) (string, error)
	DecryptSecret               func(value string) (string, error)
	OpenResourceRange           func(userID string, resource *model.Resource, rangeHeader string) (*assets.ResourceStream, error)
	PrepareResourceDelivery     func(userID string, resource *model.Resource, options assets.ResourceDeliveryOptions) (*assets.ResourceDelivery, error)
	LockStorage                 func(fn func() error) error
	ResourcePolicy              func(repo *repository.Repository) (platform.RuntimeResourcePolicy, error)
	DeleteUserAssetWithResource func(ctx context.Context, userID, assetID string, expectedStatus ...string) error
	RecordActivity              func(userID, event string, count int)
}

type configHost struct {
	cfg HostConfig
}

func NewHost(cfg HostConfig) Host {
	return configHost{cfg: cfg}
}

func (h configHost) WithRepository(repo *repository.Repository) Host {
	next := h.cfg
	next.Repo = repo
	return configHost{cfg: next}
}

func (h configHost) EncryptSecret(value string) (string, error) {
	if h.cfg.EncryptSecret == nil {
		return value, nil
	}
	return h.cfg.EncryptSecret(value)
}

func (h configHost) DecryptSecret(value string) (string, error) {
	if h.cfg.DecryptSecret == nil {
		return value, nil
	}
	return h.cfg.DecryptSecret(value)
}

func (h configHost) OpenResourceRange(userID string, resource *model.Resource, rangeHeader string) (*assets.ResourceStream, error) {
	if h.cfg.OpenResourceRange == nil {
		return nil, nil
	}
	return h.cfg.OpenResourceRange(userID, resource, rangeHeader)
}

func (h configHost) PrepareResourceDelivery(userID string, resource *model.Resource, options assets.ResourceDeliveryOptions) (*assets.ResourceDelivery, error) {
	if h.cfg.PrepareResourceDelivery == nil {
		return nil, nil
	}
	return h.cfg.PrepareResourceDelivery(userID, resource, options)
}

func (h configHost) WithStorageLock(fn func() error) error {
	if fn == nil {
		return nil
	}
	if h.cfg.Repo != nil && h.cfg.Repo.HoldsTransaction() {
		return fn()
	}
	if h.cfg.LockStorage == nil {
		return fn()
	}
	return h.cfg.LockStorage(fn)
}

func ApplyDocumentLimitToPolicy(repo *repository.Repository, policy platform.RuntimeResourcePolicy) platform.RuntimeResourcePolicy {
	if repo == nil || repo.DB() == nil || !repo.DB().Migrator().HasTable(&model.SystemSetting{}) {
		return policy
	}
	setting, err := repo.SystemSetting(canvasDocumentLimitSettingKey)
	if err != nil || setting == nil {
		return policy
	}
	parsed, parseErr := strconv.ParseInt(strings.TrimSpace(setting.ValueJSON), 10, 64)
	if parseErr != nil || parsed < 0 || parsed > MaxCanvasDocumentLimitMB {
		return policy
	}
	if parsed == 0 {
		policy.StructuredDataMB = max(policy.StructuredDataMB, MaxCanvasDocumentLimitMB+64)
	} else if parsed+64 > policy.StructuredDataMB && parsed > DefaultCanvasDocumentLimitMB {
		policy.StructuredDataMB = parsed + 64
	}
	return policy
}

func (h configHost) StructuredQuota(userID, kind string, creating bool, deltaBytes int64) error {
	if h.cfg.ResourcePolicy == nil || h.cfg.Repo == nil {
		return nil
	}
	policy, err := h.cfg.ResourcePolicy(h.cfg.Repo)
	if err != nil {
		return err
	}
	if policy.Unlimited {
		return nil
	}
	policy = ApplyDocumentLimitToPolicy(h.cfg.Repo, policy)
	usage, err := h.cfg.Repo.UserStorageUsage(userID)
	if err != nil {
		return err
	}
	return resource.ValidateStructuredStorageQuota(usage, kind, creating, deltaBytes, policy)
}

func (h configHost) StructuredBatchQuota(userID, kind string, createdCount int, deltaBytes int64) error {
	if h.cfg.ResourcePolicy == nil || h.cfg.Repo == nil {
		return nil
	}
	policy, err := h.cfg.ResourcePolicy(h.cfg.Repo)
	if err != nil {
		return err
	}
	if policy.Unlimited {
		return nil
	}
	policy = ApplyDocumentLimitToPolicy(h.cfg.Repo, policy)
	usage, err := h.cfg.Repo.UserStorageUsage(userID)
	if err != nil {
		return err
	}
	return resource.ValidateStructuredCountQuota(usage, kind, createdCount, deltaBytes, policy)
}

func (h configHost) AdmitStructuredQuota(loadUsage func() (repository.UserStorageUsage, error), kind string, creating bool, deltaBytes int64) error {
	if h.cfg.ResourcePolicy == nil || h.cfg.Repo == nil {
		return nil
	}
	policy, err := h.cfg.ResourcePolicy(h.cfg.Repo)
	if err != nil {
		return err
	}
	if policy.Unlimited {
		return nil
	}
	policy = ApplyDocumentLimitToPolicy(h.cfg.Repo, policy)
	if loadUsage == nil {
		return nil
	}
	usage, err := loadUsage()
	if err != nil {
		return err
	}
	return resource.ValidateStructuredStorageQuota(usage, kind, creating, deltaBytes, policy)
}

func (h configHost) StructuredReplacementQuota(userID, kind string, count int, bytes int64) error {
	if h.cfg.ResourcePolicy == nil || h.cfg.Repo == nil {
		return nil
	}
	policy, err := h.cfg.ResourcePolicy(h.cfg.Repo)
	if err != nil {
		return err
	}
	if policy.Unlimited {
		return nil
	}
	policy = ApplyDocumentLimitToPolicy(h.cfg.Repo, policy)
	usage, err := h.cfg.Repo.UserStorageUsage(userID)
	if err != nil {
		return err
	}
	return resource.ValidateStructuredReplacementQuota(usage, kind, count, bytes, policy)
}

func (h configHost) DeleteUserAssetWithResources(ctx context.Context, userID, assetID string, expectedStatus ...string) error {
	if h.cfg.DeleteUserAssetWithResource == nil {
		return nil
	}
	return h.cfg.DeleteUserAssetWithResource(ctx, userID, assetID, expectedStatus...)
}

func (h configHost) RecordActivity(userID, event string, count int) {
	if h.cfg.RecordActivity == nil {
		return
	}
	h.cfg.RecordActivity(userID, event, count)
}

func New(repo *repository.Repository, host Host) *Service {
	if host == nil {
		host = nopHost{}
	}
	s := &Service{repo: repo, host: host}
	if repo != nil && !repo.HoldsTransaction() {
		s.hydrateCanvasDocumentLimitFromDB()
	}
	s.library = asset.NewLibrary(repo, &canvasLibraryHost{service: s})
	return s
}

func (s *Service) Library() *asset.Library {
	if s == nil {
		return asset.NewLibrary(nil, nil)
	}
	if s.library != nil {
		return s.library
	}
	return asset.NewLibrary(s.repo, &canvasLibraryHost{service: s})
}
