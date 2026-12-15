import type { ProjectAsset, ProjectDetail, ProjectShot, ShotArtifact, ShotAssetReference } from "@/services/api/projects";

export type StaleShotBoundAsset = {
    assetId: string;
    assetTitle: string;
    boundVersion?: number;
    currentVersion?: number;
    boundVersionId: string;
    currentVersionId?: string;
};

export type StaleShotEntry = {
    shotId: string;
    shotTitle: string;
    unitId?: string;
    reasons: string[];
    boundAssets: StaleShotBoundAsset[];
};

export type StaleShotsReport = {
    staleShots: StaleShotEntry[];
    affectedShotIds: string[];
    staleArtifactCount: number;
};

function isAssetVersionMismatch(ref: ShotAssetReference, asset: ProjectAsset | undefined) {
    if (!asset) return { stale: ref.status === "stale", boundVersion: ref.referencedVersion?.version };
    const currentVersionId = asset.character?.versionId || asset.primaryVersionId;
    const currentVersion = asset.character?.version ?? asset.versionCount;
    const boundVersion = ref.referencedVersion?.version;
    return {
        stale:
            ref.status === "stale" ||
            Boolean(currentVersionId && ref.assetVersionId && currentVersionId !== ref.assetVersionId) ||
            Boolean(boundVersion !== undefined && currentVersion !== undefined && boundVersion < currentVersion),
        boundVersion,
        currentVersion,
        currentVersionId,
    };
}

export function findStaleShots(detail: Pick<ProjectDetail, "assets" | "shots" | "shotReferences" | "shotArtifacts">): StaleShotsReport {
    const assetById = new Map((detail.assets || []).map((a) => [a.id, a]));
    const shotById = new Map((detail.shots || []).map((s) => [s.id, s]));
    const staleMap = new Map<string, StaleShotEntry>();
    const ensure = (shotId: string) => {
        const hit = staleMap.get(shotId);
        if (hit) return hit;
        const shot = shotById.get(shotId);
        const created: StaleShotEntry = {
            shotId,
            shotTitle: shot?.title || `镜头 ${shotId.slice(0, 6)}`,
            unitId: shot?.unitId,
            reasons: [],
            boundAssets: [],
        };
        staleMap.set(shotId, created);
        return created;
    };

    for (const ref of detail.shotReferences || []) {
        const linkedAssetId = ref.asset?.id || ref.referencedVersion?.assetId || "";
        const liveAsset = linkedAssetId ? assetById.get(linkedAssetId) : undefined;
        const check = isAssetVersionMismatch(ref, liveAsset);
        if (!check.stale) continue;
        const entry = ensure(ref.shotId);
        const assetTitle = liveAsset?.title || ref.asset?.title || "角色/主体资产";
        const reason =
            check.boundVersion !== undefined && check.currentVersion !== undefined
                ? `${assetTitle} 已升至 v${check.currentVersion}（当前绑定 v${check.boundVersion}）`
                : `${assetTitle} 主卡版本已更新`;
        if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
        entry.boundAssets.push({
            assetId: linkedAssetId || ref.assetVersionId,
            assetTitle,
            boundVersion: check.boundVersion,
            currentVersion: check.currentVersion,
            boundVersionId: ref.assetVersionId,
            currentVersionId: check.currentVersionId,
        });
    }

    let staleArtifactCount = 0;
    for (const artifact of detail.shotArtifacts || []) {
        if (artifact.status !== "stale") continue;
        staleArtifactCount += 1;
        const entry = ensure(artifact.shotId);
        const label = `${artifact.type} 产物已过期（stale）`;
        if (!entry.reasons.includes(label)) entry.reasons.push(label);
    }

    const staleShots = Array.from(staleMap.values());
    return { staleShots, affectedShotIds: staleShots.map((item) => item.shotId), staleArtifactCount };
}

export type EpisodeUnitProgress = {
    unitId: string;
    title: string;
    status: string;
    hasScript: boolean;
    shotCount: number;
    keyframeCount: number;
    trial480pCount: number;
    upscaled1080pCount: number;
    delivered: boolean;
};

export type EpisodeProgressSummary = {
    totalUnits: number;
    scriptReadyUnits: number;
    characterCount: number;
    readyCharacters: number;
    totalShots: number;
    keyframeReadyShots: number;
    trial480pShots: number;
    upscaled1080pShots: number;
    deliveredUnits: number;
    completionPercent: number;
    perUnit: EpisodeUnitProgress[];
};

function isUpscaledVideoArtifact(artifact: ShotArtifact): boolean {
    if (artifact.type !== "video" || !artifact.metadataJson) return false;
    try {
        const parsed = JSON.parse(artifact.metadataJson) as Record<string, unknown>;
        const tag = String(parsed.resolution || parsed.quality || "").toLowerCase();
        return tag.includes("1080") || tag.includes("2x") || tag.includes("upscale");
    } catch {
        return false;
    }
}

export function computeEpisodeProgress(detail: Pick<ProjectDetail, "units" | "assets" | "shots" | "shotArtifacts">): EpisodeProgressSummary {
    const units = detail.units || [];
    const assets = detail.assets || [];
    const shots = detail.shots || [];
    const artifacts = detail.shotArtifacts || [];
    const characters = assets.filter((asset) => asset.category === "character" || Boolean(asset.character));
    const readyCharacters = characters.filter(
        (a) => a.character?.visualStatus === "ready" || a.character?.voiceStatus === "ready" || (a.character?.representations?.length ?? 0) > 0,
    ).length;

    const artifactsByShot = new Map<string, ShotArtifact[]>();
    for (const art of artifacts) {
        const list = artifactsByShot.get(art.shotId) ?? [];
        list.push(art);
        artifactsByShot.set(art.shotId, list);
    }

    let keyframeReadyShots = 0;
    let trial480pShots = 0;
    let upscaled1080pShots = 0;
    const shotStageMap = new Map<string, { keyframe: boolean; trial: boolean; upscaled: boolean }>();
    for (const shot of shots) {
        const ready = (artifactsByShot.get(shot.id) ?? []).filter((item) => item.status === "ready");
        const keyframe = ready.some((item) => item.type === "start_frame" || item.type === "storyboard" || item.type === "action_board");
        const upscaled = ready.some(isUpscaledVideoArtifact) || ready.some((item) => item.type === "delivery") || shot.status === "completed";
        const trial = ready.some((item) => item.type === "video") || upscaled;
        if (keyframe) keyframeReadyShots += 1;
        if (trial) trial480pShots += 1;
        if (upscaled) upscaled1080pShots += 1;
        shotStageMap.set(shot.id, { keyframe, trial, upscaled });
    }

    const perUnit: EpisodeUnitProgress[] = units.map((unit) => {
        const unitShots = shots.filter((s) => s.unitId === unit.id);
        let keyframeCount = 0;
        let trial480pCount = 0;
        let upscaled1080pCount = 0;
        for (const s of unitShots) {
            const st = shotStageMap.get(s.id);
            if (!st) continue;
            if (st.keyframe) keyframeCount += 1;
            if (st.trial) trial480pCount += 1;
            if (st.upscaled) upscaled1080pCount += 1;
        }
        return {
            unitId: unit.id,
            title: unit.title,
            status: unit.status,
            hasScript: unit.wordCount > 0 || unit.sourceText.trim().length > 0,
            shotCount: unitShots.length,
            keyframeCount,
            trial480pCount,
            upscaled1080pCount,
            delivered: unit.status === "completed",
        };
    });

    const scriptReadyUnits = perUnit.filter((item) => item.hasScript).length;
    const deliveredUnits = perUnit.filter((item) => item.delivered).length;
    const totalMilestones = Math.max(1, units.length * 3 + (shots.length > 0 ? shots.length : 1));
    const completedMilestones = scriptReadyUnits + perUnit.filter((i) => i.shotCount > 0).length + deliveredUnits + upscaled1080pShots;

    return {
        totalUnits: units.length,
        scriptReadyUnits,
        characterCount: characters.length,
        readyCharacters,
        totalShots: shots.length,
        keyframeReadyShots,
        trial480pShots,
        upscaled1080pShots,
        deliveredUnits,
        completionPercent: Math.min(100, Math.round((completedMilestones / totalMilestones) * 100)),
        perUnit,
    };
}

export type WorkflowCompletionTargetStatus = "ready" | "running" | "completed";

/**
 * Returns the ordered sequence of workflow step statuses required by the backend
 * state machine to complete a step from `currentStatus` without invalid jumps.
 */
export function getWorkflowStepTransitionPlan(currentStatus: string): WorkflowCompletionTargetStatus[] {
    switch (currentStatus) {
        case "pending":
        case "skipped":
            return ["ready", "running", "completed"];
        case "ready":
        case "failed":
            return ["running", "completed"];
        case "running":
        case "review":
            return ["completed"];
        case "completed":
        default:
            return [];
    }
}

export type DramaAgentActionKind =
    | "prepare_drama"
    | "character_turnaround"
    | "shot_keyframe"
    | "batch_keyframes"
    | "shot_trial"
    | "batch_trials"
    | "shot_upscale"
    | "delivery_precheck";

export type DramaAgentActionInput = {
    kind: DramaAgentActionKind;
    projectId?: string;
    projectName?: string;
    unitId?: string;
    unitTitle?: string;
    canvasId?: string;
    aspectRatio?: string;
    targetDurationSec?: number;
    qualityMode?: "trial" | "upscale";
    ideaOrScript?: string;
    characterName?: string;
    wardrobeAnchor?: string;
    shotTitle?: string;
    shotPlot?: string;
};

/**
 * Generates a structured, plain-language prompt for the docked BeefTV Agent so
 * both built-in assistant turns and MCP workflows operate on the same project IDs.
 */
export function buildDramaAgentActionPrompt(input: DramaAgentActionInput): string {
    const scopeParts = [
        input.projectId ? `projectId="${input.projectId}"` : "",
        input.unitId ? `unitId="${input.unitId}"` : "",
        input.canvasId ? `canvasId="${input.canvasId}"` : "",
    ].filter(Boolean);
    const scopeLine = scopeParts.length > 0 ? `（上下文：${scopeParts.join("，")}）` : "";
    const ratio = input.aspectRatio || "9:16";
    const duration = input.targetDurationSec ? `${input.targetDurationSec}s` : "30s";
    const titlePrefix = input.projectName ? `项目《${input.projectName}》` : "当前短剧项目";

    switch (input.kind) {
        case "prepare_drama": {
            const modeDesc = input.qualityMode === "upscale" ? "高清直出模式" : "省钱试样模式（先 480p 试样过关再超清）";
            const body = (input.ideaOrScript || "").trim();
            return [
                `请以短剧导演身份为我筹备${scopeLine}：画面比例 ${ratio}、单集目标时长 ${duration}、默认走${modeDesc}。`,
                body ? `剧本/灵感内容：\n${body}` : "请先为我生成包含前 3 秒强冲突钩子的第 1 集故事与分镜方案。",
                "执行要求：1) 调用 project.drama.upsert 落库短剧项目与首集剧本；2) 提取核心角色并调用 project.character.lock 锁定服装锚点；3) 调用 project.unit.shots_upsert 拆好分镜表；4) 生成任何付费画面前先汇报拆镜与角色方案并等我确认花费。",
            ].join("\n");
        }
        case "character_turnaround":
            return `请在${titlePrefix}${scopeLine}中为角色「${input.characterName || "主角"}」设计定妆定稿母图${input.wardrobeAnchor ? `（固定服装锚点：${input.wardrobeAnchor}）` : ""}，先给出三视图/主定妆生成提议并确认后锁入角色卡。`;
        case "shot_keyframe":
            return `请为${titlePrefix}的分集「${input.unitTitle || "当前分集"}」${scopeLine}镜头「${input.shotTitle || "指定镜头"}」生成并质检首帧预览图${input.shotPlot ? `（画面描述：${input.shotPlot}）` : ""}，优先引用已锁定的角色定妆母图；生成前请先列出报价供我确认。`;
        case "batch_keyframes":
            return `请为${titlePrefix}分集「${input.unitTitle || "当前分集"}」${scopeLine}里待出首帧的镜头批量规划首帧生成提议，确保人物服装与画风统一，列出整批报价后再请我确认提交。`;
        case "shot_trial":
            return `请为${titlePrefix}${scopeLine}镜头「${input.shotTitle || "指定镜头"}」先跑 480p 低成本试样验证动作与口型连贯性，先报价确认再提交。`;
        case "batch_trials":
            return `请为${titlePrefix}分集「${input.unitTitle || "当前分集"}」${scopeLine}中已确认首帧的镜头批量安排 480p 低成本试样演戏，把试错拦截在低清阶段，先汇总报价后请我确认。`;
        case "shot_upscale":
            return `请将${titlePrefix}${scopeLine}镜头「${input.shotTitle || "指定镜头"}」的试样成片批量 2× 超分升清至 1080p，并准备送入时间线交付，先确认报价后执行。`;
        case "delivery_precheck":
            return `请对${titlePrefix}分集「${input.unitTitle || "当前分集"}」${scopeLine}执行 0 元出片体检：先调用 project.delivery.precheck 核对剧集进度，再结合本地黑场/静音/-14 LUFS 检测与台词红线转写；如缺少「AI生成」合规角标，请提醒并补加后准备交付。`;
    }
}
