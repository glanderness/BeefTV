// 助手面板里所有用户可见文案的唯一来源：机器可读原因、操作名和改动摘要都在这里
// 翻译成用户语。组件只负责排版，不自己拼文案，避免同一种状态在两处写出两句话。
import type { AgentLifecycleEvent, AssistantGenerationProposal, AssistantScriptProposal, AssistantTurnChange } from "@/services/api/agent-assistant";
import { assistantActionLabel, knownAssistantActionLabel } from "./canvas-assistant-actions";
import { l } from "@/i18n";
import { hasCanvasMentionBoundary } from "@/lib/canvas/canvas-mention-boundary";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasNodeData } from "@/types/canvas";
import type { Asset } from "@/stores/use-asset-store";
import { authoritativeNodeOutcome } from "@/lib/canvas/canvas-node-failure-state";

export type AssistantStatusAction = "model-settings" | "retry";

export type AssistantStatusNotice = {
    text: string;
    actionLabel?: string;
    action?: AssistantStatusAction;
    /** 正在启动时要更频繁地复查状态，其余情况按常规节奏。 */
    starting?: boolean;
};

/** 兜底文案：原因缺失或后端给了我们还不认识的值时用这一句。 */
export const ASSISTANT_UNAVAILABLE_FALLBACK = "助手暂时用不了，请稍后再试";

export function assistantStatusNotice(reason: string | undefined): AssistantStatusNotice {
    switch (reason) {
        case "model_not_configured":
        case "model_protocol_unsupported":
            return { text: l("还没有可用的助手模型", "No agent model configured"), actionLabel: l("去模型配置", "Configure Models"), action: "model-settings" };
        case "credential_missing":
            return { text: l("BeefTV 还没连接好", "BeefTV account not connected"), actionLabel: l("去连接", "Connect"), action: "model-settings" };
        case "host_starting":
            return { text: l("助手正在启动…", "Starting agent…"), starting: true };
        case "host_busy":
            return { text: l("配置已更新，当前任务完成后会自动切换", "Settings updated — switching after current task"), starting: true };
        case "host_start_failed":
        case "host_unreachable":
            return { text: l("助手没有启动成功", "Agent failed to start"), actionLabel: l("重试", "Retry"), action: "retry" };
        case "forbidden": case "unauthorized": case "unauthenticated":
            return { text: l("当前页面无法使用创作助手，请在 BeefTV 桌面端打开或刷新页面后重试", "Creative Agent unavailable here. Refresh or open in BeefTV Desktop."), actionLabel: l("重试", "Retry"), action: "retry" };
        case "desktop_token_required":
            return { text: l("当前页面与桌面端连接已失效，请重启 BeefTV 或重新打开窗口", "Desktop connection expired. Restart BeefTV or reopen the window."), actionLabel: l("重试", "Retry"), action: "retry" };
        default:
            return { text: l(ASSISTANT_UNAVAILABLE_FALLBACK, "Agent temporarily unavailable. Please try again."), actionLabel: l("重试", "Retry"), action: "retry" };
    }
}

export {
    assistantActionLabel,
    assistantFailedActionText,
    assistantUnresolvedFailures,
} from "./canvas-assistant-actions";

/**
 * 这一轮改了什么：只数真实落地的对象，不复述用户的选择数量。
 * 没有任何改动时返回 null，卡片整块不出现。
 */
export function assistantChangeSummary(change: AssistantTurnChange | null | undefined): string | null {
    if (!change) return null;
    const parts: string[] = [];
    const changes = change.canvasChanges?.length ? change.canvasChanges : [change];
    const distinctCanvasCount = change.canvasChanges?.length ? new Set(change.canvasChanges.map(item => item.canvasId)).size : 0;
    if (distinctCanvasCount > 1) parts.push(l(`修改了 ${distinctCanvasCount} 个画布`, `Updated ${distinctCanvasCount} canvases`));
    const created = changes.reduce((total, item) => total + (item.createdNodeIds?.length ?? 0), 0);
    const updated = changes.reduce((total, item) => {
        const createdSet = new Set(item.createdNodeIds ?? []);
        return total + (item.updatedNodeIds?.filter(id => !createdSet.has(id)).length ?? 0);
    }, 0);
    const deleted = changes.reduce((total, item) => total + (item.deletedNodeIds?.length ?? 0), 0);
    const edges = changes.reduce((total, item) => total + (item.createdEdgeIds?.length ?? 0), 0);
    const deletedEdges = changes.reduce((total, item) => total + (item.deletedEdgeIds?.length ?? 0), 0);
    if (created > 0) parts.push(l(`新建 ${created} 个节点`, `Created ${created} node${created === 1 ? "" : "s"}`));
    if (updated > 0) parts.push(l(`修改 ${updated} 个节点`, `Updated ${updated} node${updated === 1 ? "" : "s"}`));
    if (deleted > 0) parts.push(l(`删除 ${deleted} 个节点`, `Deleted ${deleted} node${deleted === 1 ? "" : "s"}`));
    if (edges > 0) parts.push(l(`连了 ${edges} 条线`, `Added ${edges} connection${edges === 1 ? "" : "s"}`));
    if (deletedEdges > 0) parts.push(l(`删除 ${deletedEdges} 条线`, `Removed ${deletedEdges} connection${deletedEdges === 1 ? "" : "s"}`));
    if (changes.some(item => item.timelineUpdated)) parts.push(l("修改时间线", "Updated timeline"));
    if (changes.some(item => item.documentUpdated)) parts.push(l("修改画布内容", "Updated canvas"));
    if (!parts.length) return null;
    return parts.join(l("，", ", "));
}

/** 改动卡片要定位的对象：新建的和被改过的都算。 */
export function assistantChangedNodeIds(change: AssistantTurnChange | null | undefined): string[] {
    if (!change) return [];
    const ids = new Set<string>();
    const deleted = new Set(change.deletedNodeIds || []);
    for (const id of change.createdNodeIds || []) if (!deleted.has(id)) ids.add(id);
    for (const id of change.updatedNodeIds || []) if (!deleted.has(id)) ids.add(id);
    return [...ids];
}

export type FormatAssistantMentionOptions = {
    nodes?: readonly CanvasNodeData[];
    references?: readonly CanvasResourceReference[];
    assets?: readonly Asset[];
    targetTitlesById?: ReadonlyMap<string, string>;
    externalAssets?: ReadonlyArray<{ id?: string; title?: string }>;
};

/** 将原始节点与素材引用占位符格式化为用户可读的标签。 */
export function formatAssistantMentionText(text: string, options: FormatAssistantMentionOptions = {}): string {
    if (!text || !text.includes("@[")) return text;
    const { nodes, references, assets, targetTitlesById, externalAssets } = options;
    return text.replace(/@\[(node|asset|external):([^\]\s]+)\]/g, (token, kind: string, id: string, offset: number, source: string) => {
        let label = "";
        if (kind === "node") {
            const matchedNode = nodes?.find((item) => item.id === id);
            const matchedRef = references?.find((item) => item.nodeId === id && !item.assetId && !item.externalAssetId);
            label = matchedNode?.title?.trim()
                || targetTitlesById?.get(id)?.trim()
                || matchedRef?.title?.trim()
                || matchedRef?.label?.trim()
                || "画布节点";
        } else if (kind === "asset") {
            const matchedRef = references?.find((item) => item.assetId === id);
            const matchedAsset = assets?.find((item) => item.id === id);
            label = matchedRef?.title?.trim()
                || matchedRef?.label?.trim()
                || matchedAsset?.title?.trim()
                || "素材";
        } else if (kind === "external") {
            const matchedExternal = externalAssets?.find((item) => item.id === id);
            const matchedRef = references?.find((item) => item.externalAssetId === id);
            label = matchedExternal?.title?.trim()
                || matchedRef?.title?.trim()
                || matchedRef?.label?.trim()
                || "外部素材";
        }
        if (!label) return token;
        const end = offset + token.length;
        return hasCanvasMentionBoundary(source, end) ? `@${label}` : `@${label} `;
    });
}

/** 旧版生成提案的只读归档摘要；不再渲染交互式确认详情或报价。 */
export function assistantArchivedProposalSummary(
    proposal: AssistantGenerationProposal,
    modelDisplayLabel?: string,
): string {
    const targets = proposal.production?.targets?.length
        ? proposal.production.targets
        : proposal.targets?.length
            ? proposal.targets
            : proposal.order?.targetViews || [];
    const count = targets.length || proposal.nodeIds?.length || 0;
    const modelLabel = modelDisplayLabel?.trim() || proposal.model || proposal.modelKey?.split("::").pop() || "";
    const kindLabel = proposal.kind === "video" ? "视频" : proposal.kind === "audio" ? "音频" : proposal.kind === "mixed" ? "素材" : "图片";
    const action = proposal.regenerate ? `原地重做 ${count} 项${kindLabel}` : `${count} 项${kindLabel}方案`;
    return modelLabel && proposal.kind !== "mixed" ? `${action} · ${modelLabel}` : action;
}

/** Match the submitted proposal, including fan-out images; old results on the source node are not receipts. */
export function assistantProposalProgress(proposal: AssistantGenerationProposal, nodes: CanvasNodeData[]) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const outputs = new Map<string, CanvasNodeData>();
    let unknown = false, batchUnverified = false, planned = 0;
    const productionTargets = Array.isArray(proposal.production?.targets) ? proposal.production.targets : null;
    for (const sourceId of new Set(productionTargets?.map(t => t.nodeId) || proposal.nodeIds || [])) {
        const operationId = `proposal:${proposal.proposalId}:${sourceId}`;
        const matches = (node: CanvasNodeData) => {
            const actual = node.metadata?.taskClientOperationId || "";
            return actual === operationId || (actual.startsWith(`${operationId}:`) && /^\d+$/.test(actual.slice(operationId.length + 1)));
        };
        const matched = nodes.filter(matches);
        if (!matched.length) { if (proposal.production) planned++; else unknown = true; continue; }
        const roots = new Set(matched.flatMap(node => (node.metadata?.isBatchRoot || node.metadata?.generationOutputNodeIds?.includes(node.id)) ? [node.id] : node.metadata?.batchRootId ? [node.metadata.batchRootId] : []));
        if (roots.size) {
            for (const rootId of roots) {
                const root = byId.get(rootId);
                // Layout children and count are editable; only the original submission
                // targets can establish that every output has reached a terminal state.
                const expected = root?.metadata?.generationOutputNodeIds;
                const children = expected?.length ? expected : root?.metadata?.batchChildIds;
                if (!expected?.length) { unknown = true; batchUnverified = true; }
                if (!children?.length) { unknown = true; batchUnverified = true; continue; }
                for (const childId of children) {
                    const child = byId.get(childId);
                    if (!child || !matches(child)) { unknown = true; batchUnverified = true; continue; }
                    outputs.set(child.id, child);
                }
            }
        } else {
            // Indexed submissions without their batch root cannot tell us the expected count.
            if (matched.length !== 1 || matched[0].metadata?.taskClientOperationId !== operationId) unknown = true;
            for (const node of matched) outputs.set(node.id, node);
        }
    }
    let complete = 0, failed = 0, pending = planned, retrieving = 0;
    for (const node of outputs.values()) {
        const meta = node.metadata || {};
        const phase = authoritativeNodeOutcome(meta)?.phase;
        const bound = meta.status === "success" && Boolean(meta.content || meta.storageKey);
        if (phase === "running" || phase === "fetching" || phase === "retrievable") {
            pending++;
        } else if (phase === "ready") {
            if (bound) complete++;
            else pending++;
        } else if (phase === "failed") {
            failed++;
        } else if (meta.taskStatus === "failed" || meta.taskStatus === "cancelled" || meta.status === "error") {
            failed++;
        } else if (meta.taskStatus === "succeeded") {
            if (bound) complete++;
            else retrieving++;
        } else if (meta.taskStatus === "queued" || meta.taskStatus === "running" || meta.generationSubmissionState === "submitting") {
            pending++;
        } else {
            unknown = true;
        }
    }
    const ready = !unknown && outputs.size > 0 && pending === 0 && retrieving === 0;
    const phase: "pending" | "unverified" | "done" | "partial_failed" | "failed" = unknown
        ? "unverified"
        : pending > 0 || retrieving > 0 || outputs.size === 0
            ? "pending"
            : failed > 0 && complete === 0
                ? "failed"
                : failed > 0
                    ? "partial_failed"
                    : "done";
    const visibleResults = failed ? `${complete} 个结果已就绪，${failed} 个结果因任务失败或取消而未生成。` : `${complete}/${outputs.size} 个可见结果已就绪。`;
    const text = unknown ? batchUnverified ? `${visibleResults} 其余结果请以画布为准。` : "部分任务状态更新中，请稍候查看。"
        : pending ? `生成中，${complete}/${outputs.size + planned} 个结果已就绪。`
        : retrieving ? `${complete}/${outputs.size} 个结果已就绪，其余结果取回中。`
        : failed ? `${complete} 个结果已就绪，${failed} 个结果因任务失败或取消而未生成。`
        : proposal.production ? `${complete} 个素材已保存，后续进度见助手消息。` : `${complete} 个结果已就绪，可以请助手检查。`;
    return { ready, phase, complete, failed, text, nodeIds: [...outputs.keys()] };
}

export const ASSISTANT_CHECK_RESULTS_PROMPT = "检查这次生成的结果是否符合对应分镜要求，再继续不需要我确认的步骤。先查看已有产物，保留成功结果；如果有失败，说明原因和调整建议，不要重复提交已开始的生成任务。";

export function appendAssistantDraft(draft: string, prompt: string) {
    if (draft.includes(prompt)) return draft;
    return draft.trim() ? `${draft}\n\n${prompt}` : prompt;
}

export const ASSISTANT_STARTER_PROMPTS = [
    "把剧本拆成分镜草案",
    "给选中的镜头补充景别和情绪",
    "整理画布并按顺序连线",
    "检查哪些镜头还缺参考图",
];

export const ASSISTANT_ATTACHMENT_LIMIT = 16;

const ASSISTANT_TOOL_ACTIVITY: Record<string, [string, string]> = {
    media_overview: ["正在读取素材概要。", "已读取素材概要"],
    media_inspect: ["正在检查选定素材。", "已读取选定素材"],
    media_review: ["正在调用审片模型复核画面与音轨。", "已完成审片复核"],
    media_analyze_facts: ["正在分析音视频素材细节。", "已分析音视频素材细节"],
    media_compile_facts: ["正在汇总素材结构与分镜线索。", "已汇总素材结构与分镜线索"],
    media_transcribe: ["正在转写音视频字幕。", "已完成字幕转写"],
    media_check: ["正在检查黑屏、音轨和文件信息。", "已检查媒体文件信息"],
    media_quota: ["正在查询云端媒体处理额度。", "已查询云端媒体处理额度"],
    canvas_get: ["正在读取画布。", "已读取画布"],
    canvas_digest: ["正在读取画布摘要。", "已读取画布摘要"],
    canvas_search: ["正在查找画布节点。", "已查找画布节点"],
    model_catalog: ["正在查看可用模型和报价。", "已读取模型目录"],
    generation_estimate: ["正在估算生成费用。", "已完成费用估算"],
    asset_list: ["正在查看素材库与主体卡。", "已查看素材库"],
    asset_get: ["正在读取素材详情。", "已读取素材"],
    asset_entity_upsert: ["正在创建或更新主体卡。", "已更新主体卡"],
    project_bible_get: ["正在读取项目创作设定集。", "已读取创作设定集"],
    project_bible_update: ["正在更新项目创作设定集。", "已更新创作设定集"],
    canvas_style_set: ["正在设置当前画布画风。", "已更新画布画风"],
    project_canvas_search: ["正在查找同项目画布。", "已查找同项目画布"],
    project_media_search: ["正在查找同项目素材。", "已查找同项目素材"],
    canvas_nodes_create: ["正在创建画布节点。", "已创建画布节点"],
    canvas_nodes_configure: ["正在配置生成参数。", "已配置生成参数"],
    canvas_node_configure: ["正在配置生成参数。", "已配置生成参数"],
    canvas_node_update: ["正在更新画布内容。", "已更新画布内容"],
    canvas_node_delete: ["正在删除画布节点。", "已删除画布节点"],
    canvas_nodes_move: ["正在批量移动画布节点。", "已批量移动画布节点"],
    canvas_edge_create: ["正在连接参考素材。", "已连接参考素材"],
    canvas_edges_create: ["正在批量连接参考素材。", "已批量连接参考素材"],
    canvas_edges_delete: ["正在批量删除连线。", "已批量删除连线"],
    canvas_node_bind_asset: ["正在关联素材到节点。", "已关联素材到节点"],
    canvas_video_extract_frames: ["正在抽取视频关键帧。", "已抽取视频关键帧"],
    canvas_video_separate_audio: ["正在分离视频音轨。", "已分离视频音轨"],
    canvas_video_add_label: ["正在添加合规角标。", "已添加合规角标"],
    canvas_video_split_shots: ["正在自动拆解视频分镜。", "已拆解视频分镜"],
    canvas_video_proof_reel: ["正在生成制作过程证明视频。", "已生成制作过程证明视频"],
    canvas_image_split_grid: ["正在拆分多宫格图片。", "已拆分多宫格图片"],
    canvas_media_upscale: ["正在提升画面清晰度。", "已完成画面超分"],
    canvas_video_smart_erase: ["正在智能擦除视频水印或字幕。", "已完成智能擦除"],
    canvas_script_prepare: ["正在编写分镜表与分镜草案。", "已准备好分镜表"],
    canvas_script_rows_append: ["正在编排分镜。", "已编排分镜"],
    canvas_script_row_update: ["正在更新分镜。", "已更新分镜"],
    canvas_timeline_update: ["正在安排剪辑时间线。", "已保存剪辑时间线"],
    canvas_timeline_render: ["正在提交成片合成。", "已提交成片合成"],
    canvas_timeline_deliver: ["正在合成视频并保存可编辑工程。", "已完成交付操作"],
    studio_editor_review: ["正在请独立剪辑师审片并规划精剪。", "独立剪辑师已完成审片与精剪建议"],
    canvas_project_export: ["正在导出可编辑工程。", "已完成工程导出"],
    canvas_generation_propose: ["正在准备生成方案。", "已准备生成方案"],
    canvas_generation_submit: ["正在提交生成任务。", "已提交生成任务"],
    canvas_generation_regenerate: ["正在重新提交生成任务。", "已重新提交生成任务"],
    director_stage_create: ["正在创建 3D 导演片场。", "已创建 3D 导演片场"],
    director_cast_block: ["正在安排片场角色与道具走位。", "已更新片场走位"],
    director_camera_direct: ["正在调整片场机位与运镜。", "已更新片场运镜"],
    director_stage_inspect: ["正在检查 3D 片场构图与俯视图。", "已检查 3D 片场构图"],
    director_export_pack: ["正在导出片场首帧与成片草稿。", "已导出片场草稿"],
    director_prop_generate_3d: ["正在用混元 3D 生成片场道具。", "已生成 3D 片场道具"],
    task_wait: ["正在等待生成任务完成。", "生成任务已结束"],
    task_get: ["正在查看任务状态。", "已读取任务状态"],
    web_search: ["正在联网检索参考资料。", "已完成资料检索"],
    web_fetch: ["正在读取参考网页内容。", "已读取参考网页"],
    agent_guide: ["正在查看工作区能力说明。", "已查看能力说明"],
    skill_script_run: ["正在准备技能脚本。", "已完成技能脚本操作"],
    workspace_diagnose: ["正在诊断工作区环境与报错。", "已完成工作区诊断"],
    workspace_storage_inspect: ["正在扫描工作区存储占用。", "已扫描工作区存储占用"],
    workspace_storage_cleanup: ["正在清理工作区存储空间。", "已完成工作区存储清理"],
    workspace_cloud_sync_status: ["正在查看云同步状态。", "已查看云同步状态"],
    workspace_cloud_sync_list: ["正在查看云同步画布列表。", "已读取云同步画布列表"],
    workspace_cloud_sync_push: ["正在上传画布到云端。", "已上传画布到云端"],
    workspace_cloud_sync_pull: ["正在从云端拉取画布。", "已拉取云端画布"],
    workspace_cloud_sync_revisions: ["正在查看云端历史版本。", "已读取云端历史版本"],
    workspace_cloud_sync_restore: ["正在恢复云端历史版本。", "已恢复云端历史版本"],
    workspace_cloud_sync_remove: ["正在将画布移出云端。", "已将画布移出云端"],
    workspace_cloud_sync_purge_trash: ["正在清空云端回收站。", "已清空云端回收站"],
    workspace_cloud_sync_preferences: ["正在同步个人偏好与助手指令。", "已同步个人偏好"],
    workspace_cloud_sync_set_space: ["正在切换工作空间与算力余额池。", "已切换工作空间"],
};

const ASSISTANT_TOOL_ACTIVITY_EN: Record<string, [string, string]> = {
    web_search: ["Searching the web for references.", "Web search complete"],
    web_fetch: ["Reading reference webpage.", "Webpage fetched"],
    canvas_get: ["Inspecting the canvas.", "Canvas inspected"],
    canvas_nodes_create: ["Creating canvas nodes.", "Nodes created"],
    canvas_node_update: ["Updating canvas node.", "Node updated"],
    canvas_generation_propose: ["Preparing generation plan.", "Generation plan ready"],
    canvas_generation_submit: ["Submitting generation task.", "Generation submitted"],
    canvas_timeline_update: ["Updating editing timeline.", "Timeline saved"],
    canvas_timeline_render: ["Rendering final video.", "Render submitted"],
    canvas_timeline_deliver: ["Rendering video and saving project.", "Delivery complete"],
    studio_editor_review: ["Independent editor reviewing raw takes and cut points.", "Independent editor cut sheet ready"],
    task_wait: ["Waiting for generation task to finish.", "Task finished"],
    task_get: ["Checking task status.", "Task status read"],
};

/** 只显示官方活动和已核对的操作回执，不把工具完成等同于创作质量验收。 */
export function assistantLifecycleText(event: Pick<AgentLifecycleEvent, "phase" | "toolName" | "success" | "stage" | "saved" | "total" | "ahead" | "estimatedWaitSec"> | string | null | undefined): string | null {
    const phase = typeof event === "string" ? event : event?.phase;
    switch (phase) {
        case "takeover": return l("你已接管画布，助手已暂停等待。", "You have control — assistant paused.");
        case "decision_card": return l("等待你确认选择…", "Waiting for your selection…");
        case "business": {
            if (!event || typeof event === "string") return null;
            const hasCount = Number.isSafeInteger(event.total) && event.total! > 0 && event.total! <= 1000 &&
                Number.isSafeInteger(event.saved) && event.saved! >= 0 && event.saved! <= event.total!;
            const count = hasCount
                ? l(` ${event.saved}/${event.total} 个任务的结果已保存。`, ` ${event.saved}/${event.total} task results saved.`)
                : "";
            switch (event.stage) {
                case "processing": return l(`正在生成素材。${count}`, `Generating media.${count}`);
                case "downloading": return l(`正在取回生成结果。${count}`, `Downloading generated results.${count}`);
                case "saving": return l(`生成已有结果，正在保存文件。${count}`, `Saving generated files.${count}`);
                case "saved": return l("文件已保存，正在继续处理。", "Files saved — continuing.");
                case "binding": return l("文件已保存，正在更新画布。", "Files saved — updating canvas.");
                case "rendering": return l("正在合成视频。", "Rendering video.");
                case "exporting": return l("视频已可用，正在导出可编辑工程。", "Video ready — exporting editable project.");
                case "checking": return l("正在检查时间线。", "Checking timeline.");
                case "observation_unavailable": return l("原任务已保留，进度暂时无法读取。", "Task is still running, progress temporarily unavailable.");
                default: return null;
            }
        }
        case "tool": case "tool_end": {
            const tool = typeof event === "string" ? "" : (event?.toolName?.trim().replaceAll(".", "_") || "");
            const zhActivity = (Object.hasOwn(ASSISTANT_TOOL_ACTIVITY, tool) ? ASSISTANT_TOOL_ACTIVITY[tool] : undefined) || (() => {
                if (tool.startsWith("mcp__")) {
                    const label = assistantActionLabel(tool);
                    return [`正在${label}。`, `已完成${label}`] as [string, string];
                }
                const known = knownAssistantActionLabel(tool);
                return known ? [`正在${known}。`, `已完成${known}`] as [string, string] : undefined;
            })();
            const enActivity = Object.hasOwn(ASSISTANT_TOOL_ACTIVITY_EN, tool) ? ASSISTANT_TOOL_ACTIVITY_EN[tool] : undefined;
            if (!zhActivity && !enActivity) return null;
            if (phase === "tool") return l(zhActivity?.[0] || "正在处理…", enActivity?.[0] || "Working…");
            return typeof event !== "string" && event?.success === true
                ? l(`${zhActivity?.[1] || "已完成"}，正在继续制作。`, `${enActivity?.[1] || "Step done"} — continuing.`)
                : l("正在核对操作结果，继续处理。", "Verifying result and continuing.");
        }
        case "compaction":
            return l("正在整理对话内容，方便继续。", "Compacting earlier turns to keep context clean.");
        case "approval":
            return l("等待你确认继续执行。", "Waiting for your approval to continue.");
        case "retry":
            return l("模型暂时没响应，正在再试一次。", "Model did not respond — retrying.");
        case "queued": {
            if (!event || typeof event === "string") return l("正在排队，即将开始处理…", "Queued, starting shortly…");
            const ahead = Number.isSafeInteger(event.ahead) && event.ahead! > 0 ? event.ahead! : 0;
            const eta = Number.isSafeInteger(event.estimatedWaitSec) && event.estimatedWaitSec! > 0
                ? l(`（预计约 ${event.estimatedWaitSec} 秒）`, ` (~${event.estimatedWaitSec}s)`) : "";
            return ahead > 0 ? l(`当前创作人数较多，前方排队 ${ahead} 位${eta}…`, `Queue position: ${ahead} ahead${eta}…`) : l("正在排队，即将开始处理…", "Queued, starting shortly…");
        }
        default:
            return null;
    }
}

/** 这里只提供继续对话入口，不重发原请求，也不保证后台任务已恢复。 */
export function assistantTurnCanContinue(reason: string | null | undefined): boolean {
    return [
        "turn_timeout",
        "turn_interrupted",
        "turn_request_budget_exhausted",
        "turn_tool_step_budget_exhausted",
        "partial_output_stream_interrupted",
        "model_output_truncated",
        "stream_ended_without_finish_reason",
        "upstream_eof_before_first_byte",
        "stream_idle_timeout",
        "provider_rate_limited",
        "provider_unavailable",
        "model_request_failed",
        "model_error",
        "model_network_error",
        "provider_error",
    ].includes(reason || "");
}

export const ASSISTANT_CONTINUE_PROMPT = "继续完成上一步（保留画布已有结果，勿重复创建）。";

export function getAssistantContinuePrompt(): string {
    return l(
        "继续完成上一步（保留画布已有结果，勿重复创建）。",
        "Continue from the previous step (keep existing canvas results; do not recreate them).",
    );
}
export const ASSISTANT_UNDONE_INCOMPLETE_TEXT = "这一轮未完成，已经产生的画布改动已撤销。";

const REASONING_TAG_PREFIXES = ["</thinking>", "<thinking>", "</think>", "<think>"];

function stripDanglingReasoningTag(text: string) {
    const start = text.lastIndexOf("<");
    return start >= 0 && REASONING_TAG_PREFIXES.some((tag) => tag.startsWith(text.slice(start).toLowerCase()))
        ? text.slice(0, start) : text;
}

/**
 * 官方会话把推理放在独立的 thinking 块里，不进入回复。
 * 有的模型仍把 <thinking> 或 <think> 直接写进正文；那是草稿，不是给用户的话。
 * 代码示例里的同名标记保留。未闭合的思考区块隐藏到正文末尾，不猜测答案起点。
 */
export function assistantVisibleReply(text: string): string {
    const tokens = /\x60+|~{3,}|<\/?(?:think|thinking)>/gi;
    const reasoning: string[] = [];
    let output = "";
    let index = 0;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        if (!reasoning.length) output += text.slice(index, token.index);
        const marker = token[0];
        index = tokens.lastIndex;
        if (marker[0] === "\x60" || marker[0] === "~") {
            const delimiters = new RegExp(`${marker[0]}+`, "g");
            delimiters.lastIndex = index;
            let end = delimiters.exec(text);
            while (end && (marker.length >= 3 ? end[0].length < marker.length : end[0].length !== marker.length)) {
                end = delimiters.exec(text);
            }
            index = end ? delimiters.lastIndex : text.length;
            if (!reasoning.length) output += text.slice(token.index, index);
            tokens.lastIndex = index;
        } else if (marker[1] !== "/") {
            reasoning.push(marker.slice(1, -1).toLowerCase());
        } else if (reasoning.at(-1) === marker.slice(2, -1).toLowerCase()) {
            reasoning.pop();
        }
    }
    if (!reasoning.length) output += stripDanglingReasoningTag(text.slice(index));
    return output.trim();
}

export function assistantScriptInterpreterLabel(interpreter: AssistantScriptProposal["interpreter"]): string {
    switch (interpreter) {
        case "python3":
            return "Python 3";
        case "bash":
            return "Bash";
        case "node":
            return "Node.js";
        default:
            return String(interpreter || "");
    }
}

export function assistantScriptProposalLines(proposal: AssistantScriptProposal, awaitingConfirmation = true): string[] {
    const skillTitle = proposal.version ? `${proposal.skillName}（${proposal.version}）` : proposal.skillName;
    const lines = [
        `运行技能脚本 · ${skillTitle}`,
        `脚本路径：${proposal.scriptPath}`,
        `运行方式：${assistantScriptInterpreterLabel(proposal.interpreter)}`,
        `启动参数：${proposal.args?.length ? proposal.args.join(" ") : "无"}`,
    ];
    if (proposal.hasStdin && proposal.stdinPreview) {
        lines.push(`标准输入：${proposal.stdinPreview}`);
    }
    if (proposal.note?.trim()) {
        lines.push(`说明：${proposal.note.trim()}`);
    }
    if (awaitingConfirmation) {
        lines.push(`在独立临时目录中运行，限时 ${proposal.timeoutSec || 120} 秒，不会修改已安装的技能文件，也不会读取你的模型密钥。`);
    }
    return lines;
}

export function assistantScriptResultStatusText(proposal: AssistantScriptProposal): string {
    const result = proposal.result;
    if (!result) {
        if (proposal.status === "running") return "正在运行脚本…";
        if (proposal.status === "cancelled") return "已停止运行";
        if (proposal.status === "failed") return "运行未成功";
        if (proposal.status === "completed") return "已完成";
        return "待确认";
    }
    const seconds = Math.max(0.1, Math.round((result.durationMs || 0) / 100) / 10);
    if (result.cancelled || proposal.status === "cancelled") return `已停止运行（耗时 ${seconds} 秒）`;
    if (result.timedOut) return `运行超时（限时 ${proposal.timeoutSec || 120} 秒）`;
    if (result.exitCode === 0 && proposal.status === "completed") return `已完成（耗时 ${seconds} 秒）`;
    return `运行未成功（退出码 ${result.exitCode}，耗时 ${seconds} 秒）`;
}

export const contextSkillHint = "适合当前素材";
