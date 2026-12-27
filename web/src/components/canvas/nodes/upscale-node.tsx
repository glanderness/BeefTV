import { useContext, useId, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui/base/select";
import { ArrowUp, LoaderCircle, WandSparkles } from "lucide-react";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { createDefaultUpscaleSettings, deriveUpscaleBatchState, upscaleParamsForNode, upscaleSourceKey } from "@/lib/canvas/canvas-upscale";
import { canRecoverUpscaleNode } from "@/lib/canvas/canvas-ai-upscale-task";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { channelHasGenerationCredential, isBuiltinBeefTVChannel, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import { listDeclaredMediaTools } from "@/lib/seed-audio-tools";
import { ApiError, getTransportFailureKind } from "@/services/api/request";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import {
    estimateUpscale,
    getUpscaleCapabilities,
    listUpscaleModelChoices,
    mergeUpscaleModelChoices,
    resolveMergedUpscaleModelChoice,
    supportsVideoUpscaleTargetShortEdge,
    upscaleChoiceKey,
    type UpscaleModelChoice,
} from "@/services/api/media-upscale";
import { useCanvasNodeActions } from "../canvas-node-action-context";
import { CanvasNodeGraphContext, useUpstreamNodes } from "../canvas-node-graph-context";
import { Button } from "@/components/ui/base/buttons";

const resolutions = [
    { label: "720P", value: 720 },
    { label: "1080P", value: 1080 },
    { label: "2K", value: 1440 },
    { label: "4K", value: 2160 },
];
const mayRetry = (failures: number, error: Error) =>
    failures < 1 && error instanceof ApiError && (error.retryable || Boolean(getTransportFailureKind(error)));

function toModelSelectOptions(choices: UpscaleModelChoice[]) {
    return choices.map(choice => ({
        value: upscaleChoiceKey(choice),
        label: choice.label,
        title: choice.billingSummary ? `${choice.label} · ${choice.billingSummary}` : choice.label,
        billingSummary: choice.billingSummary,
    }));
}

export function UpscaleNodePanel({ node, theme, readOnly = false, active = true }: {
    node: CanvasNodeData;
    theme: CanvasTheme;
    readOnly?: boolean;
    active?: boolean;
}) {
    const [hasFocus, setHasFocus] = useState(false);
    const actions = useCanvasNodeActions();
    const { getNode } = useContext(CanvasNodeGraphContext);
    const imageModelId = useId();
    const videoModelId = useId();
    const videoResolutionId = useId();
    const videoScaleId = useId();
    const imageSizeId = useId();
    const upstream = useUpstreamNodes(node.id);
    const inputs = [...new Map(upstream.filter(item =>
        (item.type === CanvasNodeType.Image || item.type === CanvasNodeType.Video) &&
        item.metadata?.status !== "loading" && Boolean(item.metadata?.storageKey || item.metadata?.content),
    ).map(item => [item.id, item])).values()];
    const images = inputs.filter(item => item.type === CanvasNodeType.Image);
    const videos = inputs.filter(item => item.type === CanvasNodeType.Video);
    const config = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    useRuntimeProtocolCatalogVersion();
    const connected = config.channels.some(channel => channel.enabled !== false && isBuiltinBeefTVChannel(channel) && channelHasGenerationCredential(channel));
    const capabilities = useQuery({
        queryKey: ["media-upscale", "capabilities"],
        queryFn: ({ signal }) => getUpscaleCapabilities(signal),
        enabled: connected && !readOnly,
        retry: mayRetry,
    });
    const customImageTools = listDeclaredMediaTools(config, "image", "upscale").filter(
        tool => !tool.isManagedBeefTV && isAiConfigReady({ ...config, model: tool.modelOption, imageModel: tool.modelOption }, tool.modelOption),
    );
    const customVideoTools = listDeclaredMediaTools(config, "video", "upscale").filter(
        tool => !tool.isManagedBeefTV && isAiConfigReady({ ...config, model: tool.modelOption, videoModel: tool.modelOption }, tool.modelOption),
    );
    const hasAnyChannel = connected || customImageTools.length > 0 || customVideoTools.length > 0;
    const saved = node.metadata?.upscale || createDefaultUpscaleSettings();
    const imageChoices = mergeUpscaleModelChoices(connected ? listUpscaleModelChoices(capabilities.data, "image") : [], customImageTools, "image");
    const videoChoices = mergeUpscaleModelChoices(connected ? listUpscaleModelChoices(capabilities.data, "video") : [], customVideoTools, "video");
    const maxConnectedVideoDurationMs = videos.reduce((maxMs, video) => Math.max(maxMs, video.metadata?.durationMs || 0), 0);
    const resolvedImageChoice = resolveMergedUpscaleModelChoice(imageChoices, "image", saved.image);
    const resolvedVideoChoice = resolveMergedUpscaleModelChoice(videoChoices, "video", saved.video, { maxVideoDurationMs: maxConnectedVideoDurationMs });
    const videoSupportsTargetShortEdge = resolvedVideoChoice?.isManagedBeefTV !== false && supportsVideoUpscaleTargetShortEdge(resolvedVideoChoice?.billingMode);
    const availableVideoResolutions = resolvedVideoChoice?.billingMode === "selfhosted_fixed_cny"
        ? resolutions.filter(item => item.value >= 1080)
        : resolutions;
    const videoResolutionOptions = availableVideoResolutions.map(resolution => {
        const fullIndex = resolutions.findIndex(item => item.value === resolution.value);
        const prevThreshold = resolutions[fullIndex - 1]?.value ?? 0;
        return {
            ...resolution,
            disabled: videos.some(video => {
                const short = Math.min(video.metadata?.naturalWidth || 0, video.metadata?.naturalHeight || 0);
                return short > 0 && (short > resolution.value || short * 4 <= prevThreshold);
            }),
        };
    });
    const defaultTarget = videos.length ? (() => {
        const minTarget = availableVideoResolutions[0]?.value ?? 720;
        const desired = Math.max(minTarget, ...videos.map(video => {
            const width = video.metadata?.naturalWidth || 0;
            const height = video.metadata?.naturalHeight || 0;
            if (!width || !height) return 1080;
            return Math.round(Math.min(width, height) * saved.scale);
        }));
        const enabled = videoResolutionOptions.filter(item => !item.disabled);
        return enabled.find(item => item.value >= desired)?.value
            ?? enabled.at(-1)?.value
            ?? availableVideoResolutions.find(item => item.value >= desired)?.value
            ?? 2160;
    })() : undefined;
    const savedTargetValid = saved.videoTargetShortEdge !== undefined
        && videoResolutionOptions.some(item => item.value === saved.videoTargetShortEdge && !item.disabled);
    const effectiveVideoTarget = videoSupportsTargetShortEdge
        ? (savedTargetValid ? saved.videoTargetShortEdge : defaultTarget)
        : undefined;
    const imageExplicitPreserved = Boolean(
        saved.image.explicit && resolvedImageChoice && (resolvedImageChoice.id === saved.image.model || resolvedImageChoice.label === saved.image.model)
        && (!saved.image.channelId || saved.image.channelId === (resolvedImageChoice.channelId || "beeftv")),
    );
    const videoExplicitPreserved = Boolean(
        saved.video.explicit && resolvedVideoChoice && (resolvedVideoChoice.id === saved.video.model || resolvedVideoChoice.label === saved.video.model)
        && (!saved.video.channelId || saved.video.channelId === (resolvedVideoChoice.channelId || "beeftv")),
    );
    const effectiveImageChannelId = resolvedImageChoice?.channelId || saved.image.channelId || "beeftv";
    const effectiveVideoChannelId = resolvedVideoChoice?.channelId || saved.video.channelId || "beeftv";
    const settings = {
        ...saved,
        channelId: videos.length && !images.length ? effectiveVideoChannelId : effectiveImageChannelId,
        videoTargetShortEdge: effectiveVideoTarget,
        video: {
            mode: resolvedVideoChoice?.mode ?? saved.video.mode,
            model: resolvedVideoChoice?.id ?? saved.video.model,
            channelId: effectiveVideoChannelId,
            ...(videoExplicitPreserved ? { explicit: true } : {}),
        },
        image: {
            mode: resolvedImageChoice?.mode ?? saved.image.mode,
            model: resolvedImageChoice?.id ?? saved.image.model,
            channelId: effectiveImageChannelId,
            outputFormat: resolvedImageChoice?.outputFormats.includes("png") ? "png" : (resolvedImageChoice?.outputFormats[0] || saved.image.outputFormat || "png"),
            ...(imageExplicitPreserved ? { explicit: true } : {}),
        },
    };
    const patch = (change: Partial<typeof settings>) => actions.updateMetadata?.(node.id, { upscale: { ...settings, ...change } });
    const handleSelectImageModel = (choiceValue: string) => {
        const choice = imageChoices.find(item => upscaleChoiceKey(item) === choiceValue);
        if (!choice) return;
        const nextScale = choice.scales.includes(settings.scale) ? settings.scale : (choice.scales[0] ?? 2);
        patch({
            scale: nextScale,
            image: {
                mode: choice.mode,
                model: choice.id,
                channelId: choice.channelId || "beeftv",
                outputFormat: choice.outputFormats.includes("png") ? "png" : (choice.outputFormats[0] || "png"),
                explicit: true,
            },
        });
    };
    const handleSelectVideoModel = (choiceValue: string) => {
        const choice = videoChoices.find(item => upscaleChoiceKey(item) === choiceValue);
        if (!choice) return;
        const nextSupportsTarget = choice.isManagedBeefTV !== false && supportsVideoUpscaleTargetShortEdge(choice.billingMode);
        const nextScale = choice.scales.includes(settings.scale) ? settings.scale : (choice.scales[0] ?? 2);
        const nextMin = choice.billingMode === "selfhosted_fixed_cny" ? 1080 : 720;
        const nextTarget = nextSupportsTarget
            ? (settings.videoTargetShortEdge && settings.videoTargetShortEdge >= nextMin ? settings.videoTargetShortEdge : Math.max(nextMin, defaultTarget ?? nextMin))
            : undefined;
        patch({
            scale: nextScale,
            videoTargetShortEdge: nextTarget,
            video: { mode: choice.mode, model: choice.id, channelId: choice.channelId || "beeftv", explicit: true },
        });
    };
    const modelAvailable = (!videos.length || Boolean(resolvedVideoChoice)) && (!images.length || Boolean(resolvedImageChoice));
    const batch = node.metadata?.upscaleBatch;
    const outputs = (batch?.items || []).flatMap(item => {
        const output = getNode?.(item.outputNodeId);
        return output ? [output] : [];
    });
    const batchState = deriveUpscaleBatchState(batch, outputs);
    const resuming = !batchState.canStartNewBatch;
    const rejected = batch?.items.filter(item => item.status === "rejected" && !item.taskId && !item.detachedResult) ?? [];
    const canRetryBatch = !batchState.running && rejected.length > 0;
    const quoteInputs = canRetryBatch
        ? rejected.map(item => ({ source: getNode?.(item.sourceNodeId), savedParams: item.params }))
        : inputs.map(source => ({ source, savedParams: undefined }));
    const prepareResource = actions.prepareUpscaleResource;
    const quote = useQuery({
        queryKey: ["media-upscale", "quote", settings, quoteInputs.map(({ source, savedParams }) => [source && upscaleSourceKey(source), savedParams])],
        queryFn: async ({ signal }) => Promise.all(quoteInputs.map(async ({ source, savedParams }) => {
            if (!source) throw new Error("找不到原素材，无法估价");
            if (!prepareResource) throw new Error("暂时无法准备超分素材");
            const params = savedParams ?? upscaleParamsForNode(settings, source, await prepareResource(source));
            signal.throwIfAborted();
            if (params.channelId !== "beeftv") {
                return { sourceId: source.id, sourceKey: upscaleSourceKey(source), params, reservation: 0, customChannel: true };
            }
            const estimate = await estimateUpscale(params, signal);
            return { sourceId: source.id, sourceKey: upscaleSourceKey(source), params, reservation: estimate.reservation };
        })),
        enabled: !readOnly && (active || hasFocus) && hasAnyChannel && Boolean(prepareResource) && quoteInputs.length > 0
            && (canRetryBatch || (!resuming && Boolean(modelAvailable))),
        retry: false,
        staleTime: 30_000,
    });
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const recoverable = outputs.filter(canRecoverUpscaleNode);
    const run = async (recover = false) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setNotice("");
        try {
            if (recover) {
                for (const output of recoverable) await actions.recoverUpscaleResult?.(output);
            } else {
                if (!resuming) patch({});
                await actions.startUpscaleBatch?.({ ...node, metadata: { ...node.metadata, upscale: settings } }, quote.data);
            }
        } catch (cause) {
            setNotice(cause instanceof Error ? cause.message : "处理失败，请查看原任务状态");
            if (!resuming || canRetryBatch) void quote.refetch();
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };
    const imageSize = images.length === 1 ? images[0].metadata : undefined;
    const imageScales = (resolvedImageChoice?.scales || [1, 2, 3, 4]).map(value => {
        if (!imageSize?.naturalWidth || !imageSize.naturalHeight) {
            return { value, label: ["原始尺寸", "高清", "超清", "最大尺寸"][value - 1] };
        }
        const width = imageSize.naturalWidth * value;
        const height = imageSize.naturalHeight * value;
        const longEdge = Math.max(width, height);
        return {
            value,
            label: longEdge < 1024 ? `${longEdge} px` : `${Number((longEdge / 1024).toFixed(2))}K`,
            title: `${width} × ${height}`,
        };
    });
    const videoScales = (resolvedVideoChoice?.scales || [1, 2, 3, 4]).map(value => ({ value, label: `${value}x` }));
    const actionLabel = !resuming ? (batchState.total ? "开始新批次" : "开始批量超分")
        : batchState.running ? "继续 / 查询批次" : canRetryBatch ? "重试未提交项" : "查询原批次";
    const webMode = isWebWorkspaceMode();
    const officialQuotes = quote.data?.filter(item => !item.customChannel) ?? [];
    const customQuotes = quote.data?.filter(item => item.customChannel) ?? [];
    const reservation = officialQuotes.length > 0 ? officialQuotes.reduce((sum, item) => sum + item.reservation, 0) : undefined;
    const modelError = (connected && capabilities.isError && !modelAvailable) || Boolean(hasAnyChannel && !capabilities.isFetching && !modelAvailable && inputs.length > 0);
    const quoteSummary = reservation !== undefined
        ? (customQuotes.length > 0 ? `官方项预计先扣 ¥${reservation.toFixed(2)} · 自定义项由服务商结算` : `预计先扣 ¥${reservation.toFixed(2)}`)
        : customQuotes.length > 0
          ? "自定义渠道 · 费用由服务商结算"
          : "提交前准备素材与费用";
    const status = (!hasAnyChannel && !readOnly ? (webMode ? "当前暂无可用的官方超分服务，请稍后再试" : "请连接官方算力或配置支持超分的自定义渠道") : "")
        || (!inputs.length ? "从左侧连接图片或视频" : "")
        || (resuming && !canRetryBatch ? `已完成 ${batchState.succeeded}/${batchState.total}${batchState.failed ? ` · ${batchState.failed} 项失败` : ""}` : "")
        || (modelError ? "暂时无法加载超分模型" : "")
        || (connected && capabilities.isFetching && !modelAvailable ? "正在加载超分模型…" : "")
        || (quote.isFetching ? (officialQuotes.length > 0 || (connected && !customImageTools.length && !customVideoTools.length) ? "正在估价…" : "正在准备超分素材…") : "")
        || (quote.error?.message ?? "")
        || quoteSummary;
    const submitDisabled = busy || !actions.startUpscaleBatch
        || ((!resuming || canRetryBatch) && (!hasAnyChannel || !quote.data?.length || quote.isFetching || quote.isError))
        || (!resuming && (!inputs.length || !modelAvailable));
    const showImage = images.length > 0;
    const showVideo = videos.length > 0;
    const mixedMedia = showImage && showVideo;
    const statusIsError = notice || quote.isError || modelError;
    const renderModelOption = (option: { label?: unknown; data?: { billingSummary?: string } }) => (
        <div className="flex flex-col py-0.5 leading-tight">
            <span className="truncate font-medium">{String(option.label ?? "")}</span>
            {option.data?.billingSummary ? (
                <span className="truncate text-xs opacity-65">{option.data.billingSummary}</span>
            ) : null}
        </div>
    );
    const isCompact = node.width < 480 || node.height < 164;
    const selectSize = isCompact ? "small" : "middle";
    const useTwoPairs = mixedMedia && node.width >= 540 && !isCompact;
    return (
        <section aria-label="画质提升参数"
            className={`canvas-node-composer canvas-node-composer--libtv canvas-node-composer-type flex size-full min-h-0 min-w-0 flex-col ${isCompact ? "gap-1.5 p-2.5 text-xs" : "gap-3 p-3.5 text-sm"}`}
            style={{ background: theme.node.panel, color: theme.node.text,
                "--canvas-composer-surface": theme.node.panel, "--canvas-composer-control-surface": theme.toolbar.itemHover } as CSSProperties}
            onFocusCapture={() => setHasFocus(true)}
            onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false); }}
            onMouseDown={(event) => {
                if ((event.target as Element).closest("button, input, [data-slot='select'], [data-slot='select-dropdown']")) event.stopPropagation();
            }}
        >
            <div
                data-canvas-wheel-scroll
                className={`thin-scrollbar grid min-h-0 flex-1 content-start items-center overflow-auto ${
                    useTwoPairs
                        ? "grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-3 gap-y-2.5"
                        : `grid-cols-[auto_minmax(0,1fr)] ${isCompact ? "gap-x-2.5 gap-y-1.5" : "gap-x-3 gap-y-2.5"}`
                }`}
            >
                {!showImage && !showVideo ? <>
                    <span className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>模型</span>
                    <div className={`flex min-w-0 items-center gap-1.5 rounded-md font-medium ${isCompact ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-sm"}`} style={{ background: theme.toolbar.itemHover }}>
                        <WandSparkles aria-hidden className="size-3.5 shrink-0" />
                        <span className="truncate">{webMode ? "AI 超分" : connected ? "官方 / 自定义超分" : customImageTools.length || customVideoTools.length ? "自定义渠道超分" : "AI 超分"}</span>
                    </div>
                </> : null}
                {showImage ? <>
                    <label htmlFor={imageModelId} className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>{mixedMedia ? "图片模型" : "模型"}</label>
                    <Select
                        id={imageModelId}
                        aria-label="图片超分模型"
                        size={selectSize}
                        className="w-full min-w-0"
                        popupMatchSelectWidth={false}
                        disabled={readOnly || busy || resuming || !imageChoices.length}
                        placeholder="正在加载模型…"
                        options={toModelSelectOptions(imageChoices)}
                        optionRender={renderModelOption}
                        value={resolvedImageChoice ? upscaleChoiceKey(resolvedImageChoice) : undefined}
                        onChange={handleSelectImageModel}
                    />
                </> : null}
                {showVideo ? <>
                    <label htmlFor={videoModelId} className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>{mixedMedia ? "视频模型" : "模型"}</label>
                    <Select
                        id={videoModelId}
                        aria-label="视频超分模型"
                        size={selectSize}
                        className="w-full min-w-0"
                        popupMatchSelectWidth={false}
                        disabled={readOnly || busy || resuming || !videoChoices.length}
                        placeholder="正在加载模型…"
                        options={toModelSelectOptions(videoChoices)}
                        optionRender={renderModelOption}
                        value={resolvedVideoChoice ? upscaleChoiceKey(resolvedVideoChoice) : undefined}
                        onChange={handleSelectVideoModel}
                    />
                </> : null}
                {showVideo && videoSupportsTargetShortEdge ? <>
                    <label htmlFor={videoResolutionId} className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>分辨率</label>
                    <Select
                        id={videoResolutionId}
                        aria-label="输出清晰度"
                        size={selectSize}
                        className="w-full min-w-0"
                        disabled={readOnly || busy || resuming}
                        options={videoResolutionOptions}
                        value={settings.videoTargetShortEdge}
                        onChange={videoTargetShortEdge => patch({ videoTargetShortEdge })}
                    />
                </> : null}
                {showVideo && !videoSupportsTargetShortEdge && !showImage ? <>
                    <label htmlFor={videoScaleId} className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>视频倍率</label>
                    <Select
                        id={videoScaleId}
                        aria-label="视频放大倍率"
                        size={selectSize}
                        className="w-full min-w-0"
                        disabled={readOnly || busy || resuming}
                        options={videoScales}
                        value={settings.scale}
                        onChange={scale => patch({ scale })}
                    />
                </> : null}
                {showImage ? <>
                    <label htmlFor={imageSizeId} className="shrink-0 whitespace-nowrap" style={{ color: theme.node.muted }}>{showVideo && !videoSupportsTargetShortEdge ? "输出尺寸/倍率" : "图片尺寸"}</label>
                    <Select id={imageSizeId} aria-label="图片输出尺寸" size={selectSize} className="w-full min-w-0" value={settings.scale}
                        options={imageScales} disabled={readOnly || busy || resuming} onChange={scale => patch({ scale })} />
                </> : null}
            </div>
            <footer className={`mt-auto flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 ${isCompact ? "pt-0.5 text-xs" : "border-t pt-2.5 text-xs"}`} style={isCompact ? undefined : { borderColor: theme.node.stroke }}>
                <span role={statusIsError ? "alert" : "status"} className="min-w-0 flex-1 break-words tabular-nums" style={{ color: theme.node.muted }}>{notice ? `${notice} · ${status}` : status}</span>
                {!readOnly && modelError && connected ? <Button size="sm" onClick={() => void capabilities.refetch()}>重试加载模型</Button> : null}
                {!readOnly && quote.isError ? <Button size="sm" onClick={() => void quote.refetch()}>重新估价</Button> : null}
                {!readOnly && recoverable.length ? <Button size="sm" disabled={busy} onClick={() => void run(true)}>取回结果</Button> : null}
                {!readOnly ? <Button variant="text" className="canvas-node-composer-submit canvas-node-composer-submit-canvas"
                    aria-label={actionLabel} title={actionLabel} disabled={submitDisabled} aria-busy={busy || undefined}
                    style={{ "--canvas-composer-submit-action": submitDisabled ? theme.toolbar.itemHover : theme.node.activeStroke,
                        "--canvas-composer-submit-action-fg": submitDisabled ? theme.node.faint : theme.canvas.background } as CSSProperties}
                    onClick={() => void run()}>
                    <span className="canvas-node-composer-submit-action" aria-hidden>
                        {busy ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" /> : <ArrowUp className="size-3.5" strokeWidth={2.4} />}
                    </span>
                </Button> : null}
            </footer>
        </section>
    );
}
