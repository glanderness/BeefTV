import { useEffect, useMemo, useRef, useState } from "react";
import { Box, FolderUp, Loader2, Minus, Plus, RotateCw, Trash2, Upload } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import type { DirectorStageSpec, StageProp, Vec3 } from "@/lib/director-v2/types";
import { uploadResourceFile } from "@/services/api/resources";
import { useConfigStore } from "@/stores/use-config-store";
import {
    CLOUD_HY3D_MODELS,
    CLOUD_PREVIS_MODELS,
    SEED3D_GEOMETRY_QUALITIES,
    generateDirectorCloud3DProp,
    type CloudHy3DModelId,
    type CloudPrevisModelId,
    type Seed3DGeometryQuality,
    type Seed3DTextureResolution,
} from "@/services/api/director-cloud";

export { DirectorV2ScenePopover } from "./director-v2-scene-popover";

export type DirectorCloudImageOption = {
    nodeId: string;
    title: string;
    resourceId?: string;
    url?: string;
};

export type DirectorCloudPropController = {
    hy3dModel: CloudHy3DModelId;
    setHy3dModel: (model: CloudHy3DModelId) => void;
    propInputMode: "prompt" | "image";
    setPropInputMode: (mode: "prompt" | "image") => void;
    propPrompt: string;
    setPropPrompt: (prompt: string) => void;
    propImageNodeId: string;
    setPropImageNodeId: (nodeId: string) => void;
    enablePbr: boolean;
    setEnablePbr: (next: boolean) => void;
    geometryQuality: Seed3DGeometryQuality;
    setGeometryQuality: (next: Seed3DGeometryQuality) => void;
    textureResolution: Seed3DTextureResolution;
    setTextureResolution: (next: Seed3DTextureResolution) => void;
    generatingProp: boolean;
    uploadingGlb: boolean;
    confirmingProp: boolean;
    setConfirmingProp: (next: boolean) => void;
    propNotice: string | null;
    propError: string | null;
    glbNotice: string | null;
    glbError: string | null;
    handleGenerateProp: () => Promise<void>;
    handleUploadGlbFile: (file: File) => Promise<void>;
};

export function useDirectorCloudProp({
    projectId,
    spec,
    imageOptions,
    readOnly,
    onChangeSpec,
    onAppendProp,
    onSelectProp,
}: {
    projectId: string;
    spec: DirectorStageSpec;
    imageOptions: DirectorCloudImageOption[];
    readOnly: boolean;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
    onSelectProp?: (propId: string | null) => void;
}): DirectorCloudPropController {
    const [hy3dModel, setHy3dModelState] = useState<CloudHy3DModelId>("hy-3d-3.6-flash");
    const [propInputMode, setPropInputModeState] = useState<"prompt" | "image">("prompt");
    const [propPrompt, setPropPromptState] = useState("");
    const [propImageNodeId, setPropImageNodeIdState] = useState(spec.stage.sourceImageNodeId || imageOptions[0]?.nodeId || "");
    const [enablePbr, setEnablePbrState] = useState(false);
    const [geometryQuality, setGeometryQualityState] = useState<Seed3DGeometryQuality>("low");
    const [textureResolution, setTextureResolutionState] = useState<Seed3DTextureResolution>("4k");
    const [generatingProp, setGeneratingProp] = useState(false);
    const [uploadingGlb, setUploadingGlb] = useState(false);
    const [confirmingProp, setConfirmingProp] = useState(false);
    const [propNotice, setPropNotice] = useState<string | null>(null);
    const [propError, setPropError] = useState<string | null>(null);
    const [glbNotice, setGlbNotice] = useState<string | null>(null);
    const [glbError, setGlbError] = useState<string | null>(null);

    const mountedRef = useRef(true);
    const specRef = useRef(spec);
    specRef.current = spec;
    const inFlightRef = useRef(false);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (imageOptions.length === 0) return;
        if (!propImageNodeId || !imageOptions.some((img) => img.nodeId === propImageNodeId)) {
            setPropImageNodeIdState(imageOptions[0].nodeId);
        }
    }, [imageOptions, propImageNodeId]);

    const setHy3dModel = (model: CloudHy3DModelId) => {
        setHy3dModelState(model);
        setConfirmingProp(false);
        setPropError(null);
        setPropNotice(null);
    };
    const setPropInputMode = (mode: "prompt" | "image") => {
        if (hy3dModel === "doubao-seed3d-3.0" && mode === "prompt") return;
        setPropInputModeState(mode);
        setConfirmingProp(false);
    };
    const setPropPrompt = (prompt: string) => {
        setPropPromptState(prompt);
        setConfirmingProp(false);
    };
    const setPropImageNodeId = (nodeId: string) => {
        setPropImageNodeIdState(nodeId);
        setConfirmingProp(false);
    };
    const setEnablePbr = (next: boolean) => {
        setEnablePbrState(next);
        setConfirmingProp(false);
    };
    const setGeometryQuality = (next: Seed3DGeometryQuality) => {
        setGeometryQualityState(next);
        setConfirmingProp(false);
    };
    const setTextureResolution = (next: Seed3DTextureResolution) => {
        setTextureResolutionState(next);
        setConfirmingProp(false);
    };

    const handleGenerateProp = async () => {
        if (readOnly || inFlightRef.current) return;
        const isSeed3D = hy3dModel === "doubao-seed3d-3.0";
        const effectiveMode: "prompt" | "image" = isSeed3D ? "image" : propInputMode;
        const trimmedPrompt = propPrompt.trim();
        const chosenImage = effectiveMode === "image" ? imageOptions.find((img) => img.nodeId === propImageNodeId) : undefined;
        if (effectiveMode === "prompt" && !trimmedPrompt) {
            setPropError("请输入要生成的 3D 道具描述");
            return;
        }
        if (effectiveMode === "image" && !chosenImage) {
            setPropError("请先上传或选择一张参考图用于生成 3D 道具");
            return;
        }
        if (!confirmingProp) {
            setPropError(null);
            setConfirmingProp(true);
            return;
        }
        inFlightRef.current = true;
        setConfirmingProp(false);
        setGeneratingProp(true);
        setPropError(null);
        setPropNotice(null);
        try {
            const currentSpec = specRef.current;
            const propName =
                effectiveMode === "prompt" && trimmedPrompt
                    ? trimmedPrompt.slice(0, 14)
                    : chosenImage?.title || `3D道具 ${currentSpec.props.length + 1}`;
            const idemKey = `ui-3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const res = await generateDirectorCloud3DProp(
                projectId,
                {
                    model: hy3dModel,
                    prompt: effectiveMode === "prompt" ? trimmedPrompt || undefined : undefined,
                    propName,
                    sourceImageNodeId: chosenImage?.nodeId,
                    imageResourceId: chosenImage?.resourceId,
                    imageUrl: chosenImage?.resourceId ? undefined : chosenImage?.url,
                    enablePbr,
                    geometryQuality: isSeed3D ? geometryQuality : undefined,
                    textureResolution: isSeed3D && enablePbr ? textureResolution : undefined,
                },
                idemKey,
            );
            const latestSpec = specRef.current;
            const nextIndex = latestSpec.props.length;
            const nextProp: StageProp = {
                id: `prop-${Date.now().toString(36).slice(-4)}`,
                name: propName,
                preset: "crate",
                shape: "box",
                position: [((nextIndex % 4) - 1.5) * 1.4, 0, -2.0],
                scale: [1.2, 1.2, 1.2],
                glbResourceId: res.resourceId,
            };
            if (onAppendProp) {
                onAppendProp(nextProp);
            } else {
                onChangeSpec({ ...latestSpec, props: [...latestSpec.props, nextProp] });
            }
            if (!mountedRef.current) return;
            onSelectProp?.(nextProp.id);
            let costText = "";
            if (typeof res.costCny === "number" && res.costCny > 0) {
                if (typeof res.totalTokens === "number" && res.totalTokens > 0) {
                    costText = `（消耗 ${res.totalTokens.toLocaleString()} tokens，¥${res.costCny.toFixed(2)}）`;
                } else {
                    costText = `（消耗 ${res.creditsConsumed ?? "-"} 积分，¥${res.costCny.toFixed(2)}）`;
                }
            }
            setPropNotice(`已挂入 3D 道具「${propName}」${costText}`);
            setPropPromptState("");
        } catch (err) {
            if (!mountedRef.current) return;
            setPropError(err instanceof Error && err.message.trim() ? err.message.trim() : "3D 道具生成失败");
        } finally {
            inFlightRef.current = false;
            if (mountedRef.current) {
                setGeneratingProp(false);
            }
        }
    };

    const handleUploadGlbFile = async (file: File) => {
        if (readOnly || inFlightRef.current) return;
        const lowerName = file.name.toLowerCase();
        if (!lowerName.endsWith(".glb") && !lowerName.endsWith(".gltf")) {
            setGlbError("仅支持上传 .glb 或 .gltf 格式的 3D 模型");
            return;
        }
        inFlightRef.current = true;
        setUploadingGlb(true);
        setGlbError(null);
        setGlbNotice(null);
        try {
            const uploaded = await uploadResourceFile(file, "file", { fileName: file.name });
            const latestSpec = specRef.current;
            const nextIndex = latestSpec.props.length;
            const cleanTitle = file.name.replace(/\.(glb|gltf)$/i, "").trim().slice(0, 18) || `本地模型 ${nextIndex + 1}`;
            const nextProp: StageProp = {
                id: `prop-${Date.now().toString(36).slice(-4)}`,
                name: cleanTitle,
                preset: "crate",
                shape: "box",
                position: [((nextIndex % 4) - 1.5) * 1.4, 0, -2.0],
                scale: [1.4, 1.4, 1.4],
                rotationY: 0,
                glbResourceId: uploaded.id,
            };
            if (onAppendProp) {
                onAppendProp(nextProp);
            } else {
                onChangeSpec({ ...latestSpec, props: [...latestSpec.props, nextProp] });
            }
            if (!mountedRef.current) return;
            onSelectProp?.(nextProp.id);
            setGlbNotice(`已免费导入「${cleanTitle}」，可直接在画面拖动位置`);
        } catch (err) {
            if (!mountedRef.current) return;
            setGlbError(err instanceof Error && err.message.trim() ? err.message.trim() : "本地 3D 模型上传失败");
        } finally {
            inFlightRef.current = false;
            if (mountedRef.current) {
                setUploadingGlb(false);
            }
        }
    };

    return {
        hy3dModel,
        setHy3dModel,
        propInputMode,
        setPropInputMode,
        propPrompt,
        setPropPrompt,
        propImageNodeId,
        setPropImageNodeId,
        enablePbr,
        setEnablePbr,
        geometryQuality,
        setGeometryQuality,
        textureResolution,
        setTextureResolution,
        generatingProp,
        uploadingGlb,
        confirmingProp,
        setConfirmingProp,
        propNotice,
        propError,
        glbNotice,
        glbError,
        handleGenerateProp,
        handleUploadGlbFile,
    };
}

export function formatPrevisTier(model: { id: CloudPrevisModelId; label: string; badge: string }): {
    title: string;
    sub: string;
    priceHint: string;
} {
    switch (model.id) {
        case "wand-vega-previs-1.0-flash":
            return { title: "标准 Flash", sub: "性价比", priceHint: "约 ¥3–¥5" };
        case "wand-vega-previs-1.0-pro":
            return { title: "精细 Pro", sub: "高精调度", priceHint: "约 ¥8–¥15" };
        case "wand-vega-previs-1.0-lite":
            return { title: "轻量 Lite", sub: "省费用", priceHint: "约 ¥1" };
        default:
            return { title: model.badge || "标准", sub: "", priceHint: "按量结算" };
    }
}

export function formatPropTierTitle(id: CloudHy3DModelId, fallbackLabel: string): string {
    if (id === "hy-3d-3.6-flash") return "混元快速";
    if (id === "hy-3d-3.6") return "混元精细";
    if (id === "doubao-seed3d-3.0") return "豆包精雕";
    return fallbackLabel;
}

function formatSeed3DCostEstimate(quality: Seed3DGeometryQuality, enablePbr: boolean, texRes: Seed3DTextureResolution): string {
    const geomK: Record<Seed3DGeometryQuality, number> = {
        low: 14,
        medium: 18,
        high: 34,
        xhigh: 42,
        ultra: 182,
    };
    const texK = enablePbr ? (texRes === "8k" ? 36 : 24) : 0;
    const estCny = ((geomK[quality] ?? 14) + texK) * 0.08;
    if (!enablePbr) {
        return `无贴图素模约 ¥${estCny.toFixed(2)}（按 Token 实扣）`;
    }
    return `含 ${texRes.toUpperCase()} 彩色贴图约 ¥${estCny.toFixed(2)}（按 Token 实扣）`;
}

function formatSeed3DBadgePrice(quality: Seed3DGeometryQuality, enablePbr: boolean, texRes: Seed3DTextureResolution): string {
    const geomK: Record<Seed3DGeometryQuality, number> = {
        low: 14,
        medium: 18,
        high: 34,
        xhigh: 42,
        ultra: 182,
    };
    const texK = enablePbr ? (texRes === "8k" ? 36 : 24) : 0;
    const estCny = ((geomK[quality] ?? 14) + texK) * 0.08;
    return enablePbr ? `约 ¥${estCny.toFixed(2)}（${texRes.toUpperCase()} 贴图）` : `约 ¥${estCny.toFixed(2)}（素模）`;
}

export function useAvailablePrevisModels() {
    const channels = useConfigStore((s) => s.config.channels);
    const catalogPrevisIds = useMemo(() => {
        const ids = new Set<string>();
        for (const ch of channels || []) {
            for (const m of ch.models || []) {
                const raw = typeof m === "string" ? m : String((m as { id?: string })?.id || "");
                const clean = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
                if (clean.toLowerCase().includes("previs")) ids.add(clean);
            }
        }
        return ids;
    }, [channels]);
    return useMemo(() => {
        if (catalogPrevisIds.size === 0) return CLOUD_PREVIS_MODELS;
        const matched = CLOUD_PREVIS_MODELS.filter((m) => catalogPrevisIds.has(m.id));
        return matched.length > 0 ? matched : CLOUD_PREVIS_MODELS;
    }, [catalogPrevisIds]);
}

type DirectorV2CloudPopoverProps = {
    theme?: CanvasTheme;
    imageOptions: DirectorCloudImageOption[];
    customProps?: StageProp[];
    selectedPropId?: string | null;
    readOnly?: boolean;
    propController: DirectorCloudPropController;
    onUploadReferenceImage?: (file: File) => Promise<DirectorCloudImageOption | null>;
    onSelectProp?: (propId: string | null) => void;
    onUpdateProp?: (propId: string, patch: Partial<StageProp>) => void;
    onRemoveProp?: (propId: string) => void;
};

export function DirectorV2CloudPopover({
    imageOptions,
    customProps = [],
    selectedPropId = null,
    readOnly = false,
    propController,
    onUploadReferenceImage,
    onSelectProp,
    onUpdateProp,
    onRemoveProp,
}: DirectorV2CloudPopoverProps) {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const glbInputRef = useRef<HTMLInputElement | null>(null);
    const mountedRef = useRef(true);
    const [uploadingImage, setUploadingImage] = useState(false);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const selectedProp =
        (selectedPropId ? customProps.find((p) => p.id === selectedPropId) : undefined) || customProps[0] || null;
    const stepPropPosition = (prop: StageProp, axis: 0 | 1 | 2, delta: number) => {
        if (!onUpdateProp || readOnly) return;
        const next: Vec3 = [...prop.position] as Vec3;
        const raw = Number((next[axis] + delta).toFixed(2));
        next[axis] = axis === 1 ? Math.max(0, Math.min(6, raw)) : Math.max(-10, Math.min(10, raw));
        onUpdateProp(prop.id, { position: next });
    };
    const stepPropScale = (prop: StageProp, factor: number) => {
        if (!onUpdateProp || readOnly) return;
        const baseScale = prop.scale ?? [1, 1, 1];
        const next = baseScale.map((v) => Math.max(0.2, Math.min(6, Number((v * factor).toFixed(2))))) as Vec3;
        onUpdateProp(prop.id, { scale: next });
    };
    const stepPropYaw = (prop: StageProp, deltaDeg: number) => {
        if (!onUpdateProp || readOnly) return;
        const curDeg = Math.round(prop.rotationY || 0);
        const nextDeg = (((curDeg + deltaDeg) % 360) + 360) % 360;
        onUpdateProp(prop.id, { rotationY: nextDeg });
    };

    const selectedHy3dMeta = CLOUD_HY3D_MODELS.find((m) => m.id === propController.hy3dModel) || CLOUD_HY3D_MODELS[0];
    const isSeed3D = propController.hy3dModel === "doubao-seed3d-3.0";
    const needsImage = isSeed3D || propController.propInputMode === "image";
    const confirmPriceHint = isSeed3D
        ? formatSeed3DCostEstimate(propController.geometryQuality, propController.enablePbr, propController.textureResolution)
        : selectedHy3dMeta.priceHint;

    const handleUploadPick = async (file?: File) => {
        if (!file || !onUploadReferenceImage || readOnly) return;
        setUploadingImage(true);
        try {
            const uploaded = await onUploadReferenceImage(file);
            if (!mountedRef.current) return;
            if (uploaded) {
                propController.setPropImageNodeId(uploaded.nodeId);
            }
        } finally {
            if (mountedRef.current) setUploadingImage(false);
        }
    };

    return (
        <div
            data-testid="director-v2-cloud-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full right-0 z-[var(--z-popover)] mt-2 flex w-[min(392px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            {/* Local GLB Upload (¥0) */}
            <div
                className="flex flex-col gap-1.5 rounded-xl border border-dashed px-2.5 py-2"
                style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
            >
                <div className="flex items-center justify-between gap-2">
                    <input
                        ref={glbInputRef}
                        type="file"
                        accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                        className="hidden"
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) void propController.handleUploadGlbFile(file);
                        }}
                    />
                    <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold">导入本地 3D 模型（.glb）</div>
                        <div className="text-[10px]" style={{ color: "var(--director-hud-muted)" }}>
                            优先传单文件 .glb，Blender / 外部汽车道具直接免费进片场
                        </div>
                    </div>
                    <button
                        type="button"
                        data-testid="director-upload-glb-prop"
                        disabled={readOnly || propController.uploadingGlb || propController.generatingProp}
                        onClick={() => glbInputRef.current?.click()}
                        className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium disabled:opacity-45"
                        style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-hover)" }}
                    >
                        {propController.uploadingGlb ? <Loader2 className="size-3 animate-spin" /> : <FolderUp className="size-3" />}
                        <span>{propController.uploadingGlb ? "上传中…" : "上传 .glb · ¥0"}</span>
                    </button>
                </div>
                {propController.glbNotice ? <div className="text-[11px] text-emerald-700 dark:text-emerald-400">{propController.glbNotice}</div> : null}
                {propController.glbError ? <div className="text-[11px] text-red-600 dark:text-red-400">{propController.glbError}</div> : null}
            </div>

            {/* Dedicated 3D Object / Prop Generator */}
            <div className="flex flex-col gap-2" data-testid="director-v2-hy3d-panel">
                <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col gap-0.5">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                            <Box className="size-3.5" /> 3D 立体道具（挂入片场）
                            <span
                                className="rounded-full px-1.5 py-0.2 text-[10px] font-normal"
                                style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                            >
                                云端 · 付费
                            </span>
                        </span>
                        <span className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                            生成单件物品（商品、机车、武器）放进片场，环拍不穿帮
                        </span>
                    </div>
                    {isSeed3D ? (
                        <span
                            className="shrink-0 rounded-full px-2 py-0.5 text-[11px]"
                            style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                        >
                            仅参考图
                        </span>
                    ) : (
                        <button
                            type="button"
                            disabled={readOnly || propController.generatingProp}
                            onClick={() => propController.setPropInputMode(propController.propInputMode === "prompt" ? "image" : "prompt")}
                            className="director-btn-spring h-6 shrink-0 rounded-full border px-2.5 text-[11px] font-medium disabled:opacity-40"
                            style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                        >
                            {propController.propInputMode === "prompt" ? "切换参考图" : "切换文字"}
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="3D 道具模型">
                    {CLOUD_HY3D_MODELS.map((m) => {
                        const active = propController.hy3dModel === m.id;
                        return (
                            <button
                                key={m.id}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly || propController.generatingProp}
                                onClick={() => propController.setHy3dModel(m.id)}
                                title={m.label}
                                className="director-btn-spring flex flex-col items-start rounded-xl border px-2 py-1.5 text-left text-[11px] disabled:opacity-45"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                                }}
                            >
                                <span className="font-semibold">{formatPropTierTitle(m.id, m.label)}</span>
                                <span className="w-full truncate" style={{ color: "var(--director-hud-muted)" }}>{m.priceHint}</span>
                            </button>
                        );
                    })}
                </div>

                {isSeed3D ? (
                    <div className="flex flex-col gap-1.5" data-testid="director-v2-seed3d-options">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                                几何精度
                            </span>
                            <span
                                className="director-tabular text-[11px] font-medium"
                                data-testid="director-v2-seed3d-price"
                                style={{ color: "var(--director-hud-text)" }}
                            >
                                {formatSeed3DBadgePrice(propController.geometryQuality, propController.enablePbr, propController.textureResolution)}
                            </span>
                        </div>
                        <div className="grid grid-cols-5 gap-1" role="group" aria-label="Seed3D 几何精度">
                            {SEED3D_GEOMETRY_QUALITIES.map((q) => {
                                const active = propController.geometryQuality === q.id;
                                return (
                                    <button
                                        key={q.id}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={readOnly || propController.generatingProp}
                                        onClick={() => propController.setGeometryQuality(q.id)}
                                        className="director-btn-spring h-6 rounded-lg border px-1 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                    >
                                        {q.label.split(" ")[0]}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ) : null}

                <div className="flex flex-col gap-2">
                    {!needsImage ? (
                        <input
                            value={propController.propPrompt}
                            disabled={readOnly || propController.generatingProp}
                            onChange={(e) => propController.setPropPrompt(e.target.value)}
                            placeholder="如：复古咖啡赛车机车 / 透明玻璃香水瓶"
                            aria-label="3D 道具描述"
                            className="h-8 w-full rounded-xl border bg-transparent px-2.5 text-[12px] outline-none focus:border-[var(--director-glass-border-strong)] disabled:opacity-45"
                            style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                        />
                    ) : (
                        <div className="flex flex-col gap-1.5">
                            {onUploadReferenceImage ? (
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="image/*"
                                    className="hidden"
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = "";
                                        void handleUploadPick(file);
                                    }}
                                />
                            ) : null}

                            {imageOptions.length === 0 ? (
                                <div
                                    className="flex items-center justify-between gap-2 rounded-xl border border-dashed px-2.5 py-2 text-[11px]"
                                    style={{ borderColor: "var(--director-glass-border)", color: "var(--director-hud-muted)" }}
                                >
                                    <span>画布暂无参考图，直接传一张商品或道具图即可</span>
                                    {onUploadReferenceImage ? (
                                        <button
                                            type="button"
                                            disabled={readOnly || uploadingImage || propController.generatingProp}
                                            onClick={() => fileInputRef.current?.click()}
                                            className="director-btn-spring inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-45"
                                            style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                                        >
                                            {uploadingImage ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
                                            <span>{uploadingImage ? "上传中…" : "上传图片"}</span>
                                        </button>
                                    ) : null}
                                </div>
                            ) : (
                                <div className="flex max-h-20 flex-wrap items-center gap-1 overflow-y-auto" role="group" aria-label="道具参考图片">
                                    {imageOptions.map((img) => {
                                        const selected = propController.propImageNodeId === img.nodeId;
                                        return (
                                            <button
                                                key={img.nodeId}
                                                type="button"
                                                aria-pressed={selected}
                                                disabled={readOnly || propController.generatingProp}
                                                onClick={() => propController.setPropImageNodeId(img.nodeId)}
                                                className="director-btn-spring h-7 max-w-[150px] truncate rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                                style={{
                                                    borderColor: selected ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                                    background: selected ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                                    color: selected ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                                }}
                                            >
                                                {img.title || img.nodeId}
                                            </button>
                                        );
                                    })}
                                    {onUploadReferenceImage ? (
                                        <button
                                            type="button"
                                            disabled={readOnly || uploadingImage || propController.generatingProp}
                                            onClick={() => fileInputRef.current?.click()}
                                            className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border border-dashed px-2 text-[11px] font-medium disabled:opacity-45"
                                            style={{ borderColor: "var(--director-glass-border)", color: "var(--director-hud-muted)" }}
                                        >
                                            {uploadingImage ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
                                            <span>{uploadingImage ? "上传中…" : "上传新图"}</span>
                                        </button>
                                    ) : null}
                                </div>
                            )}
                        </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                role="switch"
                                aria-checked={propController.enablePbr}
                                aria-label="开启精细质感贴图"
                                title={isSeed3D ? "关闭仅生成无贴图素模（省去贴图费）；开启生成 4K/8K 彩色材质贴图" : "开启精细质感贴图，增强表面反光细节"}
                                disabled={readOnly || propController.generatingProp}
                                onClick={() => propController.setEnablePbr(!propController.enablePbr)}
                                className="director-switch disabled:opacity-45"
                            >
                                <span className="director-switch-knob" />
                            </button>
                            <span
                                className="text-[11px]"
                                title={isSeed3D ? "关闭仅生成无贴图素模（省去贴图费）；开启生成 4K/8K 彩色材质贴图" : "开启精细质感贴图，增强表面反光细节"}
                            >
                                {isSeed3D ? "彩色材质贴图" : "精细质感贴图"}
                            </span>
                            {isSeed3D ? (
                                propController.enablePbr ? (
                                    <div className="flex items-center gap-1" role="group" aria-label="贴图精度">
                                        {(["4k", "8k"] as const).map((resOpt) => {
                                            const active = propController.textureResolution === resOpt;
                                            return (
                                                <button
                                                    key={resOpt}
                                                    type="button"
                                                    aria-pressed={active}
                                                    disabled={readOnly || propController.generatingProp}
                                                    onClick={() => propController.setTextureResolution(resOpt)}
                                                    className="director-btn-spring h-5 rounded-md border px-1.5 text-[11px] font-medium disabled:opacity-45"
                                                    style={{
                                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                                        background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                                        color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                                    }}
                                                >
                                                    {resOpt.toUpperCase()}
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <span className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                                        关=无贴图素模
                                    </span>
                                )
                            ) : null}
                        </div>

                        <button
                            type="button"
                            disabled={readOnly || propController.generatingProp || propController.uploadingGlb || (needsImage && imageOptions.length === 0)}
                            onClick={() => void propController.handleGenerateProp()}
                            className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-3 text-[11px] font-semibold disabled:opacity-45"
                            style={{
                                background: propController.confirmingProp ? "#d97706" : "var(--director-primary-bg)",
                                color: propController.confirmingProp ? "#ffffff" : "var(--director-primary-fg)",
                            }}
                        >
                            {propController.generatingProp ? <Loader2 className="size-3 animate-spin" /> : <Box className="size-3" />}
                            <span>
                                {propController.generatingProp
                                    ? "生成中…"
                                    : propController.confirmingProp
                                      ? "确认扣费生成"
                                      : "生成 3D 道具"}
                            </span>
                        </button>
                    </div>
                </div>

                {propController.confirmingProp ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-500/12 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                        <span>将调用 {selectedHy3dMeta.label}（{confirmPriceHint}），再次点击确认扣费。</span>
                        <button type="button" onClick={() => propController.setConfirmingProp(false)} className="shrink-0 underline">
                            取消
                        </button>
                    </div>
                ) : null}
                {propController.propNotice ? <div className="text-[11px] text-emerald-700 dark:text-emerald-400">{propController.propNotice}</div> : null}
                {propController.propError ? <div className="text-[11px] text-red-600 dark:text-red-400">{propController.propError}</div> : null}
            </div>

            {/* Mounted Custom 3D Props List + Transform Controls */}
            {customProps.length > 0 ? (
                <div
                    className="flex flex-col gap-2 border-t pt-2.5"
                    style={{ borderColor: "var(--director-glass-border)" }}
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                            片场内已有 3D 道具（{customProps.length}）
                        </span>
                        <span className="text-[10px]" style={{ color: "var(--director-hud-muted)" }}>
                            可直接在 3D 画面拖动位置
                        </span>
                    </div>
                    <div className="flex max-h-24 flex-col gap-1 overflow-y-auto">
                        {customProps.map((prop) => {
                            const isSelected = selectedProp?.id === prop.id;
                            return (
                                <div
                                    key={prop.id}
                                    className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[11px]"
                                    style={{
                                        borderColor: isSelected ? "var(--director-primary-bg)" : "transparent",
                                        background: isSelected ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                                    }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => onSelectProp?.(prop.id)}
                                        className="min-w-0 flex-1 truncate text-left font-medium"
                                    >
                                        {prop.name || "3D 道具"}
                                    </button>
                                    {onRemoveProp && !readOnly ? (
                                        <button
                                            type="button"
                                            aria-label={`移除 3D 道具 ${prop.name || prop.id}`}
                                            onClick={() => onRemoveProp(prop.id)}
                                            className="director-btn-spring grid size-5 shrink-0 place-items-center rounded text-red-600 hover:bg-red-500/10 dark:text-red-400"
                                        >
                                            <Trash2 className="size-3" />
                                        </button>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>

                    {selectedProp && onUpdateProp ? (
                        <div
                            data-testid="director-prop-transform-controls"
                            className="flex flex-col gap-1.5 rounded-xl p-2 text-[11px]"
                            style={{ background: "var(--director-chip-bg)" }}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-medium">摆放微调：{selectedProp.name || "3D 道具"}</span>
                                <button
                                    type="button"
                                    disabled={readOnly}
                                    onClick={() =>
                                        onUpdateProp(selectedProp.id, {
                                            position: [0, 0, -2.0],
                                            scale: [1.4, 1.4, 1.4],
                                            rotationY: 0,
                                        })
                                    }
                                    className="text-[10px] underline opacity-75 hover:opacity-100 disabled:opacity-40"
                                >
                                    归位
                                </button>
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                                <div className="flex items-center justify-between rounded-lg px-1.5 py-1" style={{ background: "var(--director-chip-hover)" }}>
                                    <span style={{ color: "var(--director-hud-muted)" }}>左右</span>
                                    <div className="flex items-center gap-1">
                                        <button type="button" aria-label="道具向左" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 0, -0.4)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Minus className="size-3" /></button>
                                        <span className="director-tabular w-11 text-center">{selectedProp.position[0].toFixed(1)}m</span>
                                        <button type="button" aria-label="道具向右" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 0, 0.4)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Plus className="size-3" /></button>
                                    </div>
                                </div>
                                <div className="flex items-center justify-between rounded-lg px-1.5 py-1" style={{ background: "var(--director-chip-hover)" }}>
                                    <span style={{ color: "var(--director-hud-muted)" }}>前后</span>
                                    <div className="flex items-center gap-1">
                                        <button type="button" aria-label="道具向前" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 2, -0.4)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Minus className="size-3" /></button>
                                        <span className="director-tabular w-11 text-center">{selectedProp.position[2].toFixed(1)}m</span>
                                        <button type="button" aria-label="道具向后" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 2, 0.4)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Plus className="size-3" /></button>
                                    </div>
                                </div>
                                <div className="flex items-center justify-between rounded-lg px-1.5 py-1" style={{ background: "var(--director-chip-hover)" }}>
                                    <span style={{ color: "var(--director-hud-muted)" }}>高度</span>
                                    <div className="flex items-center gap-1">
                                        <button type="button" aria-label="道具降低" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 1, -0.25)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Minus className="size-3" /></button>
                                        <span className="director-tabular w-11 text-center">{selectedProp.position[1].toFixed(1)}m</span>
                                        <button type="button" aria-label="道具升高" disabled={readOnly} onClick={() => stepPropPosition(selectedProp, 1, 0.25)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Plus className="size-3" /></button>
                                    </div>
                                </div>
                                <div className="flex items-center justify-between rounded-lg px-1.5 py-1" style={{ background: "var(--director-chip-hover)" }}>
                                    <span style={{ color: "var(--director-hud-muted)" }}>大小</span>
                                    <div className="flex items-center gap-1">
                                        <button type="button" aria-label="道具缩小" disabled={readOnly} onClick={() => stepPropScale(selectedProp, 0.85)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Minus className="size-3" /></button>
                                        <span className="director-tabular w-11 text-center">{(selectedProp.scale?.[0] ?? 1).toFixed(1)}x</span>
                                        <button type="button" aria-label="道具放大" disabled={readOnly} onClick={() => stepPropScale(selectedProp, 1.2)} className="grid size-5 place-items-center rounded hover:bg-black/10 disabled:opacity-40"><Plus className="size-3" /></button>
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-center justify-between rounded-lg px-1.5 py-1" style={{ background: "var(--director-chip-hover)" }}>
                                <span className="inline-flex items-center gap-1" style={{ color: "var(--director-hud-muted)" }}>
                                    <RotateCw className="size-3" /> 朝向角度
                                </span>
                                <div className="flex items-center gap-1.5">
                                    <button type="button" aria-label="道具左转" disabled={readOnly} onClick={() => stepPropYaw(selectedProp, -30)} className="rounded-md border px-1.5 py-0.5 text-[10px] hover:bg-black/10 disabled:opacity-40" style={{ borderColor: "var(--director-glass-border)" }}>左转 30°</button>
                                    <span className="director-tabular w-10 text-center font-medium">
                                        {Math.round((((selectedProp.rotationY || 0) % 360) + 360) % 360)}°
                                    </span>
                                    <button type="button" aria-label="道具右转" disabled={readOnly} onClick={() => stepPropYaw(selectedProp, 30)} className="rounded-md border px-1.5 py-0.5 text-[10px] hover:bg-black/10 disabled:opacity-40" style={{ borderColor: "var(--director-glass-border)" }}>右转 30°</button>
                                </div>
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
