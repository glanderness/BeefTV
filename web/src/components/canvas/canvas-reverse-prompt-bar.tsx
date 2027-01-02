import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Copy, Film, LoaderCircle } from "lucide-react";

import { useCanvasNodeActions } from "@/components/canvas/canvas-node-action-context";
import { Dropdown, type MenuItemType } from "@/components/ui/base/dropdown";
import { useFeedback } from "@/components/ui/product/feedback";
import { useCopyText } from "@/hooks/use-copy-text";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    buildReverseCompileCacheKey,
    buildReverseDialectGroups,
    buildReversePromptResultTitle,
    inferTargetDialectFamily,
    isTemplateOnlyReverseCompile,
    mergeReverseCompileCache,
    resolveWorkspaceVideoModelForTarget,
    reverseTargetModelDisplayName,
    targetModelBarSummary,
} from "@/lib/canvas/video-reverse-prompt";
import { generationErrorMessage } from "@/lib/generation-error";
import { compileMediaFacts, type FactOutputMode } from "@/services/api/operations";
import { useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasNodeData, CanvasVideoReversePromptState } from "@/types/canvas";

type CanvasReversePromptBarProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    projectId?: string;
    readOnly?: boolean;
    children?: ReactNode;
};

export function CanvasReversePromptBar({ node, theme, projectId, readOnly = false, children }: CanvasReversePromptBarProps) {
    const state = node.metadata?.videoReversePrompt;
    const config = useEffectiveConfig();
    const { updateNode, spawnReversePromptVideoNodes } = useCanvasNodeActions();
    const copyText = useCopyText();
    const { message } = useFeedback();
    const [compiling, setCompiling] = useState(false);
    const seqRef = useRef(0);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => () => {
        abortRef.current?.abort();
    }, []);

    const dialectGroups = useMemo(
        () => buildReverseDialectGroups(config, state?.targetModel),
        [config, state?.targetModel],
    );

    if (!state?.factIR) return <>{children}</>;

    const showTargetModel = state.outputMode === "video_prompt" || state.outputMode === "frame_and_video";
    const partCount = state.compiled?.partCount ?? state.compiled?.parts?.length ?? 1;
    const canSpawnVideo = !readOnly && showTargetModel && Boolean(spawnReversePromptVideoNodes);
    const sourceTitle = node.title.split(" · ")[0] || "视频";
    const activeModelLabel = dialectGroups.activeDisplayName || "视频";

    const resolvedSpawnModel = resolveWorkspaceVideoModelForTarget(config, state.targetModel);
    const resolvedSpawnDisplayName = reverseTargetModelDisplayName(config, resolvedSpawnModel) || activeModelLabel;
    const activeDialectMatchesResolved =
        Boolean(resolvedSpawnModel) && inferTargetDialectFamily(resolvedSpawnModel) === dialectGroups.activeFamily;

    const recompile = async (patch: Partial<CanvasVideoReversePromptState>): Promise<CanvasNodeData | null> => {
        if (readOnly || !updateNode) return null;
        const nextState: CanvasVideoReversePromptState = { ...state, ...patch };
        const cacheKey = buildReverseCompileCacheKey(nextState);
        const cached = state.compiledCache?.[cacheKey];
        if (cached) {
            abortRef.current?.abort();
            seqRef.current += 1;
            setCompiling(false);
            const nextTitle = buildReversePromptResultTitle(sourceTitle, cached.outputMode, nextState.targetModel, config);
            const updatedNode: CanvasNodeData = {
                ...node,
                title: nextTitle,
                metadata: {
                    ...node.metadata,
                    content: cached.text,
                    richText: undefined,
                    videoReversePrompt: {
                        ...nextState,
                        outputMode: cached.outputMode,
                        targetFamily: cached.targetFamily,
                        compiled: cached,
                    },
                },
            };
            updateNode(node.id, (current) => ({
                ...current,
                title: nextTitle,
                metadata: {
                    ...current.metadata,
                    content: cached.text,
                    richText: undefined,
                    videoReversePrompt: {
                        ...nextState,
                        outputMode: cached.outputMode,
                        targetFamily: cached.targetFamily,
                        compiled: cached,
                    },
                },
            }));
            return updatedNode;
        }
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
                rewriteMode: nextState.rewriteMode,
                signal: controller.signal,
            });
            if (controller.signal.aborted || seq !== seqRef.current) return null;
            const compiled = response.result;
            const nextCache = mergeReverseCompileCache(state.compiledCache, cacheKey, compiled);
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
                        compiledCache: nextCache,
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
                        compiledCache: mergeReverseCompileCache(current.metadata?.videoReversePrompt?.compiledCache, cacheKey, compiled),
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

    const selectTargetModel = (nextModel: string) => {
        if (!nextModel || nextModel === state.targetModel) return;
        void recompile({ targetModel: nextModel });
    };

    const switchToVideoPrompt = (nextMode: FactOutputMode = "video_prompt") => {
        if (nextMode === state.outputMode) return;
        void recompile({ outputMode: nextMode, preserveComposition: false });
    };

    const moreMenuItems: MenuItemType[] = [];
    const overflowChildren: MenuItemType[] = dialectGroups.overflowGroups.map((group) => ({
        key: group.defaultValue,
        label: group.spec.shortName,
        extra: group.configured ? group.spec.compactTag : `${group.spec.compactTag} · 未配置`,
        onClick: () => selectTargetModel(group.defaultValue),
    }));
    for (const extraOpt of dialectGroups.extraConfiguredOptions) {
        overflowChildren.push({
            key: extraOpt.value,
            label: extraOpt.label,
            extra: "已启用",
            onClick: () => selectTargetModel(extraOpt.value),
        });
    }
    if (overflowChildren.length > 0) {
        moreMenuItems.push({
            type: "group",
            key: "group-more-dialects",
            label: "更多模型写法",
            children: overflowChildren,
        });
    }
    const multiVariantModels = dialectGroups.groups.flatMap((group) =>
        group.variants.length > 1 ? group.variants : [],
    );
    if (multiVariantModels.length > 0) {
        if (moreMenuItems.length > 0) {
            moreMenuItems.push({ type: "divider", key: "divider-variants" });
        }
        moreMenuItems.push({
            type: "group",
            key: "group-variants",
            label: "已配置子版本",
            children: multiVariantModels.map((variant) => ({
                key: variant.value,
                label: variant.label,
                onClick: () => selectTargetModel(variant.value),
            })),
        });
    }

    const moreTriggerLabel = !dialectGroups.activeInPrimaryTabs
        ? dialectGroups.activeDisplayName || "更多"
        : "更多";

    const stopCanvasBubble = {
        onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
        onMouseDown: (event: React.MouseEvent) => event.stopPropagation(),
        onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
        onWheel: (event: React.WheelEvent) => event.stopPropagation(),
        onKeyDown: (event: React.KeyboardEvent) => event.stopPropagation(),
    };

    const ctaTargetLabel = activeDialectMatchesResolved ? activeModelLabel : resolvedSpawnDisplayName;
    const primaryVideoCtaLabel = !resolvedSpawnModel
        ? "未配置视频模型"
        : activeDialectMatchesResolved
          ? partCount > 1
              ? `生成 ${partCount} 个 ${ctaTargetLabel} 视频节点`
              : `生成 ${ctaTargetLabel} 视频节点`
          : partCount > 1
            ? `用 ${ctaTargetLabel} 生成 ${partCount} 个视频节点`
            : `用 ${ctaTargetLabel} 生成视频节点`;
    const primaryVideoCtaTitle = !resolvedSpawnModel
        ? "请先在设置中启用至少一个视频模型，或直接复制上方提示词"
        : activeDialectMatchesResolved
          ? `按当前提示词与 ${activeModelLabel} 适配参数创建视频节点`
          : `当前未启用 ${activeModelLabel}，点击后将使用已启用的 ${resolvedSpawnDisplayName} 创建视频节点（也可直接复制上方提示词）`;

    return (
        <div className="flex h-full w-full flex-col overflow-hidden">
            {/* Top Bar: 1 clean row of target video model tabs */}
            <div
                data-canvas-no-zoom
                data-testid="canvas-reverse-prompt-bar"
                className="flex shrink-0 items-center justify-between gap-1.5 border-b px-3 py-2 text-xs"
                style={{ background: theme.node.panel, borderColor: theme.node.edge, color: theme.node.text }}
                {...stopCanvasBubble}
            >
                {showTargetModel ? (
                    <div
                        role="tablist"
                        aria-label="目标视频模型写法"
                        className="flex min-w-0 flex-wrap items-center gap-1"
                    >
                        {dialectGroups.primaryTabs.map((group) => {
                            const active = dialectGroups.activeFamily === group.spec.family;
                            const tabCached = Boolean(state.compiledCache?.[buildReverseCompileCacheKey({ ...state, targetModel: group.defaultValue })]);
                            const tabHint = tabCached
                                ? "已缓存 · ¥0 秒切"
                                : isTemplateOnlyReverseCompile({ ...state, targetModel: group.defaultValue })
                                  ? "规则模板 · ¥0"
                                  : "AI 改写适配，首次约 ¥0.006 并缓存";
                            return (
                                <button
                                    key={group.spec.family}
                                    type="button"
                                    role="tab"
                                    aria-selected={active}
                                    disabled={readOnly || compiling}
                                    onClick={() => selectTargetModel(group.defaultValue)}
                                    title={`${group.spec.shortName}（${tabHint}）· ${targetModelBarSummary(group.defaultValue)}${group.configured ? "" : "（当前未配置，可预览写法）"}`}
                                    className="inline-flex h-7 items-center rounded-[var(--r-sm)] border px-1.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50"
                                    style={{
                                        background: active ? theme.accent.primarySoft : "transparent",
                                        borderColor: active ? theme.accent.primary : theme.node.edge,
                                        color: active
                                            ? theme.accent.primary
                                            : group.configured
                                              ? theme.node.text
                                              : theme.node.muted,
                                    }}
                                >
                                    {group.spec.shortName}
                                </button>
                            );
                        })}
                        <Dropdown
                            trigger={["click"]}
                            placement="bottomRight"
                            disabled={readOnly || compiling}
                            menu={{
                                "aria-label": "更多视频模型写法",
                                items: moreMenuItems,
                                selectedKeys: [state.targetModel],
                            }}
                        >
                            <button
                                type="button"
                                data-testid="reverse-prompt-more-models"
                                disabled={readOnly || compiling}
                                aria-pressed={!dialectGroups.activeInPrimaryTabs}
                                title="切换更多模型写法或子版本"
                                className="inline-flex h-7 items-center gap-0.5 rounded-[var(--r-sm)] border px-1.5 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50"
                                style={{
                                    background: !dialectGroups.activeInPrimaryTabs ? theme.accent.primarySoft : "transparent",
                                    borderColor: !dialectGroups.activeInPrimaryTabs ? theme.accent.primary : theme.node.edge,
                                    color: !dialectGroups.activeInPrimaryTabs ? theme.accent.primary : theme.node.muted,
                                }}
                            >
                                <span>{moreTriggerLabel}</span>
                                <ChevronDown className="size-3 shrink-0" />
                            </button>
                        </Dropdown>
                    </div>
                ) : (
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-xs" style={{ color: theme.node.muted }}>
                            {(state.factIR.shots ?? []).length} 镜头反推结果
                        </span>
                        {!readOnly ? (
                            <button
                                type="button"
                                disabled={compiling}
                                onClick={() => switchToVideoPrompt("video_prompt")}
                                className="inline-flex h-7 items-center rounded-[var(--r-sm)] border px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50"
                                style={{ borderColor: theme.node.edge, color: theme.node.text }}
                            >
                                切回视频提示词
                            </button>
                        ) : null}
                    </div>
                )}

                {compiling ? (
                    <LoaderCircle
                        className="size-3.5 shrink-0 animate-spin"
                        style={{ color: theme.accent.primary }}
                        aria-label="正在重新编译"
                    />
                ) : null}
            </div>

            {/* Middle Body: Editable reverse-engineered prompt text */}
            <div data-canvas-wheel-scroll className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {children}
            </div>

            {/* Bottom Footer: Primary "Spawn Video Node" CTA + Copy */}
            <div
                data-canvas-no-zoom
                data-testid="canvas-reverse-prompt-footer"
                className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-xs"
                style={{ background: theme.node.panel, borderColor: theme.node.edge, color: theme.node.text }}
                {...stopCanvasBubble}
            >
                {canSpawnVideo ? (
                    <button
                        type="button"
                        data-testid="reverse-prompt-spawn-video"
                        disabled={compiling || !resolvedSpawnModel}
                        onClick={() => spawnReversePromptVideoNodes?.(node)}
                        className="inline-flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-sm)] px-2.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{ background: theme.accent.primary, color: theme.accent.onPrimary }}
                        title={primaryVideoCtaTitle}
                    >
                        <Film className="size-3.5 shrink-0" />
                        <span className="truncate">{primaryVideoCtaLabel}</span>
                    </button>
                ) : (
                    <span className="text-xs leading-[18px]" style={{ color: theme.node.muted }}>
                        {(state.factIR.shots ?? []).length} 镜头反推结果
                    </span>
                )}

                <button
                    type="button"
                    aria-label="复制反推内容"
                    title="复制反推内容"
                    onClick={() => copyText(node.metadata?.content || "", "反推内容已复制")}
                    className="grid size-7 shrink-0 place-items-center rounded-[var(--r-sm)] border transition-opacity hover:opacity-85"
                    style={{ borderColor: theme.node.edge, color: theme.node.text }}
                >
                    <Copy className="size-3.5" />
                </button>
            </div>
        </div>
    );
}
