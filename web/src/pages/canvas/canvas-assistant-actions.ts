// 助手工具调用的用户语标签、目标键与未解决失败归并：统一归一化 `.` 与 `_` 工具名，避免双写分支。
import { l } from "@/i18n";
import type { AgentToolCall } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";

export function normalizeAssistantToolName(tool: string | undefined): string {
    return (tool || "").trim().replace(/\./g, "_");
}

const CUA_DRIVER_LABELS: Record<string, string> = {
    list_apps: "查看本机软件",
    list_windows: "查找外部软件窗口",
    get_window_state: "查看外部软件画面",
    zoom: "查看外部软件画面",
    get_desktop_state: "查看桌面画面",
    get_browser_state: "查看浏览器页面",
    verify_state: "复核软件窗口状态",
    check_permissions: "检查本机操控权限",
    health_report: "检查本机操控权限",
    launch_app: "后台打开外部软件",
    run_steps: "执行外部软件操作步骤",
    run_script: "执行外部软件操作步骤",
    click: "操作外部软件界面",
    double_click: "操作外部软件界面",
    right_click: "操作外部软件界面",
    drag: "操作外部软件界面",
    scroll: "操作外部软件界面",
    type_text: "操作外部软件界面",
    set_value: "操作外部软件界面",
    press_key: "操作外部软件界面",
    hotkey: "操作外部软件界面",
    invoke_menu: "操作外部软件界面",
    set_window_frame: "操作外部软件界面",
};

const TOOL_LABELS: Record<string, string> = {
    asset_organize: "整理素材库",
    media_overview: "浏览素材",
    media_inspect: "查看和听取素材",
    media_review: "审片复核画面与音轨",
    media_analyze_facts: "分析音视频素材细节",
    media_compile_facts: "汇总素材结构与分镜线索",
    media_transcribe: "转写音视频字幕",
    media_check: "检查媒体文件",
    media_quota: "查询云端媒体处理额度",
    canvas_digest: "读取画布摘要",
    canvas_nodes_create: "新建节点",
    canvas_nodes_configure: "配置生成参数",
    canvas_node_configure: "配置生成参数",
    canvas_node_update: "修改节点",
    canvas_node_delete: "删除节点",
    canvas_timeline_update: "修改时间线",
    canvas_timeline_render: "合成成片",
    canvas_timeline_deliver: "合成并导出工程",
    canvas_edge_create: "连线",
    canvas_edges_create: "连线",
    canvas_edge_delete: "移除连线",
    canvas_edges_delete: "移除连线",
    canvas_node_move: "调整节点位置",
    canvas_nodes_move: "调整节点位置",
    canvas_get: "读取画布",
    canvas_search: "读取画布",
    canvas_generation_propose: "准备生成",
    canvas_generation_submit: "生成素材",
    canvas_generation_regenerate: "重新生成素材",
    generation_estimate: "估算生成费用",
    canvas_node_bind_asset: "关联素材",
    canvas_create: "新建画布",
    canvas_style_set: "设置画布画风",
    canvas_video_extract_frames: "抽取视频关键帧",
    canvas_video_separate_audio: "分离视频音轨",
    canvas_video_add_label: "添加合规角标",
    canvas_video_split_shots: "自动拆解视频分镜",
    canvas_video_proof_reel: "生成制作过程证明视频",
    canvas_image_split_grid: "拆分多宫格图片",
    canvas_media_upscale: "提升画面清晰度",
    canvas_video_smart_erase: "智能擦除视频水印或字幕",
    canvas_project_export: "导出工程",
    task_wait: "等待生成任务完成",
    task_get: "查看任务状态",
    task_cancel: "取消任务",
    web_search: "联网检索参考资料",
    web_fetch: "读取参考网页内容",
    agent_guide: "查看工作区能力说明",
    file_read: "读取文件",
    file_export: "导出交付文件",
    project_bible_get: "读取创作设定集",
    project_bible_update: "更新创作设定集",
    business_list: "调用工作区接口",
    business_call: "调用工作区接口",
    skill_script_run: "运行技能脚本",
    workspace_settings_get: "读取工作区设置",
    workspace_settings_update: "修改工作区设置",
    workspace_account_activity: "查询账户余额与消费退差明细",
    workspace_diagnose: "诊断工作区环境与报错",
    workspace_storage_inspect: "扫描工作区存储",
    workspace_storage_cleanup: "清理工作区存储",
    workspace_cloud_sync_status: "查看云同步状态",
    workspace_cloud_sync_list: "查看云同步画布列表",
    workspace_cloud_sync_push: "上传画布到云端",
    workspace_cloud_sync_pull: "从云端拉取画布",
    workspace_cloud_sync_revisions: "查看云端历史版本",
    workspace_cloud_sync_restore: "恢复云端历史版本",
    workspace_cloud_sync_remove: "将画布移出云端",
    workspace_cloud_sync_purge_trash: "清空云端回收站",
    workspace_cloud_sync_preferences: "同步个人偏好与助手指令",
    workspace_cloud_sync_set_space: "切换工作空间与算力余额池",
    director_stage_create: "创建或重建 3D 导演片场",
    director_cast_block: "安排片场角色与道具走位",
    director_camera_direct: "调整片场机位与运镜",
    director_stage_inspect: "检查 3D 片场构图与俯视图",
    director_export_pack: "导出片场首帧与成片草稿",
    director_prop_generate_3d: "用混元 3D 生成片场道具",
};

const CUA_DRIVER_LABELS_EN: Record<string, string> = {
    list_apps: "List desktop apps",
    list_windows: "Find external windows",
    get_window_state: "Inspect external window",
    zoom: "Inspect external window",
    get_desktop_state: "Inspect desktop screen",
    get_browser_state: "Inspect browser page",
    verify_state: "Verify window state",
    check_permissions: "Check desktop permissions",
    health_report: "Check desktop permissions",
    launch_app: "Launch external app",
    run_steps: "Run external app steps",
    run_script: "Run external app steps",
    click: "Interact with external app",
    double_click: "Interact with external app",
    right_click: "Interact with external app",
    drag: "Interact with external app",
    scroll: "Interact with external app",
    type_text: "Interact with external app",
    set_value: "Interact with external app",
    press_key: "Interact with external app",
    hotkey: "Interact with external app",
    invoke_menu: "Interact with external app",
    set_window_frame: "Interact with external app",
};

const TOOL_LABELS_EN: Record<string, string> = {
    asset_organize: "Organize assets",
    media_overview: "Browse media",
    media_inspect: "Inspect media",
    media_review: "Review media",
    media_analyze_facts: "Analyze media details",
    media_compile_facts: "Compile shot facts",
    media_transcribe: "Transcribe media",
    media_check: "Check media file",
    media_quota: "Check cloud media quota",
    canvas_digest: "Read canvas summary",
    canvas_nodes_create: "Create nodes",
    canvas_nodes_configure: "Configure generation",
    canvas_node_configure: "Configure generation",
    canvas_node_update: "Update node",
    canvas_node_delete: "Delete node",
    canvas_timeline_update: "Update timeline",
    canvas_timeline_render: "Render final cut",
    canvas_timeline_deliver: "Render & export project",
    canvas_edge_create: "Connect nodes",
    canvas_edges_create: "Connect nodes",
    canvas_edge_delete: "Remove connection",
    canvas_edges_delete: "Remove connection",
    canvas_node_move: "Move node",
    canvas_nodes_move: "Move nodes",
    canvas_get: "Read canvas",
    canvas_search: "Search canvas",
    canvas_generation_propose: "Prepare generation",
    canvas_generation_submit: "Generate media",
    canvas_generation_regenerate: "Regenerate media",
    generation_estimate: "Estimate cost",
    canvas_node_bind_asset: "Attach asset",
    canvas_create: "Create canvas",
    canvas_style_set: "Set canvas style",
    canvas_video_extract_frames: "Extract keyframes",
    canvas_video_separate_audio: "Separate audio track",
    canvas_video_add_label: "Add compliance label",
    canvas_video_split_shots: "Split video shots",
    canvas_video_proof_reel: "Generate proof reel",
    canvas_image_split_grid: "Split grid image",
    canvas_media_upscale: "Upscale media",
    canvas_video_smart_erase: "Erase watermark/subtitles",
    canvas_project_export: "Export project",
    task_wait: "Wait for task",
    task_get: "Check task status",
    task_cancel: "Cancel task",
    web_search: "Search web references",
    web_fetch: "Fetch reference page",
    agent_guide: "Read workspace guide",
    file_read: "Read file",
    file_export: "Export file",
    project_bible_get: "Read project bible",
    project_bible_update: "Update project bible",
    business_list: "List workspace APIs",
    business_call: "Call workspace API",
    skill_script_run: "Run skill script",
    workspace_settings_get: "Read workspace settings",
    workspace_settings_update: "Update workspace settings",
    workspace_account_activity: "Check balance & usage history",
    workspace_diagnose: "Diagnose workspace",
    workspace_storage_inspect: "Inspect storage",
    workspace_storage_cleanup: "Clean up storage",
    workspace_cloud_sync_status: "Check cloud sync status",
    workspace_cloud_sync_list: "List cloud canvases",
    workspace_cloud_sync_push: "Push canvas to cloud",
    workspace_cloud_sync_pull: "Pull canvas from cloud",
    workspace_cloud_sync_revisions: "View cloud revisions",
    workspace_cloud_sync_restore: "Restore cloud revision",
    workspace_cloud_sync_remove: "Remove from cloud",
    workspace_cloud_sync_purge_trash: "Empty cloud trash",
    workspace_cloud_sync_preferences: "Sync preferences",
    workspace_cloud_sync_set_space: "Switch workspace",
    director_stage_create: "Create 3D Director Stage",
    director_cast_block: "Block cast & props",
    director_camera_direct: "Direct camera",
    director_stage_inspect: "Inspect 3D stage",
    director_export_pack: "Export stage draft",
    director_prop_generate_3d: "Generate 3D prop",
};

/** 仅在工具名被显式识别时返回标签；未知工具返回 null，避免实时状态回退成「正在改动画布」。 */
export function knownAssistantActionLabel(tool: string | undefined): string | null {
    const raw = (tool || "").trim();
    if (!raw) return null;
    if (raw.startsWith("mcp__cua_driver__")) {
        const sub = raw.slice("mcp__cua_driver__".length);
        return Object.hasOwn(CUA_DRIVER_LABELS, sub) ? l(CUA_DRIVER_LABELS[sub], CUA_DRIVER_LABELS_EN[sub]) : null;
    }
    if (raw.startsWith("mcp__")) return null;
    const normalized = normalizeAssistantToolName(raw);
    return Object.hasOwn(TOOL_LABELS, normalized) ? l(TOOL_LABELS[normalized], TOOL_LABELS_EN[normalized]) : null;
}

/** 工具名是内部标识，用户只该看到「做了什么」。 */
export function assistantActionLabel(tool: string | undefined): string {
    const raw = (tool || "").trim();
    if (raw.startsWith("mcp__cua_driver__")) {
        const sub = raw.slice("mcp__cua_driver__".length);
        return Object.hasOwn(CUA_DRIVER_LABELS, sub) ? l(CUA_DRIVER_LABELS[sub], CUA_DRIVER_LABELS_EN[sub]) : l("调用本机软件操控", "Use desktop automation");
    }
    if (raw.startsWith("mcp__")) return l("调用外部工具", "Use external tool");
    const normalized = normalizeAssistantToolName(raw);
    if (normalized === "asset_organize") return l(TOOL_LABELS.asset_organize, TOOL_LABELS_EN.asset_organize);
    if (normalized.startsWith("asset_")) return l("读取素材", "Read asset");
    return Object.hasOwn(TOOL_LABELS, normalized) ? l(TOOL_LABELS[normalized], TOOL_LABELS_EN[normalized]) : l("改动画布", "Update canvas");
}

/** 失败的那一步用一句话说清楚是哪件事没成。 */
export function assistantFailedActionText(call: AgentToolCall): string {
    return l(`${assistantActionLabel(call.tool)}没有成功`, `${assistantActionLabel(call.tool)} failed`);
}

/** 修改看节点，连线看两端；媒体读取失败会影响审片结论，按同一片段判断是否后来成功。 */
function assistantActionTarget(call: AgentToolCall): string | null {
    const args = call.args || {};
    switch (normalizeAssistantToolName(call.tool)) {
        case "media_overview":
        case "media_inspect":
        case "media_check":
            return `media:${JSON.stringify(args)}`;
        case "canvas_node_update":
            return `update:${String(args.nodeId ?? "")}`;
        case "canvas_timeline_update":
            return "timeline";
        case "canvas_edge_create":
            return `edge:${String(args.fromNodeId ?? "")}>${String(args.toNodeId ?? "")}`;
        case "canvas_edges_create":
            return "edges:create";
        case "canvas_edges_delete":
            return "edges:delete";
        case "canvas_nodes_move":
            return "nodes:move";
        case "canvas_nodes_create":
            // 模型重试新建时常会调整标题或数量：之后任何一次新建成功都算这一步已完成。
            return "create";
        case "canvas_generation_propose":
            return `propose:${Array.isArray(args.nodeIds) ? args.nodeIds.join("|") : ""}`;
        case "canvas_generation_submit":
            return `submit:${Array.isArray(args.nodeIds) ? args.nodeIds.join("|") : ""}`;
        case "canvas_generation_regenerate":
            return `regenerate:${Array.isArray(args.nodeIds) ? args.nodeIds.join("|") : ""}`;
        case "canvas_node_bind_asset":
            return `bind_asset:${String(args.nodeId ?? "")}`;
        default:
            return null;
    }
}

type FailureContext = {
    nodes?: CanvasNodeData[];
    attachments?: ReadonlyArray<{ nodeId?: string; assetId?: string; resourceId?: string }>;
};

function mediaCallResolvedResourceId(call: AgentToolCall, context?: FailureContext): string {
    const args = call.args || {};
    const direct = String(
        args.resourceId
        || call.mediaFacts?.source?.resourceId
        || call.mediaEvidence?.[0]?.source?.resourceId
        || "",
    ).trim();
    if (direct) return direct;
    const nodeId = typeof args.nodeId === "string" ? args.nodeId.trim() : "";
    if (nodeId) {
        const matchedNode = context?.nodes?.find((node) => node.id === nodeId);
        const storageKey = matchedNode?.metadata?.storageKey?.trim() || "";
        if (storageKey.startsWith("resource:")) {
            return storageKey.slice("resource:".length).trim();
        }
        const matchedAttachment = context?.attachments?.find((item) => item.nodeId === nodeId && item.resourceId);
        if (matchedAttachment?.resourceId) return matchedAttachment.resourceId.trim();
    }
    const assetId = typeof args.assetId === "string" ? args.assetId.trim() : "";
    if (assetId) {
        const matchedAttachment = context?.attachments?.find((item) => item.assetId === assetId && item.resourceId);
        if (matchedAttachment?.resourceId) return matchedAttachment.resourceId.trim();
    }
    return "";
}

function mediaInspectModality(args: Record<string, unknown> | undefined): string {
    const mode = String(args?.mode ?? "").trim().toLowerCase();
    if (!mode || mode === "frames") return "frames";
    return mode;
}

function sameMediaTarget(
    before: AgentToolCall,
    after: AgentToolCall,
    context?: FailureContext,
): boolean {
    const bArgs = before.args || {};
    const aArgs = after.args || {};
    const bRes = mediaCallResolvedResourceId(before, context);
    const aRes = mediaCallResolvedResourceId(after, context);
    if (bRes && aRes) return bRes === aRes;
    const bNode = typeof bArgs.nodeId === "string" ? bArgs.nodeId.trim() : "";
    const aNode = typeof aArgs.nodeId === "string" ? aArgs.nodeId.trim() : "";
    if (bNode && aNode && bNode === aNode) return true;
    const bAsset = typeof bArgs.assetId === "string" ? bArgs.assetId.trim() : "";
    const aAsset = typeof aArgs.assetId === "string" ? aArgs.assetId.trim() : "";
    if (bAsset && aAsset && bAsset === aAsset) return true;
    if (!bRes && bAsset && aRes && bAsset === aRes) return true;
    if (!aRes && aAsset && bRes && aAsset === bRes) return true;
    return false;
}

function mediaArgsHaveWindow(args: Record<string, unknown> | undefined): boolean {
    if (!args) return false;
    return args.startMs !== undefined || args.endMs !== undefined || args.start !== undefined || args.end !== undefined;
}

function sameMediaWindow(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): boolean {
    const b = before || {};
    const a = after || {};
    if (!mediaArgsHaveWindow(b) && !mediaArgsHaveWindow(a)) return true;
    for (const key of ["startMs", "endMs", "start", "end"] as const) {
        if (JSON.stringify(b[key]) !== JSON.stringify(a[key])) return false;
    }
    return true;
}

function isStaticImageMediaCall(
    call: AgentToolCall,
    later: AgentToolCall,
    context?: FailureContext,
): boolean {
    const nodeId = typeof (later.args?.nodeId ?? call.args?.nodeId) === "string"
        ? String(later.args?.nodeId ?? call.args?.nodeId).trim()
        : "";
    if (nodeId) {
        const node = context?.nodes?.find((item) => item.id === nodeId);
        if (node?.type) return node.type === "image";
    }
    const laterRes = mediaCallResolvedResourceId(later, context);
    if (laterRes) {
        const node = context?.nodes?.find((item) => (item.metadata?.storageKey || "").trim() === `resource:${laterRes}`);
        if (node?.type) return node.type === "image";
    }
    return /media_part_too_large/i.test(call.error || "");
}

function compatibleMediaCanvasAndVersion(
    before: Record<string, unknown> | undefined,
    after: Record<string, unknown> | undefined,
): boolean {
    const b = before || {};
    const a = after || {};
    const bCanvas = typeof b.canvasId === "string" ? b.canvasId.trim() : "";
    const aCanvas = typeof a.canvasId === "string" ? a.canvasId.trim() : "";
    if (bCanvas && aCanvas && bCanvas !== aCanvas) return false;
    const beforeVer = String(b.expectedVersion ?? "").trim();
    const afterVer = String(a.expectedVersion ?? "").trim();
    if (beforeVer && afterVer && beforeVer !== afterVer) return false;
    if (beforeVer && !afterVer) return false;
    return true;
}

/**
 * 这一轮里最后仍没做成的事：失败后又重试成功的步骤不再提示，
 * 同类失败合并成一句，避免把助手的中间重试当成错误摆给用户。
 */
export function assistantUnresolvedFailures(
    calls: AgentToolCall[] | undefined,
    context?: FailureContext,
    options?: { suppressMediaInspect?: boolean },
): string[] {
    const list = options?.suppressMediaInspect
        ? (calls || []).filter((call) => normalizeAssistantToolName(call.tool) !== "media_inspect")
        : (calls || []);
    const counts = new Map<string, { count: number; targets: Set<string> }>();
    list.forEach((call, index) => {
        const target = call.isError ? assistantActionTarget(call) : null;
        if (!target) return;
        const callTool = normalizeAssistantToolName(call.tool);
        const resolved = list.slice(index + 1).some((later) => {
            if (later.isError) return false;
            const laterTool = normalizeAssistantToolName(later.tool);
            // 静态大图 media_inspect 因体积超限（412 media_part_too_large）失败后，同画布/兼容版本/同目标改用 media_overview 缩略图成功，视为已恢复。
            if (
                callTool === "media_inspect"
                && laterTool === "media_overview"
                && mediaInspectModality(call.args) === "frames"
                && !mediaArgsHaveWindow(call.args)
                && !call.args?.imageCrop
                && /media_part_too_large/i.test(call.error || "")
                && compatibleMediaCanvasAndVersion(call.args, later.args)
                && sameMediaTarget(call, later, context)
                && isStaticImageMediaCall(call, later, context)
            ) {
                return true;
            }
            if (laterTool !== callTool) return false;
            if (assistantActionTarget(later) === target) return true;
            // 有依赖关系的节点首次同批 propose 失败后，改用分步生产方案覆盖原全部节点，属于重试成功。
            if (callTool === "canvas_generation_propose") {
                const beforeIds = Array.isArray(call.args?.nodeIds) ? call.args.nodeIds.map(String).filter(Boolean) : [];
                if (beforeIds.length === 0) return false;
                const covered = new Set<string>([
                    ...(Array.isArray(later.args?.nodeIds) ? later.args.nodeIds.map(String) : []),
                    ...(Array.isArray(later.args?.productionNodeIds) ? later.args.productionNodeIds.map(String) : []),
                ]);
                return beforeIds.every((id) => covered.has(id));
            }
            // media_inspect 在同一素材、同一模态（frames/video/audio）、同一时间范围与版本上后来成功，也视为重试成功。
            if (callTool === "media_inspect") {
                if (mediaInspectModality(call.args) !== mediaInspectModality(later.args)) return false;
                if (!sameMediaTarget(call, later, context)) return false;
                const before = call.args || {};
                const after = later.args || {};
                if (!sameMediaWindow(before, after)) return false;
                const beforeVer = String(before.expectedVersion ?? "").trim();
                const afterVer = String(after.expectedVersion ?? "").trim();
                if (beforeVer && afterVer && beforeVer !== afterVer) return false;
                if (beforeVer && !afterVer) return false;
                if (JSON.stringify(before.imageCrop ?? null) !== JSON.stringify(after.imageCrop ?? null)) return false;
                return true;
            }
            // 同一素材的 overview 补齐缺失 resourceId、修正非法参数或切换等价定位符后在相同区间重试成功，属于原步骤恢复。
            // 不合并不同素材、不同时间片段或不同版本，也不让视频 overview 代替视频 inspect。
            if (callTool !== "media_overview") return false;
            const before = call.args || {};
            const after = later.args || {};
            if (sameMediaTarget(call, later, context)) {
                if (compatibleMediaCanvasAndVersion(before, after) && (sameMediaWindow(before, after) || isStaticImageMediaCall(call, later, context))) {
                    return true;
                }
            }
            if (!before.resourceId && after.resourceId && Boolean(before.nodeId || before.assetId)) {
                const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
                keys.delete("resourceId");
                if ([...keys].every((key) => JSON.stringify(before[key]) === JSON.stringify(after[key]))) {
                    return true;
                }
            }
            if (!Boolean(after.nodeId || after.assetId || after.resourceId)) return false;
            const resolvedResourceId = mediaCallResolvedResourceId(later, context);
            if (!resolvedResourceId) return false;
            const beforeRawRes = typeof before.resourceId === "string" ? before.resourceId.trim() : "";
            const beforeRes = mediaCallResolvedResourceId(call, context);
            const beforeRawAsset = typeof before.assetId === "string" ? before.assetId.trim() : "";
            const sameResolvedTarget = beforeRawRes
                ? beforeRawRes === resolvedResourceId
                : beforeRes
                    ? beforeRes === resolvedResourceId
                    : Boolean(beforeRawAsset && beforeRawAsset === resolvedResourceId);
            if (!sameResolvedTarget) return false;
            const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
            keys.delete("resourceId");
            keys.delete("nodeId");
            keys.delete("assetId");
            return [...keys].every((key) => {
                if (key === "canvasId") {
                    const bCanvas = typeof before.canvasId === "string" ? before.canvasId.trim() : "";
                    const aCanvas = typeof after.canvasId === "string" ? after.canvasId.trim() : "";
                    if (bCanvas && aCanvas) return bCanvas === aCanvas;
                    return true;
                }
                if (key === "mode") {
                    return mediaInspectModality(before) === mediaInspectModality(after);
                }
                return JSON.stringify(before[key]) === JSON.stringify(after[key]);
            });
        });
        if (resolved) return;
        const label = callTool === "canvas_generation_propose" && /^production_seedream_multiple_outputs(?::|$)/.test(call.error || "")
            ? l("整片制作暂不支持 Seedream 图层拆分或组图。请先在画布生成图片，再用已有图片继续制作。", "Seedream layer split / image grids are not supported in full-film mode. Generate the image on the canvas first.")
            : callTool === "media_inspect"
                ? call.args?.mode === "audio"
                    ? l("部分音频片段未能听取", "Some audio clips could not be inspected")
                    : call.args?.mode === "video"
                        ? l("部分视频片段未能查看", "Some video clips could not be inspected")
                        : !call.args?.mode || call.args.mode === "frames"
                            ? l("部分画面未能查看", "Some frames could not be inspected")
                            : assistantFailedActionText(call)
                : assistantFailedActionText(call);
        const entry = counts.get(label) ?? { count: 0, targets: new Set<string>() };
        entry.count += 1;
        entry.targets.add(target);
        counts.set(label, entry);
    });
    return [...counts.entries()].map(([label, { count, targets }]) =>
        count > 1 ? l(`${label}（${count} ${targets.size > 1 ? "处" : "次"}）`, `${label} (${count}×)`) : label,
    );
}
