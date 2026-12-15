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
