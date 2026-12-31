import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Cloud, Cpu, Film, Loader2, RefreshCw, Sparkles } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { STAGE_TEMPLATES } from "@/lib/director-v2/presets";
import { templatePropsFor } from "@/lib/director-v2/compiler";
import type { DirectorStageSpec, ReconstructionMode, StageProp } from "@/lib/director-v2/types";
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
    confirmingProp: boolean;
    setConfirmingProp: (next: boolean) => void;
    propNotice: string | null;
    propError: string | null;
    handleGenerateProp: () => Promise<void>;
};

export function useDirectorCloudProp({
    projectId,
    spec,
    imageOptions,
    readOnly,
    onChangeSpec,
    onAppendProp,
}: {
    projectId: string;
    spec: DirectorStageSpec;
    imageOptions: DirectorCloudImageOption[];
    readOnly: boolean;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
}): DirectorCloudPropController {
    const [hy3dModel, setHy3dModelState] = useState<CloudHy3DModelId>("hy-3d-3.6-flash");
    const [propInputMode, setPropInputModeState] = useState<"prompt" | "image">("prompt");
    const [propPrompt, setPropPromptState] = useState("");
    const [propImageNodeId, setPropImageNodeIdState] = useState(spec.stage.sourceImageNodeId || imageOptions[0]?.nodeId || "");
    const [enablePbr, setEnablePbrState] = useState(false);
    const [geometryQuality, setGeometryQualityState] = useState<Seed3DGeometryQuality>("low");
    const [textureResolution, setTextureResolutionState] = useState<Seed3DTextureResolution>("4k");
    const [generatingProp, setGeneratingProp] = useState(false);
    const [confirmingProp, setConfirmingProp] = useState(false);
    const [propNotice, setPropNotice] = useState<string | null>(null);
    const [propError, setPropError] = useState<string | null>(null);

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
            setPropError("请选择一张参考图用于生成 3D 道具");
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
        confirmingProp,
        setConfirmingProp,
        propNotice,
        propError,
        handleGenerateProp,
    };
}

type DirectorV2ScenePopoverProps = {
    spec: DirectorStageSpec;
    theme?: CanvasTheme;
    imageOptions: DirectorCloudImageOption[];
    allowLocalEngine: boolean;
    engineMode: ReconstructionMode;
    reconstructing: boolean;
    readOnly: boolean;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onReconstruct: (mode: ReconstructionMode, sourceNodeId?: string) => void;
};

export function DirectorV2ScenePopover({
    spec,
    imageOptions,
    allowLocalEngine,
    engineMode,
    reconstructing,
    readOnly,
    onChangeSpec,
    onReconstruct,
}: DirectorV2ScenePopoverProps) {
    return (
        <div
            data-testid="director-v2-scene-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full left-0 z-[var(--z-popover)] mt-2 flex w-[min(340px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            <div className="flex flex-col gap-1.5">
                <div className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    内置场景模板
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                    {STAGE_TEMPLATES.map((t) => {
                        const active = spec.stage.kind !== "metric_3d" && (spec.stage.templateId || "empty_studio") === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly}
                                onClick={() => {
                                    if (readOnly) return;
                                    onChangeSpec({
                                        ...spec,
                                        stage: { ...spec.stage, kind: "template", templateId: t.id },
                                        props: templatePropsFor(t.id),
                                    });
                                }}
                                className="director-btn-spring h-7 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                }}
                            >
                                {t.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div
                className="flex items-center justify-between gap-2 border-t pt-2.5"
                style={{ borderColor: "var(--director-glass-border)" }}
            >
                <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    角色形态
                </span>
                <div
                    className="flex items-center gap-0.5 rounded-xl p-0.5 text-[11px]"
                    style={{ background: "var(--director-chip-bg)" }}
                >
                    {(
                        [
                            ["capsule", "色块胶囊"],
                            ["mannequin", "写实人形"],
                        ] as const
                    ).map(([styleId, label]) => {
                        const active = (spec.stage.actorStyle || "capsule") === styleId;
                        return (
                            <button
                                key={styleId}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly}
                                onClick={() => {
                                    if (readOnly) return;
                                    onChangeSpec({ ...spec, stage: { ...spec.stage, actorStyle: styleId } });
                                }}
                                className="director-btn-spring inline-flex h-6 items-center rounded-lg px-2.5 font-medium disabled:opacity-45"
                                style={{
                                    background: active ? "var(--director-primary-bg)" : "transparent",
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                                }}
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div
                className="flex flex-col gap-2 border-t pt-2.5"
                style={{ borderColor: "var(--director-glass-border)" }}
            >
                <div className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    单图 3D 空间重建
                </div>
                {allowLocalEngine ? (
                    <div
                        className="grid grid-cols-2 gap-1 rounded-xl p-0.5 text-[11px]"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <button
                            type="button"
                            aria-pressed={engineMode === "cloud"}
                            disabled={readOnly}
                            onClick={() => {
                                if (readOnly) return;
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "cloud" } });
                            }}
                            className="director-btn-spring inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 font-medium disabled:opacity-45"
                            style={{
                                background: engineMode === "cloud" ? "var(--director-primary-bg)" : "transparent",
                                color: engineMode === "cloud" ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                            }}
                        >
                            <Cloud className="size-3 shrink-0" />
                            <span>云端 3D 重建（推荐）</span>
                        </button>
                        <button
                            type="button"
                            aria-pressed={engineMode === "local"}
                            disabled={readOnly}
                            onClick={() => {
                                if (readOnly) return;
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "local" } });
                            }}
                            className="director-btn-spring inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 font-medium disabled:opacity-45"
                            style={{
                                background: engineMode === "local" ? "var(--director-primary-bg)" : "transparent",
                                color: engineMode === "local" ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                            }}
                        >
                            <Cpu className="size-3 shrink-0" />
                            <span>本地免费深度</span>
                        </button>
                    </div>
                ) : (
                    <span
                        data-testid="director-v2-web-cloud-badge"
                        className="inline-flex h-7 w-fit items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium"
                        style={{ borderColor: "var(--director-glass-border)" }}
                    >
                        <Cloud className="size-3" />
                        云端 3D 重建
                    </span>
                )}

                {imageOptions.length > 0 ? (
                    <div className="flex flex-col gap-2">
                        <div
                            className="flex max-h-24 flex-wrap gap-1 overflow-y-auto"
                            role="group"
                            aria-label="选择实景参考图"
                        >
                            {imageOptions.map((img) => {
                                const selected = spec.stage.sourceImageNodeId === img.nodeId;
                                return (
                                    <button
                                        key={img.nodeId}
                                        type="button"
                                        aria-pressed={selected}
                                        disabled={readOnly}
                                        onClick={() => {
                                            if (readOnly) return;
                                            onChangeSpec({
                                                ...spec,
                                                stage: {
                                                    ...spec.stage,
                                                    sourceImageNodeId: selected ? undefined : img.nodeId,
                                                    sourceImageTitle: selected ? undefined : img.title,
                                                },
                                            });
                                        }}
                                        className="director-btn-spring h-7 max-w-[160px] truncate rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: selected ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: selected ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: selected ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                        title={img.title || img.nodeId}
                                    >
                                        {img.title || img.nodeId}
                                    </button>
                                );
                            })}
                        </div>
                        <button
                            type="button"
                            disabled={readOnly || reconstructing || !spec.stage.sourceImageNodeId}
                            onClick={() => {
                                if (readOnly) return;
                                onReconstruct(engineMode, spec.stage.sourceImageNodeId);
                            }}
                            className="director-btn-spring inline-flex h-7 w-full items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium disabled:opacity-40"
                            style={{
                                borderColor: "var(--director-glass-border-strong)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            <RefreshCw className={`size-3 ${reconstructing ? "animate-spin" : ""}`} />
                            <span>{reconstructing ? "重建中…" : "用选中实景图重建 3D"}</span>
                        </button>
                    </div>
                ) : (
                    <div className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                        画布添加实景参考图后，可在此一键重建 3D 空间。
                    </div>
                )}
            </div>
        </div>
    );
}

export function formatPrevisTier(model: { id: CloudPrevisModelId; label: string; badge: string }): { title: string; sub: string } {
    switch (model.id) {
        case "wand-vega-previs-1.0-flash":
            return { title: "标准", sub: "性价比" };
        case "wand-vega-previs-1.0-pro":
            return { title: "精细", sub: "高精调度" };
        case "wand-vega-previs-1.0-lite":
            return { title: "轻量", sub: "省积分" };
        default:
            return { title: model.badge || "标准", sub: "" };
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
        return `仅无色白模约 ¥${estCny.toFixed(2)}（按 Token 实扣）`;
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
    return enablePbr ? `约 ¥${estCny.toFixed(2)}（${texRes.toUpperCase()} 贴图）` : `约 ¥${estCny.toFixed(2)}（仅白模）`;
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
    readOnly?: boolean;
    propController: DirectorCloudPropController;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
};

export function DirectorV2CloudPopover({
    imageOptions,
    readOnly = false,
    propController,
    onCreateCloudPrevisDraft,
}: DirectorV2CloudPopoverProps) {
    const previsModelOptions = useAvailablePrevisModels();

    const [previsModel, setPrevisModel] = useState<CloudPrevisModelId>(previsModelOptions[0]?.id || "wand-vega-previs-1.0-flash");
    const selectedHy3dMeta = CLOUD_HY3D_MODELS.find((m) => m.id === propController.hy3dModel) || CLOUD_HY3D_MODELS[0];
    const isSeed3D = propController.hy3dModel === "doubao-seed3d-3.0";
    const confirmPriceHint = isSeed3D
        ? formatSeed3DCostEstimate(propController.geometryQuality, propController.enablePbr, propController.textureResolution)
        : selectedHy3dMeta.priceHint;

    return (
        <div
            data-testid="director-v2-cloud-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full right-0 z-[var(--z-popover)] mt-2 flex w-[min(384px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            {/* 3D Prop Generator */}
            <div className="flex flex-col gap-2" data-testid="director-v2-hy3d-panel">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                        <Box className="size-3.5" /> 3D 道具
                    </span>
                    {isSeed3D ? (
                        <span className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                            仅支持参考图
                        </span>
                    ) : (
                        <button
                            type="button"
                            disabled={readOnly || propController.generatingProp}
                            onClick={() => propController.setPropInputMode(propController.propInputMode === "prompt" ? "image" : "prompt")}
                            className="director-btn-spring h-6 rounded-full border px-2.5 text-[11px] font-medium disabled:opacity-40"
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
                                <span className="truncate w-full" style={{ color: "var(--director-hud-muted)" }}>{m.priceHint}</span>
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
                            <span className="text-[11px] font-medium" data-testid="director-v2-seed3d-price" style={{ color: "var(--director-hud-text)" }}>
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
                    {!isSeed3D && propController.propInputMode === "prompt" ? (
                        <input
                            value={propController.propPrompt}
                            disabled={readOnly || propController.generatingProp}
                            onChange={(e) => propController.setPropPrompt(e.target.value)}
                            placeholder="如：复古咖啡赛车机车"
                            aria-label="3D 道具描述"
                            className="h-8 w-full rounded-xl border bg-transparent px-2.5 text-[12px] outline-none focus:border-[var(--director-glass-border-strong)] disabled:opacity-45"
                            style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                        />
                    ) : imageOptions.length === 0 ? (
                        <div className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                            画布暂无可用图片节点，请先上传或生成一张参考图
                        </div>
                    ) : (
                        <div className="flex max-h-20 flex-wrap gap-1 overflow-y-auto" role="group" aria-label="道具参考图片">
                            {imageOptions.map((img) => {
                                const selected = propController.propImageNodeId === img.nodeId;
                                return (
                                    <button
                                        key={img.nodeId}
                                        type="button"
                                        aria-pressed={selected}
                                        disabled={readOnly || propController.generatingProp}
                                        onClick={() => propController.setPropImageNodeId(img.nodeId)}
                                        className="director-btn-spring h-7 max-w-[160px] truncate rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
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
                        </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                role="switch"
                                aria-checked={propController.enablePbr}
                                aria-label="开启精细质感贴图"
                                title={isSeed3D ? "关闭仅生成无色白模（省去贴图费）；开启生成 4K/8K 彩色材质贴图" : "开启精细质感贴图，增强表面反光细节"}
                                disabled={readOnly || propController.generatingProp}
                                onClick={() => propController.setEnablePbr(!propController.enablePbr)}
                                className="director-switch disabled:opacity-45"
                            >
                                <span className="director-switch-knob" />
                            </button>
                            <span className="text-[11px]" title={isSeed3D ? "关闭仅生成无色白模（省去贴图费）；开启生成 4K/8K 彩色材质贴图" : "开启精细质感贴图，增强表面反光细节"}>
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
                                                    className="director-btn-spring h-5 rounded-md border px-1.5 text-[10px] font-medium disabled:opacity-45"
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
                                    <span className="text-[10px]" style={{ color: "var(--director-hud-muted)" }}>
                                        关=仅白模
                                    </span>
                                )
                            ) : null}
                        </div>

                        <button
                            type="button"
                            disabled={readOnly || propController.generatingProp || ((isSeed3D || propController.propInputMode === "image") && imageOptions.length === 0)}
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

            {/* AI Dynamic Previs */}
            <div
                className="flex flex-col gap-2 border-t pt-2.5"
                style={{ borderColor: "var(--director-glass-border)" }}
                data-testid="director-v2-previs-panel"
            >
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                        <Film className="size-3.5" /> AI 动态预演
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                        复杂动作 / 大动态
                    </span>
                </div>
                <div className="grid grid-cols-3 gap-1" role="group" aria-label="AI 动态预演档位">
                    {previsModelOptions.map((m) => {
                        const active = previsModel === m.id;
                        const tier = formatPrevisTier(m);
                        return (
                            <button
                                key={m.id}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly}
                                onClick={() => setPrevisModel(m.id)}
                                title={m.label}
                                className="director-btn-spring flex flex-col items-center rounded-xl border px-1.5 py-1.5 text-[11px] disabled:opacity-45"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                                }}
                            >
                                <span className="font-semibold">{tier.title}</span>
                                <span style={{ color: "var(--director-hud-muted)" }}>{tier.sub}</span>
                            </button>
                        );
                    })}
                </div>
                {onCreateCloudPrevisDraft ? (
                    <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                            if (readOnly) return;
                            onCreateCloudPrevisDraft(previsModel);
                        }}
                        className="director-btn-spring inline-flex h-7 w-full items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium hover:border-[var(--director-glass-border-strong)] disabled:opacity-40"
                        style={{
                            borderColor: "var(--director-glass-border-strong)",
                            background: "var(--director-chip-bg)",
                        }}
                    >
                        <Sparkles className="size-3" />
                        <span>生成动态预演草稿</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
