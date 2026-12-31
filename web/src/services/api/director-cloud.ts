import { angleLabel, moveLabel, poseLabel, shotSizeLabel, templateLabel } from "@/lib/director-v2/presets";
import type { DirectorShot, DirectorStageSpec } from "@/lib/director-v2/types";
import { http } from "@/services/api/request";

export const CLOUD_PREVIS_MODELS = [
    { id: "wand-vega-previs-1.0-flash", label: "WAND Previs 1.0 Flash", badge: "性价比" },
    { id: "wand-vega-previs-1.0-pro", label: "WAND Previs 1.0 Pro", badge: "高精调度" },
    { id: "wand-vega-previs-1.0-lite", label: "WAND Previs 1.0 Lite", badge: "轻量" },
] as const;

export const CLOUD_HY3D_MODELS = [
    { id: "hy-3d-3.6-flash", label: "混元 3D 3.6 Flash", priceHint: "¥1.20–¥3.60", imageOnly: false },
    { id: "hy-3d-3.6", label: "混元 3D 3.6", priceHint: "¥3.00–¥9.00", imageOnly: false },
    { id: "doubao-seed3d-3.0", label: "豆包 Seed3D 3.0", priceHint: "图生 · ¥1.12 起", imageOnly: true },
] as const;

export const SEED3D_GEOMETRY_QUALITIES = [
    { id: "low", label: "快速 Low" },
    { id: "medium", label: "标准 Medium" },
    { id: "high", label: "精雕 High" },
    { id: "xhigh", label: "超高 XHigh" },
    { id: "ultra", label: "极致 Ultra" },
] as const;

export type CloudPrevisModelId = (typeof CLOUD_PREVIS_MODELS)[number]["id"];
export type CloudHy3DModelId = (typeof CLOUD_HY3D_MODELS)[number]["id"];
export type Seed3DGeometryQuality = (typeof SEED3D_GEOMETRY_QUALITIES)[number]["id"];
export type Seed3DTextureResolution = "4k" | "8k";

export type MultiCutPresetId = "three_cam_chase" | "ots_shot_reverse" | "overhead_to_closeup";

export const MULTI_CUT_PRESETS: Array<{ id: MultiCutPresetId; label: string; summary: string }> = [
    { id: "three_cam_chase", label: "三机位追逐", summary: "背后追焦 3s → 顶视俯拍 2s → 低角度侧跟 3s" },
    { id: "ots_shot_reverse", label: "过肩正反打", summary: "A 过肩 3s → B 反打 3s → 双人中景 2s" },
    { id: "overhead_to_closeup", label: "俯拍切近景", summary: "顶视俯览 3s → 平视跟拍 3s → 推至特写 2s" },
];

export type Cloud3DPropGenerateRequest = {
    model?: CloudHy3DModelId | string;
    prompt?: string;
    propName?: string;
    sourceImageNodeId?: string;
    imageResourceId?: string;
    imageUrl?: string;
    enablePbr?: boolean;
    geometryQuality?: Seed3DGeometryQuality;
    textureResolution?: Seed3DTextureResolution;
};

export type Cloud3DPropGenerateResponse = {
    resourceId: string;
    storageKey: string;
    url: string;
    previewResourceId?: string;
    previewUrl?: string;
    model: string;
    taskId: string;
    creditsConsumed?: number;
    geometryTokens?: number;
    textureTokens?: number;
    totalTokens?: number;
    costCny?: number;
};

export function applyMultiCutPreset(spec: DirectorStageSpec, presetId: MultiCutPresetId): DirectorStageSpec {
    const primaryActorId = spec.cast[0]?.id;
    const secondaryActorId = spec.cast[1]?.id || primaryActorId;
    let shots: DirectorShot[];
    switch (presetId) {
        case "ots_shot_reverse":
            shots = [
                {
                    id: "shot-1",
                    name: "镜 1 · 过肩正打",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "medium_close",
                    angle: "over_shoulder",
                    cameraMove: "static",
                    focalLengthMm: 50,
                    subjectId: secondaryActorId,
                    overShoulderActorId: primaryActorId,
                },
                {
                    id: "shot-2",
                    name: "镜 2 · 反打过肩",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "medium_close",
                    angle: "over_shoulder",
                    cameraMove: "static",
                    focalLengthMm: 50,
                    subjectId: primaryActorId,
                    overShoulderActorId: secondaryActorId,
                },
                {
                    id: "shot-3",
                    name: "镜 3 · 双人中景",
                    durationSec: 2,
                    fps: 24,
                    shotSize: "medium",
                    angle: "eye_level",
                    cameraMove: "dolly_in",
                    focalLengthMm: 35,
                    subjectId: primaryActorId,
                },
            ];
            break;
        case "overhead_to_closeup":
            shots = [
                {
                    id: "shot-1",
                    name: "镜 1 · 顶视俯览",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "wide",
                    angle: "bird_eye",
                    cameraMove: "crane_down",
                    focalLengthMm: 24,
                    subjectId: primaryActorId,
                    followSubject: true,
                },
                {
                    id: "shot-2",
                    name: "镜 2 · 平视跟拍",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "medium",
                    angle: "eye_level",
                    cameraMove: "dolly_in",
                    focalLengthMm: 35,
                    subjectId: primaryActorId,
                    followSubject: true,
                },
                {
                    id: "shot-3",
                    name: "镜 3 · 推至特写",
                    durationSec: 2,
                    fps: 24,
                    shotSize: "close_up",
                    angle: "low_angle",
                    cameraMove: "push_to_closeup",
                    focalLengthMm: 85,
                    subjectId: primaryActorId,
                },
            ];
            break;
        case "three_cam_chase":
        default:
            shots = [
                {
                    id: "shot-1",
                    name: "镜 1 · 背后追焦",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "medium",
                    angle: "rear_chase",
                    cameraMove: "rear_chase",
                    focalLengthMm: 28,
                    subjectId: primaryActorId,
                    followSubject: true,
                },
                {
                    id: "shot-2",
                    name: "镜 2 · 顶视俯拍",
                    durationSec: 2,
                    fps: 24,
                    shotSize: "wide",
                    angle: "bird_eye",
                    cameraMove: "static",
                    focalLengthMm: 24,
                    subjectId: primaryActorId,
                },
                {
                    id: "shot-3",
                    name: "镜 3 · 低角侧跟",
                    durationSec: 3,
                    fps: 24,
                    shotSize: "medium_close",
                    angle: "low_side_track",
                    cameraMove: "low_side_track",
                    focalLengthMm: 35,
                    subjectId: primaryActorId,
                    followSubject: true,
                },
            ];
            break;
    }
    return {
        ...spec,
        activeShotId: shots[0].id,
        shots,
    };
}

export function buildCloudPrevisPrompt(spec: DirectorStageSpec): string {
    const sceneLabel = spec.stage.kind === "template" ? templateLabel(spec.stage.templateId) : (spec.title || "3D 实景片场");
    const castSummary = spec.cast.length
        ? spec.cast
              .map((actor) => `${actor.name}（${poseLabel(actor.pose)}，坐标 [${actor.position.map((v) => v.toFixed(1)).join(", ")}]）`)
              .join("；")
        : "单人主角走位调度";
    const propSummary = spec.props.length
        ? `场景道具：${spec.props.map((p) => p.name || p.preset).join("、")}。`
        : "";
    let cursorSec = 0;
    const shotPlan = spec.shots
        .map((shot, idx) => {
            const dur = Math.max(1, Math.round(shot.durationSec || 3));
            const start = cursorSec;
            cursorSec += dur;
            return `${start}-${cursorSec}s 镜头${idx + 1}（${shotSizeLabel(shot.shotSize)} / ${angleLabel(shot.angle)} / ${moveLabel(shot.cameraMove)}，${Math.round(shot.focalLengthMm || 35)}mm）`;
        })
        .join("；");
    return `${sceneLabel}动态 3D 预演。角色：${castSummary}。${propSummary}多机位分镜切镜顺序：${shotPlan}。聚焦空间结构、角色站位、前后遮挡、起止移动轨迹与机位方位连贯，无额外杂物穿帮。`;
}

export function generateDirectorCloud3DProp(
    projectId: string,
    payload: Cloud3DPropGenerateRequest,
    idempotencyKey?: string,
) {
    return http.post<Cloud3DPropGenerateResponse>(
        `/canvas-projects/${encodeURIComponent(projectId)}/director/cloud-3d/generate`,
        payload,
        {
            timeout: 400_000,
            headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
        },
    );
}
