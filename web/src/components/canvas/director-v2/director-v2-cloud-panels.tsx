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
    generateDirectorCloud3DProp,
    type CloudHy3DModelId,
    type CloudPrevisModelId,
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
    const [enablePbr, setEnablePbr] = useState(false);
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

    const setHy3dModel = (model: CloudHy3DModelId) => {
        setHy3dModelState(model);
        setConfirmingProp(false);
    };
    const setPropInputMode = (mode: "prompt" | "image") => {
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

    const handleGenerateProp = async () => {
        if (readOnly || inFlightRef.current) return;
        const trimmedPrompt = propPrompt.trim();
        const chosenImage = propInputMode === "image" ? imageOptions.find((img) => img.nodeId === propImageNodeId) : undefined;
        if (propInputMode === "prompt" && !trimmedPrompt) {
            setPropError("请输入要生成的 3D 道具描述");
            return;
        }
        if (propInputMode === "image" && !chosenImage) {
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
            const propName = trimmedPrompt ? trimmedPrompt.slice(0, 14) : chosenImage?.title || `3D道具 ${currentSpec.props.length + 1}`;
            const idemKey = `ui-hy3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
            const res = await generateDirectorCloud3DProp(
                projectId,
                {
                    model: hy3dModel,
                    prompt: trimmedPrompt || undefined,
                    propName,
                    sourceImageNodeId: chosenImage?.nodeId,
                    imageResourceId: chosenImage?.resourceId,
                    imageUrl: chosenImage?.resourceId ? undefined : chosenImage?.url,
                    enablePbr,
                },
                idemKey,
            );
            // 付费 3D 道具生成成功后始终写入片场节点，避免浮层收起或切回画布时丢失结果。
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
            const costText =
                typeof res.costCny === "number" && res.costCny > 0
                    ? `（消耗 ${res.creditsConsumed ?? "-"} 积分，¥${res.costCny.toFixed(2)}）`
                    : "";
            setPropNotice(`已挂入 3D 道具「${propName}」${costText}`);
            setPropPromptState("");
        } catch (err) {
            if (!mountedRef.current) return;
            setPropError(err instanceof Error && err.message.trim() ? err.message.trim() : "混元 3D 道具生成失败");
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
    theme: CanvasTheme;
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
    theme,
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
            className="absolute top-full left-0 z-[var(--z-popover)] mt-1.5 flex w-[min(340px,100%)] flex-col gap-3 rounded-[var(--r-lg)] border p-3 text-[12px] shadow-xl"
            style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}
        >
            <div className="flex flex-col gap-1.5">
                <div className="text-[11px] font-medium opacity-70">内置场景模板</div>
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
                                className="h-7 rounded-[var(--r-sm)] border px-2 text-[11px] font-medium transition-colors disabled:opacity-50"
                                style={{
                                    borderColor: active ? "var(--director-accent)" : theme.node.stroke,
                                    background: active ? "var(--director-accent)" : "transparent",
                                    color: active ? "var(--director-on-accent)" : theme.node.text,
                                }}
                            >
                                {t.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                <span className="text-[11px] font-medium opacity-70">角色形态</span>
                <div className="flex items-center gap-0.5 rounded-[var(--r-md)] border p-0.5 text-[11px]" style={{ borderColor: theme.node.stroke }}>
                    {(
                        [
                            ["capsule", "色块胶囊"],
                            ["mannequin", "高幅人形"],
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
                                className="inline-flex h-6 items-center rounded-[var(--r-sm)] px-2 font-medium transition-colors disabled:opacity-50"
                                style={{
                                    background: active ? "var(--director-accent)" : "transparent",
                                    color: active ? "var(--director-on-accent)" : theme.node.text,
                                }}
                            >
                                {label}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="flex flex-col gap-2 border-t pt-2.5" style={{ borderColor: theme.node.stroke }}>
                <div className="text-[11px] font-medium opacity-70">单图 3D 空间重建</div>
                {allowLocalEngine ? (
                    <div className="grid grid-cols-2 gap-1 rounded-[var(--r-md)] border p-0.5 text-[11px]" style={{ borderColor: theme.node.stroke }}>
                        <button
                            type="button"
                            aria-pressed={engineMode === "cloud"}
                            disabled={readOnly}
                            onClick={() => {
                                if (readOnly) return;
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "cloud" } });
                            }}
                            className="inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] px-2 font-medium transition-colors disabled:opacity-50"
                            style={{
                                background: engineMode === "cloud" ? "var(--director-accent)" : "transparent",
                                color: engineMode === "cloud" ? "var(--director-on-accent)" : theme.node.text,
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
                            className="inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] px-2 font-medium transition-colors disabled:opacity-50"
                            style={{
                                background: engineMode === "local" ? "var(--director-accent)" : "transparent",
                                color: engineMode === "local" ? "var(--director-on-accent)" : theme.node.text,
                            }}
                        >
                            <Cpu className="size-3 shrink-0" />
                            <span>本地免费深度</span>
                        </button>
                    </div>
                ) : (
                    <span
                        data-testid="director-v2-web-cloud-badge"
                        className="inline-flex h-7 w-fit items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[11px] font-medium"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                    >
                        <Cloud className="size-3 text-[var(--director-accent)]" />
                        云端 3D 重建
                    </span>
                )}

                {imageOptions.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                        <select
                            aria-label="选择实景参考图"
                            disabled={readOnly}
                            value={spec.stage.sourceImageNodeId || ""}
                            onChange={(e) => {
                                if (readOnly) return;
                                const img = imageOptions.find((o) => o.nodeId === e.target.value);
                                onChangeSpec({
                                    ...spec,
                                    stage: {
                                        ...spec.stage,
                                        sourceImageNodeId: img?.nodeId,
                                        sourceImageTitle: img?.title,
                                    },
                                });
                            }}
                            className="h-7 min-w-0 flex-1 rounded-[var(--r-sm)] border bg-transparent px-2 text-[11px] disabled:opacity-50"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <option value="">选择画布参考图…</option>
                            {imageOptions.map((img) => (
                                <option key={img.nodeId} value={img.nodeId}>
                                    {img.title || img.nodeId}
                                </option>
                            ))}
                        </select>
                        <button
                            type="button"
                            disabled={readOnly || reconstructing || !spec.stage.sourceImageNodeId}
                            onClick={() => {
                                if (readOnly) return;
                                onReconstruct(engineMode, spec.stage.sourceImageNodeId);
                            }}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[11px] font-medium disabled:opacity-40"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <RefreshCw className={`size-3 ${reconstructing ? "animate-spin" : ""}`} />
                            <span>{reconstructing ? "重建中…" : "重建 3D"}</span>
                        </button>
                    </div>
                ) : (
                    <div className="text-[11px] opacity-55">画布添加实景参考图后，可在此一键重建 3D 空间。</div>
                )}
            </div>
        </div>
    );
}

type DirectorV2CloudPopoverProps = {
    theme: CanvasTheme;
    imageOptions: DirectorCloudImageOption[];
    readOnly?: boolean;
    propController: DirectorCloudPropController;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
};

export function DirectorV2CloudPopover({
    theme,
    imageOptions,
    readOnly = false,
    propController,
    onCreateCloudPrevisDraft,
}: DirectorV2CloudPopoverProps) {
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
    const previsModelOptions = useMemo(() => {
        if (catalogPrevisIds.size === 0) return CLOUD_PREVIS_MODELS;
        const matched = CLOUD_PREVIS_MODELS.filter((m) => catalogPrevisIds.has(m.id));
        return matched.length > 0 ? matched : CLOUD_PREVIS_MODELS;
    }, [catalogPrevisIds]);

    const [previsModel, setPrevisModel] = useState<CloudPrevisModelId>(previsModelOptions[0]?.id || "wand-vega-previs-1.0-flash");
    const selectedHy3dMeta = CLOUD_HY3D_MODELS.find((m) => m.id === propController.hy3dModel) || CLOUD_HY3D_MODELS[0];

    return (
        <div
            data-testid="director-v2-cloud-popover"
            className="absolute top-full right-0 z-[var(--z-popover)] mt-1.5 flex w-[min(368px,100%)] flex-col gap-3 rounded-[var(--r-lg)] border p-3 text-[12px] shadow-xl"
            style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}
        >
            {/* Cloud Hy3D 3.6 Prop Generator */}
            <div className="flex flex-col gap-2" data-testid="director-v2-hy3d-panel">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium opacity-75">
                        <Box className="size-3.5 text-[var(--director-accent)]" /> 混元 3D 道具（挂入片场）
                    </span>
                    <button
                        type="button"
                        disabled={readOnly || propController.generatingProp}
                        onClick={() => propController.setPropInputMode(propController.propInputMode === "prompt" ? "image" : "prompt")}
                        className="h-6 rounded border px-2 text-[11px] disabled:opacity-40"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        {propController.propInputMode === "prompt" ? "切换参考图" : "切换文字"}
                    </button>
                </div>

                <select
                    aria-label="混元 3D 模型"
                    disabled={readOnly || propController.generatingProp}
                    value={propController.hy3dModel}
                    onChange={(e) => propController.setHy3dModel(e.target.value as CloudHy3DModelId)}
                    className="h-7 rounded border bg-transparent px-2 text-[11px] disabled:opacity-50"
                    style={{ borderColor: theme.node.stroke }}
                >
                    {CLOUD_HY3D_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                            {m.label} · {m.priceHint}
                        </option>
                    ))}
                </select>

                <div className="flex items-center gap-1.5">
                    {propController.propInputMode === "prompt" ? (
                        <input
                            value={propController.propPrompt}
                            disabled={readOnly || propController.generatingProp}
                            onChange={(e) => propController.setPropPrompt(e.target.value)}
                            placeholder="如：复古咖啡赛车机车"
                            aria-label="混元 3D 道具描述"
                            className="h-7 min-w-0 flex-1 rounded border bg-transparent px-2 text-[11px] outline-none focus:border-[var(--director-accent)] disabled:opacity-50"
                            style={{ borderColor: theme.node.stroke }}
                        />
                    ) : (
                        <select
                            aria-label="道具参考图片"
                            disabled={readOnly || propController.generatingProp}
                            value={propController.propImageNodeId}
                            onChange={(e) => propController.setPropImageNodeId(e.target.value)}
                            className="h-7 min-w-0 flex-1 rounded border bg-transparent px-2 text-[11px] disabled:opacity-50"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            {imageOptions.length === 0 ? <option value="">无可用图片节点</option> : null}
                            {imageOptions.map((img) => (
                                <option key={img.nodeId} value={img.nodeId}>
                                    {img.title || img.nodeId}
                                </option>
                            ))}
                        </select>
                    )}
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px]">
                        <input
                            type="checkbox"
                            disabled={readOnly || propController.generatingProp}
                            checked={propController.enablePbr}
                            onChange={(e) => propController.setEnablePbr(e.target.checked)}
                            aria-label="开启 PBR 材质"
                            className="accent-[var(--director-accent)]"
                        />
                        <span>PBR</span>
                    </label>
                    <button
                        type="button"
                        disabled={readOnly || propController.generatingProp}
                        onClick={() => void propController.handleGenerateProp()}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[var(--r-sm)] px-2.5 text-[11px] font-medium text-white disabled:opacity-50"
                        style={{ background: propController.confirmingProp ? "#d97706" : "var(--director-accent)", color: propController.confirmingProp ? undefined : "var(--director-on-accent)" }}
                    >
                        {propController.generatingProp ? <Loader2 className="size-3 animate-spin" /> : <Box className="size-3" />}
                        <span>
                            {propController.generatingProp
                                ? "生成中…"
                                : propController.confirmingProp
                                  ? `确认生成（${selectedHy3dMeta.priceHint}）`
                                  : "生成 3D 道具"}
                        </span>
                    </button>
                </div>

                {propController.confirmingProp ? (
                    <div className="flex items-center justify-between gap-2 rounded bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                        <span>将调用 {selectedHy3dMeta.label}（{selectedHy3dMeta.priceHint}），再次点击确认扣费。</span>
                        <button type="button" onClick={() => propController.setConfirmingProp(false)} className="shrink-0 underline">
                            取消
                        </button>
                    </div>
                ) : null}
                {propController.propNotice ? <div className="text-[11px] text-emerald-700 dark:text-emerald-400">{propController.propNotice}</div> : null}
                {propController.propError ? <div className="text-[11px] text-red-600 dark:text-red-400">{propController.propError}</div> : null}
            </div>

            {/* Cloud WAND-Vega-Previs */}
            <div className="flex flex-col gap-2 border-t pt-2.5" style={{ borderColor: theme.node.stroke }} data-testid="director-v2-previs-panel">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium opacity-75">
                    <Film className="size-3.5 text-[var(--director-accent)]" /> 云端 WAND 动态预演（复杂巨兽 / 腾空动作）
                </span>
                <select
                    aria-label="WAND 预演模型"
                    disabled={readOnly}
                    value={previsModel}
                    onChange={(e) => setPrevisModel(e.target.value as CloudPrevisModelId)}
                    className="h-7 w-full rounded border bg-transparent px-2 text-[11px] disabled:opacity-50"
                    style={{ borderColor: theme.node.stroke }}
                >
                    {previsModelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                            {m.label}（{m.badge}）
                        </option>
                    ))}
                </select>
                {onCreateCloudPrevisDraft ? (
                    <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                            if (readOnly) return;
                            onCreateCloudPrevisDraft(previsModel);
                        }}
                        className="inline-flex h-7 w-full items-center justify-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[11px] font-medium hover:border-[var(--director-accent)] disabled:opacity-40"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        <Sparkles className="size-3 text-[var(--director-accent)]" />
                        <span>创建 WAND Previs 草稿</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
