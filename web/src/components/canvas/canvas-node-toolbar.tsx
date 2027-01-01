import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { Camera, ChevronDown, ChevronRight, Clapperboard, Images, Maximize2, Scissors, Settings2, SlidersHorizontal, Sparkles, UserRound, WandSparkles } from "lucide-react";

import { useGenerationCostEstimateState } from "@/components/generation/generation-cost-badge";
import { l, useI18n } from "@/i18n";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import { canvasThemes } from "@/lib/canvas-theme";
import { draftToFinalCostTarget, formatInlineCostEstimate } from "@/lib/generation-cost-estimate";
import { resolveNodeToolbarPlacement, resolveToolbarTools, type NodeToolbarGroup, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import { subscribeCanvasGraphicsViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import { computeNodeToolbarPosition } from "@/lib/canvas/canvas-viewport";
import { canQuickReferenceCanvasMediaNode } from "@/lib/canvas/canvas-node-semantics";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";
import { useCopyText } from "@/hooks/use-copy-text";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasWorkspaceMode, type ViewportTransform } from "@/types/canvas";
import { buildImageToolbarTools } from "./canvas-image-toolbar-tools";
import { buildNodeAgentToolbarTools, foldCreatorToolbarTools } from "./canvas-node-agent-actions";
import { canConvertCanvasVideoDraft } from "@/lib/canvas/canvas-video-draft";
import { groupToolbarToolsBySection, resolveMediaNodeSettingsTools, resolveVideoToolbarSections, type ToolbarTool } from "./canvas-video-toolbar-tools";
import { CanvasGridSplitPicker } from "./canvas-grid-split-picker";
import { Tooltip } from "@/components/ui/base/tooltip";
import { useFeedback } from "@/components/ui/product/feedback";

type CanvasNodeToolbarProps = {
    node: CanvasNodeData | null;
    viewport: ViewportTransform;
    containerRef: RefObject<HTMLDivElement | null>;
    onKeep: (nodeId: string) => void;
    onLeave: () => void;
    onInfo: (node: CanvasNodeData) => void;
    onEditText: (node: CanvasNodeData) => void;
    onDecreaseFont: (node: CanvasNodeData) => void;
    onIncreaseFont: (node: CanvasNodeData) => void;
    onToggleDialog: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onColorGrade?: (node: CanvasNodeData) => void;
    onGenerateImage: (node: CanvasNodeData) => void;
    onUpload: (node: CanvasNodeData) => void;
    onDownload: (node: CanvasNodeData) => void;
    onSaveAsset: (node: CanvasNodeData) => void;
    onSaveAsCharacter?: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onEmotion: (node: CanvasNodeData) => void;
    onPortraitTexture: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void;
    onMatting?: (node: CanvasNodeData) => void;
    onLayerSplit?: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onDraftToFinal?: (node: CanvasNodeData) => void;
    onVideoEditOperation?: (node: CanvasNodeData, operation: "extend" | "inpaint" | "replace_element" | "style_transfer") => void;
    onVideoRetake?: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onLighting: (node: CanvasNodeData) => void;
    onDirectorStage?: (node: CanvasNodeData) => void;
    onPanorama: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onExtractVideoFrames: (node: CanvasNodeData, preset?: "current" | "first" | "last") => void;
    onExtractAudioFromVideo: (node: CanvasNodeData) => void;
    onSplitVideoShots?: (node: CanvasNodeData) => void;
    onTrimVideoSegments: (node: CanvasNodeData) => void;
    onDepthCapture: (node: CanvasNodeData) => void;
    onSubtitleErase: (node: CanvasNodeData, eraseType?: "subtitle" | "watermark" | "privacy") => void;
    onStemSeparation?: (node: CanvasNodeData) => void;
    onVideoDubbing?: (node: CanvasNodeData) => void;
    onVideoTranslation?: (node: CanvasNodeData) => void;
    onSubtitles: (node: CanvasNodeData) => void;
    onTimeline: (node: CanvasNodeData) => void;
    extractingVideoFrames: boolean;
    extractingAudio: boolean;
    splittingVideoShots?: boolean;
    trimmingVideo: boolean;
    onReversePrompt: (node: CanvasNodeData) => void;
    onRetry: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onToggleLocked: (node: CanvasNodeData) => void;
    onDelete: (node: CanvasNodeData) => void;
    onAskAssistant?: (node: CanvasNodeData, prompt?: string, options?: { autoSend?: boolean }) => void;
    onOpenGroupTemplates?: () => void;
    onQuickReference?: (node: CanvasNodeData) => void;
    workspaceMode?: CanvasWorkspaceMode;
};

export function CanvasNodeToolbar({
    node,
    viewport,
    containerRef,
    onKeep,
    onLeave,
    onInfo,
    onEditText,
    onDecreaseFont,
    onIncreaseFont,
    onToggleDialog,
    onAnnotate,
    onColorGrade,
    onGenerateImage,
    onUpload,
    onDownload,
    onSaveAsset,
    onSaveAsCharacter,
    onMaskEdit,
    onEmotion,
    onPortraitTexture,
    onCrop,
    onSplit,
    onMatting,
    onLayerSplit,
    onUpscale,
    onSuperResolve,
    onDraftToFinal,
    onVideoEditOperation,
    onVideoRetake,
    onAngle,
    onLighting,
    onDirectorStage,
    onPanorama,
    onViewImage,
    onExtractVideoFrames,
    onExtractAudioFromVideo,
    onSplitVideoShots,
    onTrimVideoSegments,
    onDepthCapture,
    onSubtitleErase,
    onStemSeparation,
    onVideoDubbing,
    onVideoTranslation,
    onSubtitles,
    onTimeline,
    extractingVideoFrames,
    extractingAudio,
    splittingVideoShots = false,
    trimmingVideo,
    onReversePrompt,
    onRetry,
    onToggleFreeResize,
    onToggleLocked,
    onDelete,
    onAskAssistant,
    onOpenGroupTemplates,
    onQuickReference,
    workspaceMode = "professional",
}: CanvasNodeToolbarProps) {
    usePluginSlot("canvas.toolbar.nodeHover");
    const { locale } = useI18n();
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [containerWidth, setContainerWidth] = useState(1000);
    const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const { message } = useFeedback();
    const copyText = useCopyText();
    const themeName = useActiveTheme();
    const theme = canvasThemes[themeName];
    const simpleMode = workspaceMode === "simple";

    useEffect(() => {
        setOpenMenuId(null);
    }, [node?.id]);

    const liveViewportRef = useRef<ViewportTransform>(viewport);
    const scheduleToolbarUpdateRef = useRef<(() => void) | null>(null);

    useLayoutEffect(() => {
        liveViewportRef.current = viewport;
        scheduleToolbarUpdateRef.current?.();
    }, [viewport.x, viewport.y, viewport.k]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!node || !container) {
            scheduleToolbarUpdateRef.current = null;
            setAnchor(null);
            return;
        }
        const element = container.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`);
        if (!element) {
            scheduleToolbarUpdateRef.current = null;
            setAnchor(null);
            return;
        }
        let disposed = false;
        let queued = false;
        let containerRect = container.getBoundingClientRect();
        let toolbarWidth = toolbarRef.current?.offsetWidth || 0;
        let toolbarHeight = toolbarRef.current?.offsetHeight || 40;
        let cachedOccluders: Array<{ left: number; right: number; top: number; bottom: number }> = [];
        const editorRoot = container.closest<HTMLElement>("[data-canvas-editor]") ?? container.parentElement ?? document.body;
        const mainShell = container.closest<HTMLElement>("#canvas-main") ?? editorRoot.parentElement;
        const getCurrentOccluderEls = () => [
            ...Array.from(editorRoot.querySelectorAll<HTMLElement>("[data-canvas-node-panel]")),
            ...Array.from((mainShell ?? document).querySelectorAll<HTMLElement>(".canvas-assistant-sidebar")),
        ];
        const measureOccluders = () => {
            cachedOccluders = getCurrentOccluderEls()
                .map((panel) => {
                    const panelRect = panel.getBoundingClientRect();
                    return {
                        left: panelRect.left - containerRect.left,
                        right: panelRect.right - containerRect.left,
                        top: panelRect.top - containerRect.top,
                        bottom: panelRect.bottom - containerRect.top,
                    };
                })
                .filter((rect) => rect.right > rect.left && rect.bottom > rect.top);
        };
        const measureTopSafe = () => {
            const topbar = editorRoot.querySelector<HTMLElement>(".canvas-topbar");
            if (!topbar) return 8;
            const rect = topbar.getBoundingClientRect();
            if (rect.height <= 0) return 8;
            const bottom = rect.bottom - containerRect.top;
            return bottom > 0 ? Math.max(8, bottom + 6) : 8;
        };
        const update = () => {
            containerRect = container.getBoundingClientRect();
            measureOccluders();
            const topSafe = measureTopSafe();
            const { left, top } = computeNodeToolbarPosition({
                node,
                viewport: liveViewportRef.current,
                containerWidth: containerRect.width,
                containerHeight: containerRect.height,
                toolbarWidth,
                toolbarHeight,
                topSafe,
                occluders: cachedOccluders,
            });
            if (toolbarRef.current) {
                toolbarRef.current.style.transform = `translate3d(${left}px, ${top}px, 0)`;
                return;
            }
            setAnchor((current) => (current?.left === left && current.top === top ? current : { left, top }));
        };
        const scheduleUpdate = () => {
            if (queued || disposed) return;
            queued = true;
            queueMicrotask(() => {
                queued = false;
                if (!disposed) update();
            });
        };
        scheduleToolbarUpdateRef.current = scheduleUpdate;
        const measure = () => {
            containerRect = container.getBoundingClientRect();
            toolbarWidth = toolbarRef.current?.offsetWidth || 0;
            toolbarHeight = toolbarRef.current?.offsetHeight || 40;
            setContainerWidth(containerRect.width);
            scheduleUpdate();
        };
        measure();
        const resizeObserver = new ResizeObserver(measure);
        resizeObserver.observe(container);
        if (toolbarRef.current) resizeObserver.observe(toolbarRef.current);
        const observedOccluders = new Set<HTMLElement>();
        const handleOccluderSettled = () => scheduleUpdate();
        const syncOccluderObservers = () => {
            const current = new Set(getCurrentOccluderEls());
            for (const el of observedOccluders) {
                if (!current.has(el)) {
                    resizeObserver.unobserve(el);
                    el.removeEventListener("animationend", handleOccluderSettled);
                    el.removeEventListener("transitionend", handleOccluderSettled);
                    observedOccluders.delete(el);
                }
            }
            for (const el of current) {
                if (!observedOccluders.has(el)) {
                    observedOccluders.add(el);
                    resizeObserver.observe(el);
                    el.addEventListener("animationend", handleOccluderSettled);
                    el.addEventListener("transitionend", handleOccluderSettled);
                }
            }
        };
        syncOccluderObservers();
        const mutationObserver = new MutationObserver(() => {
            syncOccluderObservers();
            scheduleUpdate();
        });
        mutationObserver.observe(editorRoot, { childList: true, subtree: false });
        if (mainShell && mainShell !== editorRoot) {
            mutationObserver.observe(mainShell, { childList: true, subtree: false });
        }
        const unsubscribeViewport = subscribeCanvasGraphicsViewportPreview(container, (next) => {
            liveViewportRef.current = next;
            scheduleUpdate();
        });
        window.addEventListener("resize", measure);
        return () => {
            disposed = true;
            scheduleToolbarUpdateRef.current = null;
            mutationObserver.disconnect();
            for (const el of observedOccluders) {
                el.removeEventListener("animationend", handleOccluderSettled);
                el.removeEventListener("transitionend", handleOccluderSettled);
            }
            observedOccluders.clear();
            resizeObserver.disconnect();
            unsubscribeViewport();
            window.removeEventListener("resize", measure);
        };
    }, [anchor === null, containerRef, node]);

    const draftToFinalTarget = useMemo(
        () => (node && anchor && onDraftToFinal && !node.metadata?.directorSceneId ? draftToFinalCostTarget(node) : null),
        [anchor, node, onDraftToFinal],
    );
    const { estimate: draftToFinalEstimate } = useGenerationCostEstimateState(draftToFinalTarget);
    const draftToFinalCostDisplay = useMemo(
        () => formatInlineCostEstimate(draftToFinalEstimate),
        [draftToFinalEstimate, locale],
    );

    if (!node || !anchor || node.type === CanvasNodeType.Script || node.type === CanvasNodeType.Director || node.type === CanvasNodeType.Upscale || node.metadata?.directorSceneId) return null;

    const isImage = node.type === CanvasNodeType.Image;
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const hasImage = isImage && Boolean(node.metadata?.content);
    const hasStorageOnlyImage = isImage && !hasImage && Boolean(node.metadata?.storageKey);
    const canDraftToFinal = canConvertCanvasVideoDraft(node);
    const copyImagePrompt = (target: CanvasNodeData) => {
        const prompt = target.metadata?.prompt?.trim();
        if (!prompt) {
            message.warning(l("暂无可复制的提示词", "No prompt to copy"));
            return;
        }
        copyText(prompt, l("提示词已复制", "Prompt copied"));
    };
    const imageTools = buildImageToolbarTools(node, {
        onUpload,
        onToggleFreeResize,
        onAnnotate,
        onColorGrade,
        onMaskEdit,
        onEmotion,
        onPortraitTexture,
        onCrop,
        onMatting,
        onLayerSplit,
        onUpscale,
        onSuperResolve,
        onAngle,
        onLighting,
        onDirectorStage,
        onPanorama,
        onViewImage,
        onCopyPrompt: copyImagePrompt,
        onReversePrompt,
        onSaveAsCharacter,
    });

    // 构建 ToolContext——供注册表解析工具
    const nodeHoverHandlers = {
        onNodeInfo: onInfo,
        onNodeDelete: onDelete,
        onNodeRetry: onRetry,
        onNodeEditText: onEditText,
        onNodeDecreaseFont: onDecreaseFont,
        onNodeIncreaseFont: onIncreaseFont,
        onNodeToggleDialog: onToggleDialog,
        onNodeAnnotate: onAnnotate,
        onNodeGenerateImage: onGenerateImage,
        onNodeUpload: onUpload,
        onNodeDownload: onDownload,
        onNodeSaveAsset: onSaveAsset,
        onNodeMaskEdit: onMaskEdit,
        onNodeEmotion: onEmotion,
        onNodePortraitTexture: onPortraitTexture,
        onNodeCrop: onCrop,
        onNodeSplit: (target) => onSplit(target, { rows: 2, columns: 2 }),
        onNodeUpscale: onUpscale,
        onNodeSuperResolve: onSuperResolve,
        onNodeAngle: onAngle,
        onNodeViewImage: onViewImage,
        onNodeExtractVideoFrames: onExtractVideoFrames,
        onNodeExtractAudioFromVideo: onExtractAudioFromVideo,
        onNodeSplitVideoShots: onSplitVideoShots,
        onNodeTrimVideoSegments: onTrimVideoSegments,
        onNodeCropVideo: onCrop,
        onNodeDepthCapture: onDepthCapture,
        onNodeSubtitleErase: onSubtitleErase,
        onNodeStemSeparation: onStemSeparation ?? (() => {}),
        onNodeVideoDubbing: onVideoDubbing ?? (() => {}),
        onNodeVideoTranslation: onVideoTranslation ?? (() => {}),
        onNodeReversePrompt: onReversePrompt,
        onNodeToggleFreeResize: onToggleFreeResize,
        onNodeSubtitles: onSubtitles,
        onNodeTimeline: onTimeline,
        onNodeToggleLocked: onToggleLocked,
        onNodeCopyPrompt: copyImagePrompt,
    } as Partial<ToolbarHandlers> as ToolbarHandlers;

    const nodeHoverCtx: ToolContext = {
        selectedCount: 0,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool: "move",
        workspaceMode: workspaceMode || "professional",
        isProjectLinked: false,
        canUndo: false,
        canRedo: false,
        node,
        nodeMetadata: node.metadata,
        extractingVideoFrames,
        extractingAudio,
        splittingVideoShots,
        trimmingVideo,
        mergingVideos: false,
        addPanelOpen: false,
        appearancePanelOpen: false,
        settingsPanelOpen: false,
        handlers: nodeHoverHandlers,
    };

    // 注册表统一提供动作合同、适用性和节点 Dock 层级。
    const registryTools = resolveToolbarTools("node-hover", nodeHoverCtx, null);
    const registryToolbarTools: ToolbarTool[] = registryTools.map((tool) => {
        const placement = resolveNodeToolbarPlacement(tool, nodeHoverCtx);
        return {
            id: tool.id,
            label: tool.displayLabel ? (typeof tool.displayLabel === "function" ? tool.displayLabel(nodeHoverCtx) : tool.displayLabel) : typeof tool.label === "function" ? tool.label(nodeHoverCtx) : tool.label,
            icon: typeof tool.icon === "function" ? tool.icon(nodeHoverCtx) : tool.icon,
            group: placement.group,
            order: placement.order,
            section: tool.nodeToolbar?.section,
            description: tool.nodeToolbar?.description,
            active: tool.active?.(nodeHoverCtx),
            danger: tool.danger,
            disabled: tool.disabled?.(nodeHoverCtx),
            onClick: () => tool.run(nodeHoverCtx),
        };
    });
    const storageOnlyImageTools = hasStorageOnlyImage ? imageTools.filter((tool) => tool.id === "view" || tool.id === "angle" || tool.id === "lighting" || tool.id === "colorGrade" || tool.id === "matting" || tool.id === "layerSplit") : [];
    const activeImageTools = hasImage ? imageTools : storageOnlyImageTools;
    const allTools: ToolbarTool[] = activeImageTools.length && !simpleMode ? [...registryToolbarTools, ...activeImageTools] : registryToolbarTools;
    const compact = containerWidth < 640;
    const narrow = containerWidth < (isImage ? 520 : 420);
    const inGroup = (group: NodeToolbarGroup) => allTools.filter((tool) => tool.group === group).sort(compareToolbarTools);
    const primary = inGroup("primary");
    const primaryTools = narrow && !isAudio ? primary.slice(0, 1) : primary;
    const imagePrimaryTools = primary.filter((tool) => tool.id === "maskEdit");
    const portraitTools = inGroup("portrait");
    const viewpointLightingTools = [...inGroup("viewpoint"), ...inGroup("lighting")];
    const imageBasicEditTools = isImage
        ? ["crop", "annotation", "colorGrade"].flatMap((id) => {
            const tool = allTools.find((entry) => entry.id === id);
            return tool ? [tool] : [];
        })
        : [];
    const imageAdjustmentTools = isImage ? [
        { id: "emotion", label: l("表情调整", "Expression") },
        { id: "angle", label: l("角度调整", "Camera Angle") },
        { id: "lighting", label: l("打光调整", "Lighting") },
        { id: "directorStage", label: l("进 3D 导演片场", "Open 3D Director Stage") },
    ].flatMap(({ id, label }) => {
        const tool = allTools.find((entry) => entry.id === id);
        return tool ? [{ ...tool, label }] : [];
    }) : [];
    const panoramaTools = compact || isImage ? [] : inGroup("panorama");
    const processTools = compact
        ? [
            ...[...portraitTools, ...viewpointLightingTools]
                .filter((tool) => !imageAdjustmentTools.some((adjustment) => adjustment.id === tool.id)),
            ...inGroup("panorama"),
            ...inGroup("process").filter((tool) => !imageBasicEditTools.some((basic) => basic.id === tool.id)),
            ...(isImage ? allTools.filter((tool) => tool.id === "reversePrompt") : []),
        ]
        : isImage
          ? [...inGroup("process").filter((tool) => ["matting", "layerSplit", "split", "saveAsCharacter"].includes(tool.id)), ...allTools.filter((tool) => tool.id === "reversePrompt")]
          : inGroup("process");
    const allWorkspaceTools = inGroup("workspace");
    const workspaceTools = narrow ? [] : allWorkspaceTools;
    const utilityTools = inGroup("utility");
    const imageSettingsTools = isImage ? resolveMediaNodeSettingsTools(allTools, "image") : [];
    const processMenuLabel = compact ? l("工具", "Tools") : isVideo ? l("提取素材", "Extract") : isImage ? l("图片工具", "Image Tools") : isAudio ? l("音频处理", "Audio") : l("文本调整", "Text");
    const agentQuickTools = onAskAssistant && !simpleMode ? buildNodeAgentToolbarTools(node, onAskAssistant) : [];
    const showDraftToFinal = Boolean(canDraftToFinal && onDraftToFinal);
    const qualityEnhancementTool: ToolbarTool = {
        id: "ai-upscale",
        label: isVideo && canDraftToFinal ? l("AI 超分升清", "AI Upscale") : l("画质提升", "Enhance Quality"),
        description: isVideo && canDraftToFinal ? l("演技和构图已满意？原地 2× 升清 1080P，比重新生成更省成本", "Happy with the take? Upscale 2× to 1080p in place for less than regenerating.") : undefined,
        icon: <UpscaleToolbarIcon />,
        group: "process",
        order: 1,
        onClick: () => onSuperResolve(node),
    };
    const videoSections = resolveVideoToolbarSections({
        containerWidth,
        registryToolbarTools: isVideo ? [...registryToolbarTools, qualityEnhancementTool] : registryToolbarTools,
        canDraftToFinal: showDraftToFinal,
        onExtractVideoFrames: (preset) => onExtractVideoFrames(node, preset),
    });
    const compactVideo = isVideo && videoSections.videoCompact;
    const narrowVideo = isVideo && containerWidth < (showDraftToFinal ? 820 : 650);
    const iconVideo = isVideo && containerWidth < (showDraftToFinal ? 680 : 520);
    const foldedTools = foldCreatorToolbarTools({
        simpleMode,
        isImage,
        imagePrimaryTools,
        imageBasicEditTools,
        imageAdjustmentTools,
        processTools,
        imageSettingsTools,
        inlineKeyframeTools: videoSections.inlineKeyframeTools,
        videoProcessingTools: videoSections.videoProcessingTools,
        videoPostProductionTools: videoSections.videoPostProductionTools,
        videoSettingsTools: videoSections.videoSettingsTools,
    });
    const videoGlobalTools: ToolbarTool[] = isVideo
        ? [
              {
                  id: "video-preview",
                  label: l("预览", "Preview"),
                  icon: <Maximize2 className="size-3.5" />,
                  group: "utility",
                  order: 10,
                  disabled: !Boolean(node.metadata?.content || node.metadata?.storageKey),
                  onClick: () => onViewImage(node),
              },
              ...utilityTools,
          ]
        : [];
    const handleMenuOpenChange = (menuId: string, open: boolean) => {
        setOpenMenuId((current) => (open ? menuId : current === menuId ? null : current));
        if (open) onKeep(node.id);
        else if (!toolbarRef.current?.contains(document.activeElement)) onLeave();
    };
    const dockStyle = canvasDockStyle(theme, theme.node.text);

    return (
        <div
            ref={toolbarRef}
            className="canvas-node-toolbar absolute z-[var(--z-node-toolbar)] -translate-x-1/2 -translate-y-full"
            style={{ left: 0, top: 0, transform: `translate3d(${anchor.left}px, ${anchor.top}px, 0)`, width: "max-content", maxWidth: "calc(100% - 20px)", color: theme.node.text }}
            onMouseEnter={() => onKeep(node.id)}
            onMouseLeave={() => {
                if (!openMenuId) onLeave();
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            data-canvas-no-zoom
            onKeyDown={(event) => event.stopPropagation()}
            onFocus={() => onKeep(node.id)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget) && !openMenuId) onLeave();
            }}
        >
            <div role="toolbar" aria-label={l("节点快捷工具", "Node quick tools")} className={`flex h-10 max-w-full items-center gap-0.5 overflow-x-auto overflow-y-hidden [scrollbar-width:none] rounded-[var(--dock-radius-tight)] px-1.5 backdrop-blur-2xl [&::-webkit-scrollbar]:hidden ${iconVideo || (isImage && containerWidth < 520) ? "[&_button]:px-1.5" : isImage && containerWidth < 760 ? "[&_button]:gap-1 [&_button]:px-1.5" : ""}`} style={{ ...dockStyle, border: 0, gap: (isImage || isVideo) && containerWidth < 520 ? 0 : undefined }}>
                {agentQuickTools.length > 0 ? (
                    <NodeDockMenuButton
                        menuId="agent-ask"
                        label={l("问助手", "Ask Assistant")}
                        icon={<Sparkles className="size-3.5" />}
                        iconOnly={narrow || narrowVideo}
                        tools={agentQuickTools}
                        openMenuId={openMenuId}
                        onOpenChange={handleMenuOpenChange}
                        placement="bottomLeft"
                    />
                ) : null}
                {isAudio && onQuickReference && !simpleMode && canQuickReferenceCanvasMediaNode(node) ? (
                    <NodeDockToolButton tool={{ id: "quick-reference", label: l("引用生成", "Reference"), icon: <Sparkles className="size-3.5" />, group: "primary", order: 0, onClick: () => onQuickReference(node) }} showTooltip={false} />
                ) : null}
                {isVideo ? (
                    <>
                        {canDraftToFinal && onDraftToFinal ? (
                            <NodeDockToolButton
                                tool={{
                                    id: "draft-to-final",
                                    label: l("转 1080P 成片", "Upgrade to 1080p"),
                                    description: draftToFinalCostDisplay?.tooltip || l("样片精修仅支持输出 1080P，点击后先确认费用再开始生成", "Draft-to-final outputs 1080p only. Review the estimated cost before generating."),
                                    icon: <UpscaleToolbarIcon />,
                                    group: "process",
                                    order: 0,
                                    onClick: () => onDraftToFinal(node),
                                }}
                                badge={draftToFinalCostDisplay?.label}
                                showTooltip
                            />
                        ) : null}
                        {foldedTools.inlineKeyframeTools.length ? (
                            <NodeDockMenuButton menuId="video-keyframes" label={l("关键帧截取", "Keyframes")} iconOnly={iconVideo} icon={<Images className="size-3.5" />} tools={foldedTools.inlineKeyframeTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} placement="bottomLeft" />
                        ) : null}
                        {(node.metadata?.content || node.metadata?.storageKey) ? (
                            <NodeDockMenuButton
                                menuId="video-ai-remix"
                                label={l("视频二创", "Remix")}
                                icon={<WandSparkles className="size-3.5" />}
                                iconOnly={narrowVideo}
                                tools={[
                                    ...(onAskAssistant ? [
                                        {
                                            id: "video-viral-clone-assistant",
                                            label: l("爆款复刻（助手）", "Viral Clone (Assistant)"),
                                            description: l("拆解镜头节奏，引导换主角、换世界观或低成本试样", "Break down pacing and swap subject, world, or style with low-cost drafts"),
                                            icon: null,
                                            group: "process" as const,
                                            order: 0,
                                            onClick: () => onAskAssistant(
                                                node,
                                                l(
                                                    "请使用爆款视频复刻工作流帮我复刻这条视频：先拆解原片镜头与声音节奏；我想把【原主体或场景】替换为【填写新角色/新商品/新画风】，先给低成本 480p 试样方案再开跑。",
                                                    "Please clone this video using the viral clone workflow: break down the shot pacing and audio first, then replace [original subject or scene] with [new character/product/style]. Start with a low-cost 480p draft plan before generating.",
                                                ),
                                                { autoSend: false },
                                            ),
                                        },
                                    ] : []),
                                    ...(onOpenGroupTemplates ? [
                                        {
                                            id: "video-apply-clone-template",
                                            label: l("套用复刻分组模板", "Apply Clone Template"),
                                            description: l("打开官方可填空模板，放入原片与新主角/画风图即跑", "Open an official fill-in template with the source clip and your new reference"),
                                            icon: null,
                                            group: "process" as const,
                                            order: 0.5,
                                            onClick: () => onOpenGroupTemplates(),
                                        },
                                    ] : []),
                                    ...(onVideoEditOperation ? [
                                        { id: "video-replace-element", label: l("元素替换", "Replace Element"), icon: null, group: "process" as const, order: 1, onClick: () => onVideoEditOperation(node, "replace_element") },
                                        { id: "video-style-transfer", label: l("风格迁移", "Style Transfer"), description: l("画风重绘（720p 约 5–8 分钟，建议先选 480p 试跑确认画风）", "Restyle video (720p takes ~5–8 min; try a 480p draft first)"), icon: null, group: "process" as const, order: 2, onClick: () => onVideoEditOperation(node, "style_transfer") },
                                        { id: "video-extend", label: l("视频续写", "Extend Video"), icon: null, group: "process" as const, order: 3, onClick: () => onVideoEditOperation(node, "extend") },
                                        { id: "video-inpaint", label: l("视频局部修改", "Video Inpaint"), icon: null, group: "process" as const, order: 4, onClick: () => onVideoEditOperation(node, "inpaint") },
                                    ] : []),
                                    ...(onVideoRetake ? [
                                        { id: "video-retake", label: l("片段重拍", "Retake Clip"), icon: null, group: "process" as const, order: 5, onClick: () => onVideoRetake(node) },
                                    ] : []),
                                    { id: "video-reverse-prompt", label: l("反推提示词", "Reverse Prompt"), icon: null, group: "process" as const, order: 6, onClick: () => onReversePrompt(node) },
                                ]}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                                placement="bottomLeft"
                            />
                        ) : null}
                        {foldedTools.videoProcessingTools.length ? (
                            <NodeDockMenuButton
                                menuId="video-processing"
                                label={l("视频处理", "Process")}
                                icon={<Scissors className="size-3.5" />}
                                iconOnly={iconVideo}
                                tools={foldedTools.videoProcessingTools}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                                placement="bottomLeft"
                            />
                        ) : null}
                        {foldedTools.videoPostProductionTools.length ? (
                            <NodeDockMenuButton
                                menuId="video-post-production"
                                label={l("视频后期", "Post")}
                                icon={<Clapperboard className="size-3.5" />}
                                iconOnly={compactVideo}
                                tools={foldedTools.videoPostProductionTools}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                                placement="bottomLeft"
                            />
                        ) : null}
                        {foldedTools.videoSettingsTools.length > 0 ? (
                            <NodeDockMenuButton menuId="video-settings" label={l("视频设置", "Video Settings")} icon={<Settings2 className="size-3.5" />} tools={foldedTools.videoSettingsTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} placement="bottomRight" iconOnly={compactVideo} />
                        ) : null}
                        {videoGlobalTools.length ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                        {videoGlobalTools.map((tool) => (
                            <NodeDockToolButton key={tool.id} tool={tool} iconOnly />
                        ))}
                    </>
                ) : (
                    <>
                        {isImage ? <NodeDockToolButton tool={qualityEnhancementTool} iconOnly={narrow} showTooltip={narrow} /> : null}
                        {(isImage ? foldedTools.imagePrimaryTools : primaryTools).map((tool) => (
                            <NodeDockToolButton key={tool.id} tool={tool} iconOnly={isAudio && narrow} showTooltip={tool.id !== "maskEdit"} />
                        ))}
                        {panoramaTools.map((tool) => (
                            <NodeDockToolButton key={tool.id} tool={tool} />
                        ))}
                        {foldedTools.imageBasicEditTools.length > 0 ? (
                            <NodeDockMenuButton
                                menuId="image-basic-edit"
                                label={l("基础编辑", "Basic Edit")}
                                iconOnly={compact}
                                icon={<SlidersHorizontal className="size-3.5" />}
                                tools={foldedTools.imageBasicEditTools}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                            />
                        ) : null}
                        {foldedTools.imageAdjustmentTools.length > 0 ? (
                            <NodeDockMenuButton
                                menuId="image-adjustments"
                                label={l("图片调整", "Adjustments")}
                                iconOnly={compact}
                                icon={<WandSparkles className="size-3.5" />}
                                tools={foldedTools.imageAdjustmentTools}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                            />
                        ) : null}
                        {!isImage && !compact && portraitTools.length ? <NodeDockMenuButton menuId="portrait" label={l("人像调整", "Portrait")} icon={<UserRound className="size-3.5" />} tools={portraitTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} /> : null}
                        {!isImage && !compact && viewpointLightingTools.length ? (
                            <NodeDockMenuButton menuId="viewpoint-lighting" label={l("视角", "Camera & Light")} icon={<Camera className="size-3.5" />} tools={viewpointLightingTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} />
                        ) : null}
                        {foldedTools.processTools.length ? (
                            <NodeDockMenuButton
                                menuId="process"
                                label={processMenuLabel}
                                placement={isImage && containerWidth < 460 ? "bottomRight" : "bottom"}
                                iconOnly={isImage && containerWidth < 400}
                                icon={isImage ? <Images className="size-3.5" /> : <SlidersHorizontal className="size-3.5" />}
                                tools={foldedTools.processTools}
                                openMenuId={openMenuId}
                                onOpenChange={handleMenuOpenChange}
                                split={hasImage && !simpleMode ? { node, onSplit } : undefined}
                            />
                        ) : null}
                        {foldedTools.imageSettingsTools.length ? <NodeDockMenuButton menuId="image-settings" label={l("节点设置", "Node Settings")} icon={<Settings2 className="size-3.5" />} tools={foldedTools.imageSettingsTools} openMenuId={openMenuId} onOpenChange={handleMenuOpenChange} placement="bottomRight" iconOnly={containerWidth < 700} /> : null}
                        {workspaceTools.length ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                        {workspaceTools.map((tool) => (
                            <NodeDockToolButton key={tool.id} tool={tool} />
                        ))}
                        {utilityTools.length ? <span aria-hidden className="aceternity-dock-separator mx-1 h-5 w-px shrink-0" /> : null}
                        {utilityTools.map((tool) => (
                            <NodeDockToolButton key={tool.id} tool={tool} iconOnly />
                        ))}
                    </>
                )}
            </div>
        </div>
    );
}

function UpscaleToolbarIcon() {
    return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 2H3a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-3" />
        <path d="M9 2h5v5M14 2 7 9" />
    </svg>;
}

function NodeDockToolButton({ tool, iconOnly = false, showTooltip = true, badge }: { tool: ToolbarTool; iconOnly?: boolean; showTooltip?: boolean; badge?: string }) {
    useI18n();
    const button = (
        <button
            type="button"
            className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[var(--dock-item-radius)] px-2.5 outline-none ${tool.active ? "is-active" : ""} ${tool.danger ? "is-danger" : ""}`}
            aria-label={badge ? l(`${tool.label}（${badge}）`, `${tool.label} (${badge})`) : tool.label}
            aria-pressed={tool.active}
            disabled={tool.disabled}
            onClick={tool.onClick}
        >
            <span className="grid size-3.5 shrink-0 place-items-center">{tool.icon}</span>
            {!iconOnly ? <span className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{tool.label}</span> : null}
            {!iconOnly && badge ? (
                <span data-testid={`${tool.id}-cost`} className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-normal leading-none tabular-nums text-[var(--user-ink-muted)]">
                    {badge}
                </span>
            ) : null}
        </button>
    );
    return showTooltip ? <Tooltip title={tool.description ? l(`${tool.label}：${tool.description}`, `${tool.label}: ${tool.description}`) : tool.label}>{button}</Tooltip> : button;
}

function compareToolbarTools(left: ToolbarTool, right: ToolbarTool) {
    if (left.danger !== right.danger) return left.danger ? 1 : -1;
    return left.order - right.order;
}

function NodeDockMenuButton({
    menuId,
    label,
    icon,
    tools,
    openMenuId,
    onOpenChange,
    placement = "bottom",
    iconOnly = false,
    split,
}: {
    menuId: string;
    label: string;
    icon?: ReactNode;
    tools: ToolbarTool[];
    openMenuId: string | null;
    onOpenChange: (menuId: string, open: boolean) => void;
    placement?: "top" | "topRight" | "bottom" | "bottomLeft" | "bottomRight";
    iconOnly?: boolean;
    split?: { node: CanvasNodeData; onSplit: (node: CanvasNodeData, params: ImageSplitParams) => void };
}) {
    const open = openMenuId === menuId;
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [videoSpace, setVideoSpace] = useState<{ above: boolean; height: number }>();
    const [splitPanelOpen, setSplitPanelOpen] = useState(false);
    useEffect(() => {
        if (!open) {
            setSplitPanelOpen(false);
            return;
        }
        const frame = requestAnimationFrame(() => triggerRef.current?.focus());
        return () => cancelAnimationFrame(frame);
    }, [open]);
    const keepSplitMenuOpenRef = useRef(false);
    const splitEntry = split ? tools.find((tool) => tool.id === "split") : undefined;
    const renderItem = (tool: ToolbarTool): NonNullable<MenuProps["items"]>[number] => {
        const isSplit = Boolean(splitEntry && split && tool.id === "split");
        return {
            key: tool.id,
            icon: undefined,
            className: isSplit ? `canvas-grid-split-menu-item${splitPanelOpen ? " is-open" : ""}` : undefined,
            label: (
                <div
                    className={isSplit ? "canvas-grid-split-menu-label" : "flex w-full items-center justify-between gap-3"}
                    title={tool.description}
                    onMouseDown={
                        isSplit
                            ? () => {
                                  keepSplitMenuOpenRef.current = true;
                              }
                            : undefined
                    }
                >
                    <div>
                        <span className="inline-flex items-center gap-2">{tool.label}</span>
                    </div>
                    {isSplit ? <ChevronRight className="canvas-grid-split-chevron" strokeWidth={2} /> : null}
                </div>
            ),
            disabled: tool.disabled,
            danger: tool.danger,
            onClick: (info) => {
                if (isSplit) {
                    info.domEvent.preventDefault();
                    info.domEvent.stopPropagation();
                    keepSplitMenuOpenRef.current = true;
                    setSplitPanelOpen((current) => !current);
                    return;
                }
                onOpenChange(menuId, false);
                tool.onClick();
            },
        };
    };
    const grouped = menuId === "image-settings" || menuId === "image-basic-edit" || menuId === "video-post-production" || menuId === "video-settings" ? null : groupToolbarToolsBySection(tools);
    const items: MenuProps["items"] = grouped
        ? grouped.flatMap<NonNullable<MenuProps["items"]>[number]>((entry) =>
              entry.section
                  ? [
                        {
                            type: "group",
                            key: `group-${entry.section}`,
                            label: <span className="text-[11px] font-medium" style={{ color: "var(--user-ink-muted)" }}>{entry.section}</span>,
                            children: entry.tools.map(renderItem),
                        },
                    ]
                  : entry.tools.map(renderItem),
          )
        : tools.map(renderItem);
    return (
        <Dropdown
            open={open}
            trigger={["click"]}
            placement={videoSpace?.above ? "topLeft" : placement}
            autoAdjustOverflow={!videoSpace}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && (keepSplitMenuOpenRef.current || document.querySelector(".canvas-node-toolbar-menu-split:hover, .canvas-grid-split-picker:hover"))) {
                    keepSplitMenuOpenRef.current = false;
                    return;
                }
                if (nextOpen && menuId === "video-processing" && triggerRef.current) {
                    const rect = triggerRef.current.getBoundingClientRect();
                    const below = window.innerHeight - rect.bottom;
                    const above = below < 560 && rect.top > below;
                    setVideoSpace({ above, height: Math.min(560, (above ? rect.top : below) - 12) });
                }
                onOpenChange(menuId, nextOpen);
                if (!nextOpen) setSplitPanelOpen(false);
            }}
            menu={{ items }}
            autoFocus
            popupRender={(menu) => (
                <div
                    className={`canvas-node-toolbar-menu${splitEntry && split ? " canvas-node-toolbar-menu-split" : ""}`}
                    data-canvas-no-zoom
                    data-canvas-wheel-scroll
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                    onKeyDownCapture={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            triggerRef.current?.focus();
                            onOpenChange(menuId, false);
                        }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <div className="canvas-node-toolbar-menu-stack" style={{ maxHeight: videoSpace?.height }}>{menu}</div>
                    {splitPanelOpen && split ? (
                        <CanvasGridSplitPicker
                            onPick={(params) => {
                                setSplitPanelOpen(false);
                                onOpenChange(menuId, false);
                                split.onSplit(split.node, params);
                            }}
                        />
                    ) : null}
                </div>
            )}
        >
            <button
                ref={triggerRef}
                type="button"
                className={`aceternity-dock-command is-labeled pointer-events-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-[var(--dock-item-radius)] px-2.5 outline-none ${open ? "is-active" : ""}`}
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="menu"
                title={label}
                onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && open) {
                        event.preventDefault();
                        document.querySelector<HTMLElement>("[data-slot='dropdown'][data-open='true'] .canvas-node-toolbar-menu [role='menuitem']:not([aria-disabled='true'])")?.focus();
                    }
                    if (event.key === "Escape" && open) {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenChange(menuId, false);
                    }
                }}
            >
                {icon ? <span className="grid size-3.5 shrink-0 place-items-center">{icon}</span> : null}
                {!iconOnly ? (
                    <>
                        <span className="inline-flex h-4 items-center whitespace-nowrap text-[var(--fs-label)] font-medium leading-none">{label}</span>
                        <ChevronDown className="size-3 shrink-0 opacity-55" />
                    </>
                ) : null}
            </button>
        </Dropdown>
    );
}

export { CanvasNodeInfoModal } from "./canvas-node-info-modal";
