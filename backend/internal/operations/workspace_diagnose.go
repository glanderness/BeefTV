package operations

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"infinite-canvas/backend/internal/diagnostics"
	"infinite-canvas/backend/internal/environment"
)

const (
	defaultDiagnoseHours = 24
	maxDiagnoseHours     = 168
	maxDiagnoseFindings  = 12
)

// DiagnosticsHost exposes bounded environment checks and diagnostic bundle
// analysis to the unified operations layer without duplicating root-cause rules.
type DiagnosticsHost interface {
	CheckEnvironment(ctx context.Context, repair bool) environment.Report
	Export(userID string, req diagnostics.ExportRequest) (*diagnostics.Bundle, error)
}

func registerWorkspaceDiagnoseOp(r *Registry) {
	r.Register(Op{
		ID:              "workspace.diagnose",
		Category:        "workspace",
		Summary:         "只读排查本地运行环境与最近任务报错（检查数据目录写入、磁盘空间、FFmpeg/ffprobe、代理配置，并基于最近诊断证据定位失败任务根因与给出修复建议）",
		ReadOnly:        true,
		AssistantCanvas: true,
		NoTurnCanvas:    true,
		Scope:           ScopeWorkspaceRead,
		Params: json.RawMessage(`{
			"type": "object",
			"properties": {
				"projectId": {
					"type": "string",
					"description": "可选画布或项目 ID；不传则排查整个工作区最近记录"
				},
				"taskId": {
					"type": "string",
					"description": "可选任务 ID；传入时重点分析该任务及其关联证据"
				},
				"hours": {
					"type": "integer",
					"minimum": 1,
					"maximum": 168,
					"description": "排查最近多少小时的诊断记录，默认 24 小时，最长 168 小时（7 天）"
				}
			},
			"additionalProperties": false
		}`),
		Handler: opWorkspaceDiagnose,
	})
}

type workspaceDiagnoseArgs struct {
	ProjectID string `json:"projectId"`
	TaskID    string `json:"taskId"`
	Hours     *int   `json:"hours"`
}

func opWorkspaceDiagnose(ctx *Context, raw json.RawMessage) (any, error) {
	if ctx.Diagnostics == nil {
		return nil, Unsupported("diagnostics_unavailable", "当前运行环境不支持工作区诊断排查")
	}
	var args workspaceDiagnoseArgs
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	hours := defaultDiagnoseHours
	if args.Hours != nil {
		if *args.Hours < 1 || *args.Hours > maxDiagnoseHours {
			return nil, InvalidArg("invalid_hours", fmt.Sprintf("hours 必须在 1 到 %d 之间", maxDiagnoseHours))
		}
		hours = *args.Hours
	}
	projectID := strings.TrimSpace(args.ProjectID)
	taskID := strings.TrimSpace(args.TaskID)
	if len(projectID) > 96 || len(taskID) > 96 {
		return nil, InvalidArg("invalid_params", "projectId 或 taskId 长度超出限制")
	}

	envReport := ctx.Diagnostics.CheckEnvironment(ctx.Context, false)
	passedChecks := 0
	envIssues := make([]environment.Check, 0)
	for _, item := range envReport.Checks {
		switch item.Status {
		case "pass", "repaired":
			passedChecks++
		case "skipped":
			// Optional components not installed yet are not faults.
		default:
			envIssues = append(envIssues, item)
		}
	}

	now := time.Now().UTC()
	req := diagnostics.ExportRequest{
		From:      now.Add(-time.Duration(hours) * time.Hour).Format(time.RFC3339),
		To:        now.Format(time.RFC3339),
		ProjectID: projectID,
		TaskID:    taskID,
	}

	findings := make([]diagnostics.Finding, 0)
	analysisWarning := ""
	bundle, err := ctx.Diagnostics.Export(ctx.UserID, req)
	if err != nil {
		analysisWarning = err.Error()
	} else if bundle != nil && len(bundle.Data) > 0 {
		analyzed, analyzeErr := diagnostics.AnalyzeBundle(bundle.Data)
		if analyzeErr != nil {
			analysisWarning = analyzeErr.Error()
		} else {
			findings = analyzed
		}
	}

	confirmedFindings := 0
	actionableInconclusive := 0
	for _, item := range findings {
		if item.Status == "confirmed" {
			confirmedFindings++
		} else if isActionableInconclusiveFinding(item) {
			actionableInconclusive++
		}
	}
	// Prioritize confirmed findings ahead of inconclusive hints before capping so
	// root-cause findings and their recommendations are never dropped.
	slices.SortStableFunc(findings, func(a, b diagnostics.Finding) int {
		return diagnoseFindingPriority(a) - diagnoseFindingPriority(b)
	})
	findingsTruncated := len(findings) > maxDiagnoseFindings
	visibleFindings := findings
	if findingsTruncated {
		visibleFindings = findings[:maxDiagnoseFindings]
	}

	healthy := len(envIssues) == 0 && confirmedFindings == 0 && analysisWarning == ""
	actions := recommendedDiagnosisActions(envIssues, visibleFindings)
	summary := buildDiagnoseSummary(healthy, len(envIssues), confirmedFindings, actionableInconclusive, analysisWarning)

	result := map[string]any{
		"healthy":     healthy,
		"summary":     summary,
		"windowHours": hours,
		"environment": map[string]any{
			"os":           envReport.OS,
			"osVersion":    envReport.OSVersion,
			"arch":         envReport.Arch,
			"totalChecks":  len(envReport.Checks),
			"passedChecks": passedChecks,
			"issues":       envIssues,
		},
		"findings":           visibleFindings,
		"findingsTruncated":  findingsTruncated,
		"recommendedActions": actions,
	}
	if analysisWarning != "" {
		result["analysisWarning"] = analysisWarning
	}
	return result, nil
}

// isActionableInconclusiveFinding filters out expected server-side placeholders
// such as no_confirmed_failure and uncollected client/optional logs so healthy
// workspaces report cleanly while failed/truncated backend collectors surface.
func isActionableInconclusiveFinding(item diagnostics.Finding) bool {
	if item.Reason == "no_confirmed_failure" {
		return false
	}
	if item.Reason == "evidence_incomplete" && len(item.MissingEvidence) > 0 {
		for _, entry := range item.MissingEvidence {
			switch entry {
			case "clientEvents:partial", "clientEvents:unavailable", "bootLog:unavailable", "updateLog:unavailable":
				continue
			default:
				return true
			}
		}
		return false
	}
	return true
}

func diagnoseFindingPriority(item diagnostics.Finding) int {
	switch {
	case item.Status == "confirmed":
		return 0
	case isActionableInconclusiveFinding(item):
		return 1
	default:
		return 2
	}
}

func buildDiagnoseSummary(healthy bool, envIssueCount, confirmedCount, actionableInconclusiveCount int, analysisWarning string) string {
	if healthy {
		if actionableInconclusiveCount == 0 {
			return "工作区运行环境正常，排查时间窗内未发现明确故障记录。"
		}
		return fmt.Sprintf("工作区环境正常，但发现 %d 条待进一步确认的异常线索，请查看 findings 详情。", actionableInconclusiveCount)
	}
	parts := make([]string, 0, 3)
	if envIssueCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 项运行环境异常", envIssueCount))
	}
	if confirmedCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 条已确认故障证据", confirmedCount))
	}
	if analysisWarning != "" {
		parts = append(parts, "诊断日志分析未完整完成")
	}
	return "检测到 " + strings.Join(parts, "、") + "，请按 recommendedActions 逐步处理。"
}

func recommendedDiagnosisActions(envIssues []environment.Check, findings []diagnostics.Finding) []string {
	actions := make([]string, 0, 8)
	seen := make(map[string]struct{})
	add := func(text string) {
		if text == "" {
			return
		}
		if _, exists := seen[text]; exists {
			return
		}
		seen[text] = struct{}{}
		actions = append(actions, text)
	}

	for _, item := range envIssues {
		switch item.ID {
		case "disk-space":
			add("磁盘剩余空间偏低，可先调用 workspace.storage.inspect 扫描可清理缓存与旧导出包，或在「设置 → 存储与缓存」释放空间。")
		case "storage-write":
			add("数据目录写入受阻，请检查当前存储路径读写权限与磁盘只读状态（可通过 canvas.ui.control 打开 settingsSection=\"storage\" 查看）。")
		case "media-tool":
			add("本机缺少可执行 FFmpeg/ffprobe 工具，请从官方安装包重新安装以恢复视频预览与导出能力。")
		case "proxy":
			add("检测到仅配置了自动代理脚本（PAC），建议在「设置 → 网络代理」中改用静态代理或直连模式。")
		case "directory-tmp", "directory-downloads":
			add("本地临时或下载目录缺失，可前往「设置 → 诊断排查」运行环境自检修复或重新启动应用重建目录。")
		default:
			if strings.TrimSpace(item.Detail) != "" {
				add(item.Detail)
			}
		}
	}

	for _, finding := range findings {
		switch {
		case finding.Reason == "clock_skew_or_cert_time":
			add("系统时间可能存在偏差导致 TLS 证书校验失败，请开启操作系统的自动日期与时间同步后重试。")
		case strings.HasPrefix(finding.Stage, "local_render"), strings.HasPrefix(finding.Stage, "local_media"):
			add("属于本地视频处理/时间线合成失败（不会扣上游生图/生视频费用），请用 media.check 检查源素材完整性和编码后重试。")
		case finding.Reason == "local_network_failed":
			add("本机连接外部服务出现网络波动；已有生成任务请优先用 task.wait 继续查询原任务，切勿重复提交造成重复计费。")
		case finding.Reason == "reference_preparation_failed":
			add("参考素材准备阶段失败，请核对参考图/视频是否可读、格式受支持且未损坏后重新连接上传。")
		case finding.Reason == "local_result_failed":
			add("远端模型已返回结果但本机取回/落盘中断，请用 task.get / task.wait 取回原产物，无需重新生成。")
		case finding.Reason == "upstream_request_failed", finding.Reason == "upstream_business_failed":
			add("模型服务端返回错误，可用 workspace.channel.probe 检测渠道连通性，并核对参数约束与账号/渠道额度。")
		case finding.Reason == "media_element_error":
			add("播放器解码媒体出错，可用 media.check 核查该素材文件是否存在损坏或不兼容音视频轨。")
		case finding.Stage == "assistant_host":
			add("内置助手宿主进程启动或运行异常，请在「设置 → 通用设置 / 模型渠道」确认文本模型配置有效。")
		case strings.HasPrefix(finding.Stage, "desktop_boot"):
			add("桌面端曾记录启动失败，请确认数据目录可访问后重启 BeefTV。")
		}
	}
	return actions
}
