import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Clapperboard, Film, Layers, Loader2, Sparkles } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import type { DirectorStageSpec, StageProp } from "@/lib/director-v2/types";
import { useConfigStore } from "@/stores/use-config-store";
import {
    applyMultiCutPreset,
    CLOUD_HY3D_MODELS,
    CLOUD_PREVIS_MODELS,
    generateDirectorCloud3DProp,
    MULTI_CUT_PRESETS,
    type CloudHy3DModelId,
    type CloudPrevisModelId,
    type MultiCutPresetId,
} from "@/services/api/director-cloud";

export type DirectorCloudImageOption = {
    nodeId: string;
    title: string;
    resourceId?: string;
    url?: string;
};

type DirectorV2CloudPanelsProps = {
    projectId: string;
    spec: DirectorStageSpec;
    theme: CanvasTheme;
    imageOptions: DirectorCloudImageOption[];
    exportSequence: boolean;
    readOnly?: boolean;
    onToggleExportSequence: (next: boolean) => void;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
};

export function DirectorV2CloudPanels({
    projectId,
    spec,
    theme,
    imageOptions,
    exportSequence,
    readOnly = false,
    onToggleExportSequence,
    onChangeSpec,
    onAppendProp,
    onCreateCloudPrevisDraft,
}: DirectorV2CloudPanelsProps) {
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
    const [hy3dModel, setHy3dModel] = useState<CloudHy3DModelId>("hy-3d-3.6-flash");
    const [propInputMode, setPropInputMode] = useState<"prompt" | "image">("prompt");
    const [propPrompt, setPropPrompt] = useState("");
    const [propImageNodeId, setPropImageNodeId] = useState(spec.stage.sourceImageNodeId || imageOptions[0]?.nodeId || "");
    const [enablePbr, setEnablePbr] = useState(false);
    const [generatingProp, setGeneratingProp] = useState(false);
    const [confirmingProp, setConfirmingProp] = useState(false);
    const [propNotice, setPropNotice] = useState<string | null>(null);
    const [propError, setPropError] = useState<string | null>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const handleApplyPreset = (presetId: MultiCutPresetId) => {
        if (readOnly) return;
        onChangeSpec(applyMultiCutPreset(spec, presetId));
        if (!exportSequence) onToggleExportSequence(true);
    };

    const selectedHy3dMeta = CLOUD_HY3D_MODELS.find((m) => m.id === hy3dModel) || CLOUD_HY3D_MODELS[0];

    const handleGenerateProp = async () => {
        if (readOnly) return;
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
        setConfirmingProp(false);
        setGeneratingProp(true);
        setPropError(null);
        setPropNotice(null);
        try {
            const propName = trimmedPrompt ? trimmedPrompt.slice(0, 14) : chosenImage?.title || `3D道具 ${spec.props.length + 1}`;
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
            if (!mountedRef.current) return;
            const nextIndex = spec.props.length;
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
                onChangeSpec({ ...spec, props: [...spec.props, nextProp] });
            }
            const costText =
                typeof res.costCny === "number" && res.costCny > 0
                    ? `（消耗 ${res.creditsConsumed ?? "-"} 积分，¥${res.costCny.toFixed(2)}）`
                    : "";
            setPropNotice(`已挂入 3D 道具「${propName}」${costText}`);
            setPropPrompt("");
        } catch (err) {
            if (!mountedRef.current) return;
            setPropError(err instanceof Error && err.message.trim() ? err.message.trim() : "混元 3D 道具生成失败");
        } finally {
            if (mountedRef.current) {
                setGeneratingProp(false);
            }
        }
    };

    return (
        <div
            className="mb-2 flex flex-col gap-2 rounded-[var(--r-lg)] border px-3 py-2 text-[12px]"
            style={{ background: theme.node.fill, borderColor: theme.node.stroke }}
        >
            {/* Row 1: Multi-cut shot switcher + 3 presets + sequence toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 font-medium opacity-70">
                        <Clapperboard className="size-3.5" /> 多镜切换：
                    </span>
                    {spec.shots.map((shot, idx) => (
                        <button
                            key={shot.id}
                            type="button"
                            onClick={() => onChangeSpec({ ...spec, activeShotId: shot.id })}
                            className="inline-flex h-6 items-center rounded-[var(--r-sm)] border px-2 text-[11px] font-medium transition-colors"
                            style={{
                                borderColor: spec.activeShotId === shot.id ? "var(--director-accent)" : theme.node.stroke,
                                background: spec.activeShotId === shot.id ? "var(--director-accent)" : "transparent",
                                color: spec.activeShotId === shot.id ? "#ffffff" : theme.node.text,
                            }}
                        >
                            {shot.name || `镜 ${idx + 1}`} · {shot.durationSec}s
                        </button>
                    ))}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="opacity-65">多镜模版：</span>
                    {MULTI_CUT_PRESETS.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            title={preset.summary}
                            onClick={() => handleApplyPreset(preset.id)}
                            className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] border px-2 text-[11px] hover:border-[var(--director-accent)]"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <Layers className="size-3 text-[var(--director-accent)]" />
                            <span>{preset.label}</span>
                        </button>
                    ))}
                    <label className="ml-1 inline-flex cursor-pointer items-center gap-1 text-[11px]">
                        <input
                            type="checkbox"
                            checked={exportSequence}
                            onChange={(e) => onToggleExportSequence(e.target.checked)}
                            aria-label="导出连贯多镜头成片"
                            className="accent-[var(--director-accent)]"
                        />
                        <span>连贯多镜导出</span>
                    </label>
                </div>
            </div>

            {/* Row 2: Cloud WAND-Vega-Previs + Cloud Hy3D 3.6 Prop Generator */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2" style={{ borderColor: theme.node.stroke }}>
                <div className="flex flex-wrap items-center gap-1.5" data-testid="director-v2-previs-panel">
                    <span className="inline-flex items-center gap-1 font-medium opacity-70">
                        <Film className="size-3.5 text-[var(--director-accent)]" /> 云端一键预演：
                    </span>
                    <select
                        aria-label="WAND 预演模型"
                        value={previsModel}
                        onChange={(e) => setPrevisModel(e.target.value as CloudPrevisModelId)}
                        className="h-7 rounded border bg-transparent px-1.5 text-[11px]"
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
                            onClick={() => onCreateCloudPrevisDraft(previsModel)}
                            className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[11px] font-medium hover:border-[var(--director-accent)] disabled:opacity-40"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <Sparkles className="size-3 text-[var(--director-accent)]" />
                            <span>创建 WAND Previs 草稿</span>
                        </button>
                    ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-1.5" data-testid="director-v2-hy3d-panel">
                    <span className="inline-flex items-center gap-1 font-medium opacity-70">
                        <Box className="size-3.5 text-[var(--director-accent)]" /> 混元 3D 道具：
                    </span>
                    <select
                        aria-label="混元 3D 模型"
                        value={hy3dModel}
                        onChange={(e) => setHy3dModel(e.target.value as CloudHy3DModelId)}
                        className="h-7 rounded border bg-transparent px-1.5 text-[11px]"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        {CLOUD_HY3D_MODELS.map((m) => (
                            <option key={m.id} value={m.id}>
                                {m.label} · {m.priceHint}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        onClick={() => setPropInputMode(propInputMode === "prompt" ? "image" : "prompt")}
                        className="h-7 rounded border px-2 text-[11px]"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        {propInputMode === "prompt" ? "文字生成" : "参考图生成"}
                    </button>
                    {propInputMode === "prompt" ? (
                        <input
                            value={propPrompt}
                            onChange={(e) => setPropPrompt(e.target.value)}
                            placeholder="如：纽约黄色复古出租车"
                            aria-label="混元 3D 道具描述"
                            className="h-7 w-40 rounded border bg-transparent px-2 text-[11px] outline-none focus:border-[var(--director-accent)]"
                            style={{ borderColor: theme.node.stroke }}
                        />
                    ) : (
                        <select
                            aria-label="道具参考图片"
                            value={propImageNodeId}
                            onChange={(e) => setPropImageNodeId(e.target.value)}
                            className="h-7 max-w-[140px] rounded border bg-transparent px-1.5 text-[11px]"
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
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[11px]">
                        <input
                            type="checkbox"
                            checked={enablePbr}
                            onChange={(e) => setEnablePbr(e.target.checked)}
                            aria-label="开启 PBR 材质"
                            className="accent-[var(--director-accent)]"
                        />
                        <span>PBR</span>
                    </label>
                    <button
                        type="button"
                        disabled={readOnly || generatingProp}
                        onClick={() => void handleGenerateProp()}
                        className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2.5 text-[11px] font-medium text-white disabled:opacity-50"
                        style={{ background: confirmingProp ? "#d97706" : "var(--director-accent)" }}
                    >
                        {generatingProp ? <Loader2 className="size-3 animate-spin" /> : <Box className="size-3" />}
                        <span>
                            {generatingProp
                                ? "生成中…"
                                : confirmingProp
                                  ? `确认付费生成（${selectedHy3dMeta.priceHint}）`
                                  : "生成 3D 道具"}
                        </span>
                    </button>
                    {confirmingProp ? (
                        <button
                            type="button"
                            onClick={() => setConfirmingProp(false)}
                            className="h-7 rounded border px-2 text-[11px] opacity-75 hover:opacity-100"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            取消
                        </button>
                    ) : null}
                </div>
            </div>

            {propNotice ? <div className="text-[11px] text-emerald-500">{propNotice}</div> : null}
            {propError ? <div className="text-[11px] text-amber-500">{propError}</div> : null}
        </div>
    );
}
