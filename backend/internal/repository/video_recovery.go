package repository

import (
	"strings"
	"time"

	"infinite-canvas/backend/internal/model"
)

// FailedVideosForRecovery returns failed video and upscale tasks that still have
// an upstream task receipt (or uncertain submission stage) and have not yet
// converged to no_result or unrecoverable, or whose BeefTV usage_state is still pending.
func (r *Repository) FailedVideosForRecovery(afterID string, limit int) ([]model.Task, error) {
	var tasks []model.Task
	pendingUsage := model.PendingMediaUsageStates()
	pendingBilling := model.PendingMediaBillingStates()
	err := r.db.Where("tasks.id > ? AND (tasks.status = ? OR (tasks.status = ? AND (LOWER(TRIM(beef_usage_state)) IN ? OR LOWER(TRIM(beef_billing_state)) IN ?))) AND tasks.stage <> ?",
		afterID, model.TaskStatusFailed, model.TaskStatusCancelled, pendingUsage, pendingBilling, model.TaskStageRecoveryStopped).
		Where("(tasks.type = ? OR tasks.type LIKE ? OR "+upscaleTaskPredicateForDialect(r.Dialect())+" OR (tasks.type = 'canvas_audio' AND EXISTS (SELECT 1 FROM image_submissions s WHERE s.task_id = tasks.id AND s.user_id = tasks.user_id AND s.query_cipher <> '')))", "canvas_video", "video_%").
		Where("((recovery_outcome IS NULL OR recovery_outcome = '') OR LOWER(TRIM(beef_usage_state)) IN ? OR LOWER(TRIM(beef_billing_state)) IN ?) AND (next_poll_at IS NULL OR next_poll_at <= ?)", pendingUsage, pendingBilling, time.Now()).
		Where(`provider_request_id <> '' OR stage = 'submission_unknown' OR EXISTS (SELECT 1 FROM api_call_logs l WHERE l.task_id = tasks.id AND l.user_id = tasks.user_id AND l.provider_request_id <> '') OR (SELECT a.dispatch_state FROM route_attempts a WHERE a.task_id = tasks.id AND a.route_run = tasks.route_run ORDER BY a.attempt_number DESC, a.id ASC LIMIT 1) = 'submission_unknown' OR EXISTS (SELECT 1 FROM image_submissions s JOIN route_attempts a ON a.id = s.attempt_id WHERE s.task_id = tasks.id AND s.user_id = tasks.user_id AND a.route_run = tasks.route_run AND s.query_cipher <> '' AND s.send_count > 0)`).
		Order("tasks.id ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}

// FinishFailedVideoRecovery records recovery_outcome and/or next_poll_at for a
// leased failed video/upscale task without changing status or route_run.
func (r *Repository) FinishFailedVideoRecovery(task model.Task, outcome *string, nextPollAt *time.Time) error {
	updates := map[string]any{
		"recovery_outcome": outcome,
		"next_poll_at":     nextPollAt,
		"updated_at":       time.Now(),
	}
	if task.ProviderRequestID != "" {
		updates["provider_request_id"] = task.ProviderRequestID
	}
	if task.BeefUsageState != nil && !(task.Status == model.TaskStatusCancelled && strings.EqualFold(strings.TrimSpace(*task.BeefUsageState), "completed")) {
		updates["beef_usage_state"] = *task.BeefUsageState
	}
	if task.BeefReconcileDeadline != nil {
		updates["beef_reconcile_deadline"] = *task.BeefReconcileDeadline
	} else if task.BeefUsageState != nil {
		updates["beef_reconcile_deadline"] = nil
	}
	result := r.taskLeaseWriter(r.db.Model(&model.Task{}), task.LeaseOwner).
		Where("id = ? AND user_id = ? AND status IN ? AND route_run = ?", task.ID, task.UserID, []model.TaskStatus{model.TaskStatusFailed, model.TaskStatusCancelled}, task.RouteRun).
		Updates(updates)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	r.notifyTaskChanged(task.ID)
	return nil
}

func (r *Repository) UpdateTaskBeefVideoSettlement(taskID string, usageState *string, reconcileDeadline *string) error {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" || (usageState == nil && reconcileDeadline == nil) {
		return nil
	}
	now := time.Now()
	// Never let a poll/observer overwrite pending usage to "completed" on a
	// running or cancelled task before SaveTaskCompletion commits the media.
	if usageState != nil && strings.EqualFold(strings.TrimSpace(*usageState), "completed") {
		if reconcileDeadline != nil {
			dlUpdates := map[string]any{"updated_at": now}
			if trimmed := strings.TrimSpace(*reconcileDeadline); trimmed == "" {
				dlUpdates["beef_reconcile_deadline"] = nil
			} else {
				dlUpdates["beef_reconcile_deadline"] = trimmed
			}
			if err := r.db.Model(&model.Task{}).Where("id = ?", taskID).Updates(dlUpdates).Error; err != nil {
				return err
			}
		}
		fenced := map[string]any{"beef_usage_state": "completed", "updated_at": now}
		if reconcileDeadline == nil {
			fenced["beef_reconcile_deadline"] = nil
		}
		if err := r.db.Model(&model.Task{}).Where("id = ? AND status NOT IN ?", taskID, []model.TaskStatus{model.TaskStatusRunning, model.TaskStatusCancelled}).Updates(fenced).Error; err != nil {
			return err
		}
		r.notifyTaskChanged(taskID)
		return nil
	}
	updates := map[string]any{"updated_at": now}
	if usageState != nil {
		normalized := strings.ToLower(strings.TrimSpace(*usageState))
		updates["beef_usage_state"] = normalized
		if !pendingVideoUsage(normalized) && reconcileDeadline == nil {
			updates["beef_reconcile_deadline"] = nil
		}
	}
	if reconcileDeadline != nil {
		trimmed := strings.TrimSpace(*reconcileDeadline)
		if trimmed == "" {
			updates["beef_reconcile_deadline"] = nil
		} else {
			updates["beef_reconcile_deadline"] = trimmed
		}
	}
	if err := r.db.Model(&model.Task{}).Where("id = ?", taskID).Updates(updates).Error; err != nil {
		return err
	}
	r.notifyTaskChanged(taskID)
	return nil
}

func pendingVideoUsage(state string) bool {
	return model.IsPendingMediaUsage(state)
}

// ResetTaskRecoveryBackoff clears next_poll_at (and resumes recovery_stopped)
// on a failed task so an explicit POST /api/tasks/:id/recover can immediately
// re-run free recovery.
func (r *Repository) ResetTaskRecoveryBackoff(userID, taskID string) error {
	now := time.Now()
	if err := r.db.Model(&model.Task{}).
		Where("id = ? AND user_id = ? AND status = ? AND stage = ?", taskID, userID, model.TaskStatusFailed, model.TaskStageRecoveryStopped).
		Updates(map[string]any{"stage": "submission_unknown", "next_poll_at": nil, "updated_at": now}).Error; err != nil {
		return err
	}
	return r.db.Model(&model.Task{}).
		Where("id = ? AND user_id = ? AND status = ?", taskID, userID, model.TaskStatusFailed).
		Updates(map[string]any{"next_poll_at": nil, "updated_at": now}).Error
}
