import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ui/base/select";
import { Copy, Film, ImagePlus, Layers3, LoaderCircle, SlidersHorizontal } from "lucide-react";

import { useCanvasNodeActions } from "@/components/canvas/canvas-node-action-context";
import { Input } from "@/components/ui/base/input";
import { useCopyText } from "@/hooks/use-copy-text";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    buildReversePromptResultTitle,
    buildReverseTargetModelOptions,
    FACT_OUTPUT_MODE_OPTIONS,
    inferTargetDialectFamily,
    reverseTargetModelDisplayName,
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
    const {
        updateNode,
        spawnReversePromptCloneGroup,
        spawnReversePromptVideoNodes,
        spawnReversePromptAnchorNodes,
    } = useCanvasNodeActions();
    const copyText = useCopyText();
    const { message } = useFeedback();
    const [compiling, setCompiling] = useState(false);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [replacementDraft, setReplacementDraft] = useState(state?.replacementSubject || "");
    const [settingDraft, setSettingDraft] = useState(state?.replacementSetting || "");
    const seqRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        setReplacementDraft(state?.replacementSubject || "");
        setSettingDraft(state?.replacementSetting || "");
    }, [node.id, state?.replacementSubject, state?.replacementSetting]);

    useEffect(() => () => {
        abortRef.current?.abort();
    }, []);

    const targetOptions = useMemo(() => buildReverseTargetModelOptions(config), [config]);
    const targetSelectOptions = useMemo(() => {
        const mapped = targetOptions.map((item) => ({
            value: item.value,
            label: item.configured ? item.label : `${item.label.split("（")[0] || item.label}（未配置）`,
        }));
        const currentValue = state?.targetModel?.trim();
        if (currentValue && !mapped.some((item) => item.value === currentValue)) {
            mapped.unshift({
                value: currentValue,
                label: reverseTargetModelDisplayName(config, currentValue) || currentValue,
            });
        }
        return mapped;
    }, [config, state?.targetModel, targetOptions]);

    if (!state?.factIR) return null;

    const showTargetModel = state.outputMode === "video_prompt" || state.outputMode === "frame_and_video";
    const showToggles = state.outputMode !== "fact_json";
    const partCount = state.compiled?.partCount ?? state.compiled?.parts?.length ?? 1;
    const canSpawnGroup = !readOnly && showTargetModel && Boolean(spawnReversePromptCloneGroup || spawnReversePromptVideoNodes);
    const canSpawnVideo = !readOnly && showTargetModel && Boolean(spawnReversePromptVideoNodes);
    const hasAnchorFacts = (state.factIR.entities?.length ?? 0) > 0 || (state.factIR.locations?.length ?? 0) > 0;
    const canSpawnAnchors = !readOnly && Boolean(spawnReversePromptAnchorNodes);
    const dialectFamily = inferTargetDialectFamily(state.targetModel);
    const showReplacementInput =
        !readOnly &&
        showTargetModel &&
        (dialectFamily === "seedance-2.5" || dialectFamily === "happywan" || dialectFamily === "minimax-h3");
    const sourceTitle = node.title.split(" · ")[0] || "视频";

    const recompile = async (patch: Partial<CanvasVideoReversePromptState>): Promise<CanvasNodeData | null> => {
        if (readOnly || !updateNode) return null;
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
                replacementSetting: nextState.replacementSetting,
                signal: controller.signal,
            });
            if (controller.signal.aborted || seq !== seqRef.current) return null;
            const compiled = response.result;
            const nextTitle = buildReversePromptResultTitle(sourceTitle, compiled.outputMode, nextState.targetModel, config);
            const updatedNode: CanvasNodeData = {
                ...node,
                title: nextTitle,
                metadata: {
                    ...node.metadata,
                    content: compiled.text,
                    richText: undefined,
                    videoReversePrompt: {
                        ...nextState,
                        outputMode: compiled.outputMode,
                        targetFamily: compiled.targetFamily,
                        compiled,
                    },
                },
            };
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
            return updatedNode;
        } catch (error) {
            if (controller.signal.aborted || seq !== seqRef.current) return null;
            if (error instanceof DOMException && error.name === "AbortError") return null;
            message.error(`切换编译失败：${generationErrorMessage(error)}`);
            return null;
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

    const isDraftDirty = () => {
        const nextSubj = replacementDraft.trim() || undefined;
        const nextSetting = settingDraft.trim() || undefined;
        return (
            nextSubj !== (state.replacementSubject?.trim() || undefined) ||
            nextSetting !== (state.replacementSetting?.trim() || undefined)
        );
    };

    const applyReplacementDraft = () => {
        if (!isDraftDirty()) return;
        const nextSubj = replacementDraft.trim() || undefined;
        const nextSetting = settingDraft.trim() || undefined;
        void recompile({ replacementSubject: nextSubj, replacementSetting: nextSetting });
    };

    const handleSpawnPrimary = async () => {
        let targetNode = node;
        if (showReplacementInput && isDraftDirty()) {
            const nextSubj = replacementDraft.trim() || undefined;
            const nextSetting = settingDraft.trim() || undefined;
            const updated = await recompile({ replacementSubject: nextSubj, replacementSetting: nextSetting });
            if (!updated) return;
            targetNode = updated;
        }
        if (spawnReversePromptCloneGroup) {
            spawnReversePromptCloneGroup(targetNode);
            return;
        }
        spawnReversePromptVideoNodes?.(targetNode);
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
            onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
            }}
        >
            {/* Row 1: Calm primary actions */}
            <div className="flex flex-wrap items-center gap-1.5">
                {showTargetModel ? (
                    <Select
                        size="small"
                        aria-label="目标视频模型方言"
                        disabled={readOnly}
                        popupMatchSelectWidth={false}
                        className="min-w-[120px] max-w-[168px] flex-1"
                        value={state.targetModel}
                        onChange={(value) => void recompile({ targetModel: String(value) })}
                        options={targetSelectOptions}
                    />
                ) : (
                    <Select
                        size="small"
                        aria-label="反推输出形态"
                        disabled={readOnly}
                        popupMatchSelectWidth={false}
                        className="min-w-[116px] flex-1"
                        value={state.outputMode}
                        onChange={(value) => void recompile({ outputMode: value as FactOutputMode })}
                        options={FACT_OUTPUT_MODE_OPTIONS.map((item) => ({
                            value: item.value,
                            label: item.shortLabel,
                        }))}
                    />
                )}
                {compiling ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" style={{ color: theme.accent.primary }} aria-label="正在重新编译" /> : null}
                {canSpawnGroup ? (
                    <button
                        type="button"
                        disabled={compiling}
                        onClick={() => void handleSpawnPrimary()}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-sm)] px-2.5 py-1 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}
                        title="自动创建含锚点图与 480p 试样视频草稿的可折叠生成分组并连好线，不会立即扣费"
                    >
                        <Layers3 className="size-3" />
                        <span>一键搭好生成分组（¥0）</span>
                    </button>
                ) : null}
                <button
                    type="button"
                    aria-expanded={advancedOpen}
                    aria-pressed={advancedOpen}
                    onClick={() => setAdvancedOpen((prev) => !prev)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-sm)] border px-2 py-1 text-[11px] transition-colors"
                    style={{
                        background: advancedOpen ? theme.accent.primarySoft : "transparent",
                        borderColor: advancedOpen ? theme.accent.primary : theme.node.edge,
                        color: advancedOpen ? theme.accent.primary : theme.node.text,
                    }}
                    title="展开输出形态、负向/音效/角色锁开关及单独建草稿按钮"
                >
                    <SlidersHorizontal className="size-3" />
                    <span>高级</span>
                </button>
                <button
                    type="button"
                    aria-label="复制反推内容"
                    title="复制反推内容"
                    onClick={() => copyText(node.metadata?.content || "", "反推内容已复制")}
                    className="grid size-6 shrink-0 place-items-center rounded-[var(--r-sm)] border transition-opacity hover:opacity-85"
                    style={{ borderColor: theme.node.edge, color: theme.node.text }}
                >
                    <Copy className="size-3" />
                </button>
            </div>

            {/* Row 2: Paired hero/product & setting/style replacement */}
            {showReplacementInput ? (
                <div className="flex items-center gap-1.5">
                    <Input
                        size="sm"
                        aria-label="替换主角或商品"
                        value={replacementDraft}
                        onChange={(event) => setReplacementDraft(event.target.value)}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) applyReplacementDraft();
                        }}
                        placeholder="替换主角/商品"
                    />
                    <Input
                        size="sm"
                        aria-label="换新场景或画风"
                        value={settingDraft}
                        onChange={(event) => setSettingDraft(event.target.value)}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) applyReplacementDraft();
                        }}
                        placeholder="换新场景/画风（选填）"
                    />
                    <button
                        type="button"
                        disabled={compiling}
                        onClick={applyReplacementDraft}
                        className="shrink-0 rounded-[var(--r-sm)] border px-2 py-1 text-[11px] font-medium transition-opacity hover:opacity-85 disabled:opacity-50"
                        style={{ borderColor: theme.node.edge, color: theme.node.text }}
                        title="基于已缓存的视听事实 ¥0 重新编译提示词"
                    >
                        应用
                    </button>
                </div>
            ) : null}

            {/* Multi-part split warning stays visible */}
            {showTargetModel && partCount > 1 ? (
                <div className="text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                    提示：已按模型时长拆为 {partCount} 段草稿；不会自动切分原片，请先用「处理 → 视频裁剪 → 分段」切开后再手动连入对应片段。
                </div>
            ) : null}

            {/* Collapsible advanced controls */}
            {advancedOpen ? (
                <div
                    data-testid="canvas-reverse-prompt-advanced"
                    className="space-y-2 rounded-[var(--r-sm)] border px-2.5 py-2"
                    style={{ borderColor: theme.node.edge, background: theme.spatial.surface }}
                >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                        {showTargetModel ? (
                            <Select
                                size="small"
                                aria-label="高级：反推输出形态"
                                disabled={readOnly}
                                popupMatchSelectWidth={false}
                                className="min-w-[112px]"
                                value={state.outputMode}
                                onChange={(value) => void recompile({ outputMode: value as FactOutputMode })}
                                options={FACT_OUTPUT_MODE_OPTIONS.map((item) => ({
                                    value: item.value,
                                    label: item.shortLabel,
                                }))}
                            />
                        ) : <span />}
                        <span
                            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                            style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}
                            title="基于已提取的视听笔记重新编排，切换模型与修改替换目标不再重看视频、不产生费用"
                        >
                            <span>切换模型 · ¥0</span>
                        </span>
                    </div>

                    {showToggles ? (
                        <div className="flex flex-wrap items-center gap-1">
                            {toggleChip("负向", state.includeNegative, "自动补充无字幕、无水印等负向约束", () => void recompile({ includeNegative: !state.includeNegative }))}
                            {toggleChip("音效与配乐", state.includeAudio, "保留提取到的音效与配乐描述；关闭后仅输出纯画面提示词", () => void recompile({ includeAudio: !state.includeAudio }))}
                            {toggleChip("角色锁", state.separateLocks, "把角色、场景与风格拆成独立锁定块，便于核对", () => void recompile({ separateLocks: !state.separateLocks }))}
                            {showTargetModel ? toggleChip("同机位首帧", Boolean(state.preserveComposition), "切为图生重绘首帧模式，开启后不再自动连入原视频直连", () => void recompile({ preserveComposition: !state.preserveComposition })) : null}
                        </div>
                    ) : (
                        <div className="text-[11px]" style={{ color: theme.node.muted }}>
                            {(state.factIR.shots ?? []).length} 镜头 · {Math.round(state.factIR.mediaMeta.analyzedSec || state.factIR.mediaMeta.durationSec)}s 事实缓存
                        </div>
                    )}

                    {canSpawnAnchors || canSpawnVideo ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {canSpawnAnchors ? (
                                <button
                                    type="button"
                                    disabled={compiling || !hasAnchorFacts}
                                    onClick={() => spawnReversePromptAnchorNodes?.(node)}
                                    className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border px-2 py-0.5 text-[11px] transition-opacity hover:opacity-85 disabled:opacity-50"
                                    style={{ borderColor: theme.node.edge, color: theme.node.text }}
                                    title={hasAnchorFacts ? "仅创建角色与纯空景锚点图草稿（¥0）" : "未识别到可单独提取的角色或空景场景"}
                                >
                                    <ImagePlus className="size-3" />
                                    <span>仅建锚点图草稿（¥0）</span>
                                </button>
                            ) : null}
                            {canSpawnVideo ? (
                                <button
                                    type="button"
                                    disabled={compiling}
                                    onClick={() => spawnReversePromptVideoNodes?.(node)}
                                    className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border px-2 py-0.5 text-[11px] transition-opacity hover:opacity-85 disabled:opacity-50"
                                    style={{ borderColor: theme.node.edge, color: theme.node.text }}
                                    title="仅创建待生成视频草稿节点（¥0）"
                                >
                                    <Film className="size-3" />
                                    <span>{partCount > 1 ? `仅建 ${partCount} 个视频草稿（¥0）` : "仅建视频草稿（¥0）"}</span>
                                </button>
                            ) : null}
                        </div>
                    ) : null}

                    {showTargetModel && (dialectFamily === "seedance-2.5" || dialectFamily === "happywan") ? (
                        <div className="text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                            {dialectFamily === "seedance-2.5"
                                ? "提示：Seedance 2.5 / Flash 默认静音，要声请开「有声」；换语种或声线请先音视频分离。"
                                : "提示：HappyWan 45s 约 1–2 小时；换语种或声线请先音视频分离。"}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
