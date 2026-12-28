import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ui/base/select";
import { Copy, Film, ImagePlus, LoaderCircle } from "lucide-react";

import { useCanvasNodeActions } from "@/components/canvas/canvas-node-action-context";
import { Input } from "@/components/ui/base/input";
import { useCopyText } from "@/hooks/use-copy-text";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    buildReversePromptResultTitle,
    buildReverseTargetModelOptions,
    FACT_OUTPUT_MODE_OPTIONS,
    inferTargetDialectFamily,
} from "@/lib/canvas/video-reverse-prompt";
import { generationErrorMessage } from "@/lib/generation-error";
import { compileMediaFacts, type FactOutputMode } from "@/services/api/operations";
import { useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasNodeData, CanvasVideoReversePromptState } from "@/types/canvas";
import { useFeedback } from "@/components/ui/product/feedback";

type CanvasReversePromptBarProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    projectId?: string;
    readOnly?: boolean;
};

export function CanvasReversePromptBar({ node, theme, projectId, readOnly = false }: CanvasReversePromptBarProps) {
    const state = node.metadata?.videoReversePrompt;
    const config = useEffectiveConfig();
    const { updateNode, spawnReversePromptVideoNodes, spawnReversePromptAnchorNodes } = useCanvasNodeActions();
    const copyText = useCopyText();
    const { message } = useFeedback();
    const [compiling, setCompiling] = useState(false);
    const [replacementDraft, setReplacementDraft] = useState(state?.replacementSubject || "");
    const seqRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        setReplacementDraft(state?.replacementSubject || "");
    }, [node.id, state?.replacementSubject]);

    useEffect(() => () => {
        abortRef.current?.abort();
    }, []);

    const targetOptions = useMemo(() => buildReverseTargetModelOptions(config), [config]);

    if (!state?.factIR) return null;

    const showTargetModel = state.outputMode === "video_prompt" || state.outputMode === "frame_and_video";
    const showToggles = state.outputMode !== "fact_json";
    const partCount = state.compiled?.partCount ?? state.compiled?.parts?.length ?? 1;
    const canSpawnVideo = !readOnly && showTargetModel && Boolean(spawnReversePromptVideoNodes);
    const hasAnchorFacts = (state.factIR.entities?.length ?? 0) > 0 || (state.factIR.locations?.length ?? 0) > 0;
    const canSpawnAnchors = !readOnly && Boolean(spawnReversePromptAnchorNodes);
    const dialectFamily = inferTargetDialectFamily(state.targetModel);
    const showReplacementInput =
        !readOnly &&
        showTargetModel &&
        (dialectFamily === "seedance-2.5" || dialectFamily === "happywan" || dialectFamily === "minimax-h3");
    const sourceTitle = node.title.split(" · ")[0] || "视频";

    const recompile = async (patch: Partial<CanvasVideoReversePromptState>) => {
        if (readOnly || !updateNode) return;
        const nextState: CanvasVideoReversePromptState = { ...state, ...patch };
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const seq = ++seqRef.current;
        setCompiling(true);
        try {
            const response = await compileMediaFacts({
                canvasId: projectId,
                factIR: nextState.factIR,
                outputMode: nextState.outputMode,
                targetModel: nextState.targetModel,
                includeNegative: nextState.includeNegative,
                includeAudio: nextState.includeAudio,
                separateLocks: nextState.separateLocks,
                preserveComposition: nextState.preserveComposition,
                replacementSubject: nextState.replacementSubject,
                signal: controller.signal,
            });
            if (controller.signal.aborted || seq !== seqRef.current) return;
            const compiled = response.result;
            const nextTitle = buildReversePromptResultTitle(sourceTitle, compiled.outputMode, nextState.targetModel);
            updateNode(node.id, (current) => ({
                ...current,
                title: nextTitle,
                metadata: {
                    ...current.metadata,
                    content: compiled.text,
                    richText: undefined,
                    videoReversePrompt: {
                        ...nextState,
                        outputMode: compiled.outputMode,
                        targetFamily: compiled.targetFamily,
                        compiled,
                    },
                },
            }));
        } catch (error) {
            if (controller.signal.aborted || seq !== seqRef.current) return;
            if (error instanceof DOMException && error.name === "AbortError") return;
            message.error(`切换编译失败：${generationErrorMessage(error)}`);
        } finally {
            if (seq === seqRef.current) setCompiling(false);
        }
    };

    const toggleChip = (label: string, active: boolean, title: string, onClick: () => void) => (
        <button
            type="button"
            disabled={readOnly || compiling}
            aria-pressed={active}
            title={title}
            onClick={onClick}
            className="rounded-[var(--r-sm)] border px-1.5 py-0.5 text-[11px] leading-tight transition-colors disabled:opacity-50"
            style={{
                background: active ? theme.accent.primarySoft : "transparent",
                borderColor: active ? theme.accent.primary : theme.node.edge,
                color: active ? theme.accent.primary : theme.node.muted,
            }}
        >
            {label}
        </button>
    );

    const applyReplacementDraft = () => {
        const nextVal = replacementDraft.trim() || undefined;
        if (nextVal === (state.replacementSubject?.trim() || undefined)) return;
        void recompile({ replacementSubject: nextVal });
    };

    return (
        <div
            data-canvas-no-zoom
            data-testid="canvas-reverse-prompt-bar"
            className="shrink-0 space-y-1.5 border-b px-3 py-2 text-xs"
            style={{ background: theme.node.panel, borderColor: theme.node.edge, color: theme.node.text }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
        >
            <div className="flex flex-wrap items-center gap-1.5">
                <Select
                    size="small"
                    aria-label="反推输出形态"
                    disabled={readOnly}
                    popupMatchSelectWidth={false}
                    className="min-w-[104px]"
                    value={state.outputMode}
                    onChange={(value) => void recompile({ outputMode: value as FactOutputMode })}
                    options={FACT_OUTPUT_MODE_OPTIONS.map((item) => ({
                        value: item.value,
                        label: item.shortLabel,
                    }))}
                />
                {showTargetModel ? (
                    <Select
                        size="small"
                        aria-label="目标视频模型方言"
                        disabled={readOnly}
                        popupMatchSelectWidth={false}
                        className="min-w-[126px] max-w-[180px]"
                        value={state.targetModel}
                        onChange={(value) => void recompile({ targetModel: String(value) })}
                        options={targetOptions.map((item) => ({
                            value: item.value,
                            label: item.configured ? item.label : `${item.label.split("（")[0] || item.label}（未配置）`,
                        }))}
                    />
                ) : null}
                <span
                    className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                    style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}
                    title="基于已提取的视听笔记重新编排，切换模型与修改替换目标不再重看视频、不产生费用"
                >
                    {compiling ? <LoaderCircle className="size-3 animate-spin" /> : null}
                    <span>切换模型 · ¥0</span>
                </span>
                {showTargetModel && partCount > 1 ? (
                    <span
                        className="rounded-[var(--r-sm)] border px-1.5 py-0.5 text-[11px] tabular-nums"
                        style={{ borderColor: theme.node.edge, color: theme.node.muted }}
                        title="不会物理切分原视频，请先在「视频处理 → 分段」切开后再手动连入对应片段"
                    >
                        拆 {partCount} 段草稿
                    </span>
                ) : null}
            </div>

            {showReplacementInput ? (
                <div className="flex items-center gap-1.5">
                    <Input
                        size="sm"
                        value={replacementDraft}
                        onChange={(event) => setReplacementDraft(event.target.value)}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter") applyReplacementDraft();
                        }}
                        placeholder={
                            dialectFamily === "happywan"
                                ? "替换目标（仅换人走元素替换，换场景/画风自动切全能参考）"
                                : "替换目标（如：穿玄铁甲的赛博猫武士与雨夜古巷）"
                        }
                    />
                    <button
                        type="button"
                        disabled={compiling}
                        onClick={applyReplacementDraft}
                        className="shrink-0 rounded-[var(--r-sm)] border px-2 py-1 text-[11px] transition-opacity hover:opacity-85 disabled:opacity-50"
                        style={{ borderColor: theme.node.edge, color: theme.node.text }}
                        title="¥0 重新编译提示词"
                    >
                        应用
                    </button>
                </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                    {showToggles ? (
                        <>
                            {toggleChip("负向", state.includeNegative, "自动补充无字幕、无水印等负向约束", () => void recompile({ includeNegative: !state.includeNegative }))}
                            {toggleChip("音效与配乐", state.includeAudio, "保留提取到的音效与配乐描述；关闭后仅输出纯画面提示词", () => void recompile({ includeAudio: !state.includeAudio }))}
                            {toggleChip("角色锁", state.separateLocks, "把角色、场景与风格拆成独立锁定块，便于核对", () => void recompile({ separateLocks: !state.separateLocks }))}
                            {showTargetModel ? toggleChip("同机位首帧", Boolean(state.preserveComposition), "切为图生重绘首帧模式，开启后不再自动连入原视频直连", () => void recompile({ preserveComposition: !state.preserveComposition })) : null}
                        </>
                    ) : (
                        <span className="text-[11px]" style={{ color: theme.node.muted }}>
                            {(state.factIR.shots ?? []).length} 镜头 · {Math.round(state.factIR.mediaMeta.analyzedSec || state.factIR.mediaMeta.durationSec)}s 事实缓存
                        </span>
                    )}
                </div>

                <div className="flex items-center gap-1.5">
                    {canSpawnAnchors ? (
                        <button
                            type="button"
                            disabled={compiling || !hasAnchorFacts}
                            onClick={() => spawnReversePromptAnchorNodes?.(node)}
                            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border px-2 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-85 disabled:opacity-50"
                            style={{ borderColor: theme.node.edge, color: theme.node.text }}
                            title={
                                hasAnchorFacts
                                    ? "按提取的角色与纯空景场景创建待生成图片草稿（¥0，出图后手动连入视频节点）"
                                    : "未识别到可单独提取的角色或空景场景"
                            }
                        >
                            <ImagePlus className="size-3" />
                            <span>创建锚点图草稿（¥0）</span>
                        </button>
                    ) : null}
                    {canSpawnVideo ? (
                        <button
                            type="button"
                            disabled={compiling}
                            onClick={() => spawnReversePromptVideoNodes?.(node)}
                            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-2 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                            style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}
                            title="仅创建待生成草稿节点，不会立即扣费；也不会物理切分原视频"
                        >
                            <Film className="size-3" />
                            <span>{partCount > 1 ? `创建 ${partCount} 个视频草稿` : "创建视频草稿节点"}</span>
                        </button>
                    ) : null}
                    <button
                        type="button"
                        onClick={() => copyText(node.metadata?.content || "", "反推内容已复制")}
                        className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border px-2 py-0.5 text-[11px] transition-opacity hover:opacity-85"
                        style={{ borderColor: theme.node.edge, color: theme.node.text }}
                    >
                        <Copy className="size-3" />
                        <span>复制</span>
                    </button>
                </div>
            </div>
            {showTargetModel && (dialectFamily === "seedance-2.5" || dialectFamily === "happywan" || partCount > 1) ? (
                <div className="text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                    {partCount > 1
                        ? "提示：不会自动切分原片，请先用「视频处理 → 分段」切开后再手动连入对应片段。"
                        : dialectFamily === "seedance-2.5"
                          ? "提示：Seedance 2.5 / Flash 默认静音，要声请开「有声」；换语种或声线请先音视频分离。"
                          : "提示：HappyWan 45s 约 1–2 小时；换语种或声线请先音视频分离。"}
                </div>
            ) : null}
        </div>
    );
}
