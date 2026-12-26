package skills

import (
	"context"

	"infinite-canvas/backend/internal/repository"
)

// Service 是技能域入口。组合根注入仓库、数据目录和后台循环，禁止 import internal/app。
type Service struct {
	repo                  *repository.Repository
	dataDir               string
	runWorkerLoop         func(func(context.Context)) bool
	scriptState           *scriptRuntimeState
	verifiedCache         *skillArchiveVerifyCache
	remoteExecutor        RemoteScriptExecutor
	disableLocalExecution bool
}

// SetRemoteScriptExecutor configures an isolated remote sandbox executor for
// skill scripts (used by ProfileWeb so scripts never execute on the web host).
func (s *Service) SetRemoteScriptExecutor(exec RemoteScriptExecutor) {
	if s == nil {
		return
	}
	s.remoteExecutor = exec
}

// SetDisableLocalScriptExecution unconditionally blocks local subprocess
// execution of skill scripts (fail-closed guard for ProfileWeb).
func (s *Service) SetDisableLocalScriptExecution(disabled bool) {
	if s == nil {
		return
	}
	s.disableLocalExecution = disabled
}

func New(repo *repository.Repository, dataDir string, runWorkerLoop func(func(context.Context)) bool) *Service {
	if runWorkerLoop == nil {
		runWorkerLoop = func(func(context.Context)) bool { return false }
	}
	return &Service{
		repo:          repo,
		dataDir:       dataDir,
		runWorkerLoop: runWorkerLoop,
		scriptState:   newScriptRuntimeState(),
		verifiedCache: newSkillArchiveVerifyCache(),
	}
}

func (s *Service) WithRepo(repo *repository.Repository) *Service {
	if s == nil {
		return New(repo, "", nil)
	}
	clone := *s
	clone.repo = repo
	if clone.scriptState == nil {
		clone.scriptState = newScriptRuntimeState()
	}
	if clone.verifiedCache == nil {
		clone.verifiedCache = newSkillArchiveVerifyCache()
	}
	return &clone
}
