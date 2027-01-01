import { l, useI18n } from "@/i18n";
import { Tooltip } from "@/components/ui/base/tooltip";
import { FileText, ImagePlus, Maximize2, Music2, Video, WandSparkles, X } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";

import type { EffectiveAudioNodeState } from "@/lib/audio-mode-bundle";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { CanvasAudioAutoDubbingBanner, CanvasAudioTranslationInlineControls } from "./canvas-audio-mode-controls";
import { CanvasMusicLyricsInlineField, CanvasMusicReferenceBanner } from "./canvas-music-mode-controls";
import { connectedTextNodesForNode, resolveEffectiveMusicLyrics } from "@/lib/audio-music-modes";
import { CanvasVideoPromptTools } from "./canvas-video-prompt-tools";
import { CanvasH3ReferenceOrder } from "./canvas-h3-reference-order";
import { CanvasPortraitTexturePopover } from "./canvas-portrait-texture-popover";
import { CanvasPromptFontControl } from "./canvas-prompt-font-control";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { getExternalAssetSnapshot, rememberExternalAssetSnapshot } from "@/hooks/use-external-asset-sources";
import type { ProviderExternalAssetSnapshot } from "@/lib/provider-external-assets";
import { CanvasReferenceFeedback, type useCanvasReferenceCheck } from "./canvas-reference-feedback";
import { removeCanvasReferenceTokens } from "@/lib/canvas/canvas-reference-issues";
import { CanvasNodePromptWarnings } from "./canvas-node-prompt-panel-controls";
import { MidjourneyPromptNotice } from "@/components/midjourney-settings";
import { isMidjourneyImageModel, parseMidjourneyPrompt, stripUnsupportedMidjourneyFlags } from "@/lib/midjourney-image";
import { ConnectedReferenceShelf, OMNI_REFERENCE_MODE_METADATA_PATCH, VideoReferenceModeSwitch, referenceShelfHeading } from "./canvas-node-reference-shelf";
import { PromptResizeHandle } from "./canvas-prompt-resize-handles";
import { setCanvasNodePromptSelection } from "@/lib/canvas/canvas-text-mention";
import type { usePluginSlot } from "@/lib/plugins/slot-registry";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CanvasNodeType, type CanvasConnection, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasReferenceAction } from "@/lib/canvas/canvas-reference-issues";

export type { CanvasTheme };

export function GenerationModeIcon({ mode }: { mode: CanvasGenerationMode }) {
    if (mode === "image") return <ImagePlus className="size-3" />;
    if (mode === "video") return <Video className="size-3" />;
    if (mode === "audio") return <Music2 className="size-3" />;
    return <FileText className="size-3" />;
}

export function modeDisplayName(mode: CanvasGenerationMode) {
    if (mode === "image") return l("图片", "Image");
    if (mode === "video") return l("视频", "Video");
    if (mode === "audio") return l("音频", "Audio");
    return l("文本", "Text");
}

export function defaultMode(type: CanvasNodeData["type"]): CanvasGenerationMode {
    return type === CanvasNodeType.Text || type === CanvasNodeType.Skill ? "text" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Audio ? "audio" : "image";
}

export function promptPlaceholder(mode: CanvasGenerationMode, hasImageContent: boolean, hasTextContent: boolean, allowsEmptyPrompt = false) {
    if (mode === "video") return l("描述你想要生成的画面内容，可用 @ 引用图片、视频、音频或主体卡", "Describe what you want to generate. Use @ to reference images, videos, audio, or entities");
    if (mode === "audio") return l("描述你想要的音频效果，可用 @ 引用音频", "Describe the audio you want. Use @ to reference audio");
    if (mode === "image") {
        if (allowsEmptyPrompt) return l("当前模型无需提示词，连接参考图后可直接点击生成", "No prompt required for this model. Connect reference images and click Generate");
        return hasImageContent ? l("输入新提示词，重新生成当前图片", "Enter a new prompt to regenerate this image") : l("描述要生成的图片内容", "Describe the image you want to generate");
    }
    return hasTextContent ? l("请输入你想要将本段文本修改成什么", "Describe how you want to revise this text") : l("请输入你想要生成的文本内容", "Describe the text you want to generate");
}

type VideoPromptToolsSectionProps = {
    node: CanvasNodeData;
    middleFrameSupported: boolean;
    endFrameSupported: boolean;
    canSelectAll?: boolean;
    resolvedStartFrameNodeId?: string;
    resolvedEndFrameNodeId?: string;
    referenceOrderSupported: boolean;
    videoFrameOptions: Array<{ nodeId: string; label: string; title: string; previewUrl?: string }>;
    videoReferenceInputs: Parameters<typeof CanvasH3ReferenceOrder>[0]["inputs"];
    referenceSummary?: Parameters<typeof CanvasVideoPromptTools>[0]["referenceSummary"];
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
};

export function CanvasNodePromptVideoToolsSection({
    node,
    middleFrameSupported,
    endFrameSupported,
    canSelectAll,
    resolvedStartFrameNodeId,
    resolvedEndFrameNodeId,
    referenceOrderSupported,
    videoFrameOptions,
    videoReferenceInputs,
    referenceSummary,
    onConfigChange,
}: VideoPromptToolsSectionProps) {
    useI18n();
    return (
        <>
            {middleFrameSupported && videoFrameOptions.length > 0 ? (
                <CanvasVideoPromptTools
                    metadata={node.metadata}
                    frameOptions={videoFrameOptions}
                    endFrameSupported={endFrameSupported}
                    middleFrameSupported={middleFrameSupported}
                    canSelectAll={canSelectAll}
                    resolvedStartFrameNodeId={resolvedStartFrameNodeId}
                    resolvedEndFrameNodeId={resolvedEndFrameNodeId}
                    referenceLabel={l("参考生成", "Reference")}
                    referenceMode="frames"
                    referenceSummary={referenceSummary}
                    onMetadataChange={(patch) => onConfigChange(node.id, patch)}
                />
            ) : null}
            <CanvasH3ReferenceOrder supported={referenceOrderSupported} inputs={videoReferenceInputs} metadata={node.metadata} onChange={(patch) => onConfigChange(node.id, patch)} />
        </>
    );
}

type ComposerHeaderProps = {
    expanded: boolean;
    node: CanvasNodeData;
    mode: CanvasGenerationMode;
    config: AiConfig;
    prompt: string;
    isRunning: boolean;
    isPortraitTexture: boolean;
    activeReferences: CanvasResourceReference[];
    monochromeAccent: string;
    theme: CanvasTheme;
    videoModeState?: Parameters<typeof VideoReferenceModeSwitch>[0]["state"];
    promptActionEntries: ReturnType<typeof usePluginSlot<"canvas.promptActions">>;
    canOptimizePrompt: boolean;
    onNodeMouseDown?: (event: ReactPointerEvent, nodeId: string) => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onSelectVideoReferenceMode: (nextMode: "frames" | "all") => void;
    onUpdatePrompt: (value: string) => void;
    onOpenOptimizer: () => void;
    onExpandPrompt: () => void;
    onClose?: () => void;
};

export function CanvasNodePromptComposerHeader({
    expanded,
    node,
    mode,
    config,
    prompt,
    isRunning,
    isPortraitTexture,
    activeReferences,
    monochromeAccent,
    theme,
    videoModeState,
    promptActionEntries,
    canOptimizePrompt,
    onNodeMouseDown,
    onConfigChange,
    onSelectVideoReferenceMode,
    onUpdatePrompt,
    onOpenOptimizer,
    onExpandPrompt,
    onClose,
}: ComposerHeaderProps) {
    useI18n();
    const activeReferenceCount = activeReferences.length;
    return (
        <div
            className="canvas-node-composer-header cursor-grab select-none active:cursor-grabbing"
            data-canvas-node-drag-handle
            title={l("拖动节点", "Drag node")}
            onPointerDown={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (!target?.closest('button, input, textarea, select, a, [contenteditable="true"], [data-canvas-no-drag]')) onNodeMouseDown?.(event, node.id);
            }}
        >
            {isPortraitTexture ? (
                <>
                    <CanvasPortraitTexturePopover value={node.metadata?.portraitTexture} placement={expanded ? "topRight" : "topLeft"} onChange={(portraitTexture) => onConfigChange(node.id, { portraitTexture })} />
                    {activeReferenceCount > 0 ? <span className="canvas-node-composer-reference-heading">{referenceShelfHeading(activeReferences)}</span> : null}
                </>
            ) : (
                <div className="canvas-node-composer-mode">
                    <span className="grid size-3.5 shrink-0 place-items-center" style={{ color: monochromeAccent }}>
                        <GenerationModeIcon mode={mode} />
                    </span>
                    <span className="truncate font-medium">{l(`${modeDisplayName(mode)}生成`, `${modeDisplayName(mode)} generation`)}</span>
                    {activeReferenceCount > 0 ? <span className="canvas-node-composer-reference-heading">{referenceShelfHeading(activeReferences)}</span> : null}
                    {expanded && videoModeState ? <VideoReferenceModeSwitch state={videoModeState} theme={theme} onSelectMode={onSelectVideoReferenceMode} onChange={(patch) => onConfigChange(node.id, patch)} /> : null}
                </div>
            )}
            <div className="ml-auto flex shrink-0 items-center justify-end gap-1">
                {expanded ? <CanvasPromptFontControl /> : null}
                {promptActionEntries
                    .filter((entry) => !entry.payload.optimizer && entry.payload.id !== "prompt-optimizer")
                    .filter((entry) => !entry.payload.nodeTypes?.length || entry.payload.nodeTypes.includes(mode))
                    .map((entry) => {
                        const actionProps = {
                            nodeId: node.id,
                            nodeType: mode,
                            prompt,
                            setPrompt: onUpdatePrompt,
                            model: config.model,
                            aspectRatio: config.size,
                            referenceImages: activeReferences.filter((item) => item.kind === "image").map((item) => item.previewUrl || "").filter(Boolean),
                            disabled: isRunning,
                        };
                        if (entry.payload.component) {
                            const Comp = entry.payload.component;
                            return <Comp key={entry.entryId} {...actionProps} />;
                        }
                        return (
                            <button
                                key={entry.entryId}
                                type="button"
                                className="canvas-node-composer-header-action inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5"
                                onClick={() => void entry.payload.onClick?.(actionProps)}
                                disabled={isRunning}
                            >
                                {entry.payload.icon ?? <WandSparkles className="size-3" />}
                                <span className="font-medium">{entry.payload.label}</span>
                            </button>
                        );
                    })}
                {canOptimizePrompt ? (
                    <Tooltip title={l("用 AI 润色提示词", "Refine prompt with AI")}>
                        <button type="button" className="canvas-node-composer-header-action inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5" onClick={onOpenOptimizer} aria-label={l("润色提示词", "Refine prompt")}>
                            <WandSparkles className="size-3" />
                            <span className="font-medium">{l("润色", "Refine")}</span>
                        </button>
                    </Tooltip>
                ) : null}
                {!expanded ? (
                    <Tooltip title={l("放大编辑", "Expand editor")}>
                        <button type="button" className="canvas-node-composer-header-action grid size-6 shrink-0 place-items-center rounded-md" onClick={onExpandPrompt} aria-label={l("放大编辑提示词", "Expand prompt editor")}>
                            <Maximize2 className="size-3" />
                        </button>
                    </Tooltip>
                ) : null}
                {!expanded && onClose ? (
                    <Tooltip title={l("关闭", "Close")}>
                        <button type="button" className="canvas-node-composer-header-action grid size-6 shrink-0 place-items-center rounded-md" onClick={onClose} aria-label={l("关闭创作面板", "Close composer panel")}>
                            <X className="size-3" />
                        </button>
                    </Tooltip>
                ) : null}
            </div>
        </div>
    );
}

type PromptEditorSectionProps = {
    expanded: boolean;
    fill?: boolean;
    bounds: { min: number; max: number; manualMax?: number };
    height: number;
    fontSize: number;
    node: CanvasNodeData;
    mode: CanvasGenerationMode;
    config: AiConfig;
    prompt: string;
    theme: CanvasTheme;
    videoModeState?: Parameters<typeof VideoReferenceModeSwitch>[0]["state"];
    audioNodeState?: EffectiveAudioNodeState;
    referenceNodes?: CanvasNodeData[];
    referenceConnections?: CanvasConnection[];
    pickConnectActive?: boolean;
    hasConnectedVideo?: boolean;
    onTogglePickConnect?: () => void;
    resolvedMentionReferences: CanvasResourceReference[];
    referenceCheck: ReturnType<typeof useCanvasReferenceCheck>;
    expandedPromptOpen: boolean;
    referenceAction: CanvasReferenceAction | null;
    caretRequest: { offset: number; key: number } | null;
    autoLinkEnabled: boolean;
    hasImageContent: boolean;
    hasTextContent: boolean;
    allowsEmptyPrompt?: boolean;
    currentModelCompatibilityError: string;
    livePreflightError: string;
    needsRecoverySection: boolean;
    onReferenceActionChange: (action: CanvasReferenceAction | null) => void;
    onSelectionChange: (range: { start: number; end: number }) => void;
    onInsertReference: (reference: CanvasResourceReference) => void;
    onRemoveReference?: (nodeId: string, reference: CanvasResourceReference) => void;
    onReorderReferences?: (nodeId: string, orderedNodeIds: string[]) => void;
    onReplaceReference?: (nodeId: string, oldReference: CanvasResourceReference, sourceNodeId: string) => void;
    onReplaceReferenceFiles?: (nodeId: string, oldReference: CanvasResourceReference, files: File[]) => void;
    onAddReference?: (nodeId: string, reference: CanvasResourceReference) => CanvasResourceReference | undefined;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onUpdatePrompt: (value: string) => void;
    onContentSizeChange: (height: number) => void;
    onManualResize: (height: number) => void;
    onResetManualResize?: () => void;
    onLocateReferenceNode?: (nodeId: string) => void;
    onOpenGenerationHistory?: () => void;
    onCreateGenerationReplacement?: (nodeId: string) => void;
};

export function CanvasNodePromptEditorSection({
    expanded,
    fill = false,
    bounds,
    height,
    fontSize,
    node,
    mode,
    config,
    prompt,
    theme,
    videoModeState,
    audioNodeState,
    referenceNodes = [],
    referenceConnections,
    pickConnectActive = false,
    hasConnectedVideo = false,
    onTogglePickConnect,
    resolvedMentionReferences,
    referenceCheck,
    expandedPromptOpen,
    referenceAction,
    caretRequest,
    autoLinkEnabled,
    hasImageContent,
    hasTextContent,
    allowsEmptyPrompt = false,
    currentModelCompatibilityError,
    livePreflightError,
    needsRecoverySection,
    onReferenceActionChange,
    onSelectionChange,
    onInsertReference,
    onRemoveReference,
    onReorderReferences,
    onReplaceReference,
    onReplaceReferenceFiles,
    onAddReference,
    onConfigChange,
    onUpdatePrompt,
    onContentSizeChange,
    onManualResize,
    onResetManualResize,
    onLocateReferenceNode,
    onOpenGenerationHistory,
    onCreateGenerationReplacement,
}: PromptEditorSectionProps) {
    useI18n();
    const isAudioTranslation = mode === "audio" && audioNodeState?.effectiveOperation === "video_translation";
    const musicMeta = mode === "audio" ? audioNodeState?.musicMeta : undefined;
    const musicCaps = mode === "audio" ? audioNodeState?.musicCaps : undefined;
    const showMusicRefBanner = Boolean(
        musicMeta?.requiresRefKind && currentModelCompatibilityError.startsWith("请先连接"),
    );
    const hideMissingVideoDuplicateWarning =
        (isAudioTranslation && !hasConnectedVideo && currentModelCompatibilityError.startsWith("请先连接")) || showMusicRefBanner;
    const connectedTextNodes = connectedTextNodesForNode(node.id, referenceNodes, referenceConnections);
    const effectiveMusicLyrics = musicMeta?.lyricsVisible
        ? resolveEffectiveMusicLyrics(node, referenceNodes, "", referenceConnections)
        : undefined;
    const isDirectKeyframeLimitMessage =
        mode === "video" && currentModelCompatibilityError.startsWith("首尾帧模式");
    const canSwitchToOmniReference =
        isDirectKeyframeLimitMessage && Boolean(videoModeState?.canSelectAll);
    const effectivePlaceholder =
        mode === "audio" && audioNodeState?.placeholder
            ? audioNodeState.placeholder
            : promptPlaceholder(mode, hasImageContent, hasTextContent, allowsEmptyPrompt);
    return (
        <>
            <div
                className={fill ? "canvas-node-composer-editor flex-1" : "canvas-node-composer-editor"}
                style={
                    fill
                        ? { minHeight: bounds.min }
                        : isAudioTranslation
                          ? undefined
                          : { height, ...(expanded ? { flexShrink: 0 } : null) }
                }
            >
                <ConnectedReferenceShelf
                    targetNodeId={node.id}
                    references={resolvedMentionReferences}
                    theme={theme}
                    videoModeState={videoModeState}
                    videoAudioOnlyNodeIds={mode === "video" ? node.metadata?.videoAudioOnlyNodeIds : undefined}
                    videoMutedNodeIds={mode === "video" ? node.metadata?.videoMutedNodeIds : undefined}
                    videoEditOperation={mode === "video" ? node.metadata?.videoEditOperation : undefined}
                    pickConnectActive={pickConnectActive}
                    onTogglePickConnect={onTogglePickConnect}
                    onInsert={onInsertReference}
                    onLocateReferenceNode={onLocateReferenceNode}
                    onRemove={(reference) => onRemoveReference?.(node.id, reference)}
                    onReorder={onReorderReferences ? (orderedNodeIds) => onReorderReferences(node.id, orderedNodeIds) : undefined}
                    onReplaceReference={onReplaceReference ? (oldReference, sourceNodeId) => onReplaceReference(node.id, oldReference, sourceNodeId) : undefined}
                    onReplaceReferenceFiles={onReplaceReferenceFiles ? (oldReference, files) => onReplaceReferenceFiles(node.id, oldReference, files) : undefined}
                    onVideoMetadataChange={mode === "video" ? (patch) => onConfigChange(node.id, patch) : undefined}
                    audioLyricsNodeId={musicMeta?.lyricsVisible ? effectiveMusicLyrics?.boundNodeId : undefined}
                    onAudioLyricsNodeChange={musicMeta?.lyricsVisible ? (nextId) => onConfigChange(node.id, { audioLyricsNodeId: nextId }) : undefined}
                />
                {mode === "audio" && audioNodeState?.autoVideoDubbing ? (
                    <CanvasAudioAutoDubbingBanner theme={theme} />
                ) : null}
                {showMusicRefBanner && musicMeta?.requiresRefKind ? (
                    <CanvasMusicReferenceBanner
                        kind={musicMeta.requiresRefKind}
                        pickConnectActive={pickConnectActive}
                        theme={theme}
                        onTogglePickConnect={() => onTogglePickConnect?.()}
                    />
                ) : null}
                {musicMeta?.lyricsVisible ? (
                    <div className="px-2.5 pt-1 text-xs font-medium" style={{ color: musicMeta.promptRequired && !prompt.trim() ? "var(--status-warning)" : theme.node.muted }}>
                        {musicMeta.promptLabel}
                    </div>
                ) : null}
                {isAudioTranslation ? (
                    <CanvasAudioTranslationInlineControls
                        node={node}
                        capability={audioNodeState.effectiveCapability}
                        hasConnectedVideo={hasConnectedVideo}
                        pickConnectActive={pickConnectActive}
                        theme={theme}
                        onConfigChange={onConfigChange}
                        onTogglePickConnect={() => onTogglePickConnect?.()}
                    />
                ) : (
                    <CanvasResourceMentionTextarea
                        value={prompt}
                        references={resolvedMentionReferences}
                        selectedAssetReferences={referenceCheck.selectedReferences}
                        persistedExternalReferences={node.metadata?.externalAssetReferences}
                        referenceIssues={referenceCheck.issues}
                        referenceAction={expanded === expandedPromptOpen ? referenceAction : null}
                        onReferenceActionHandled={() => onReferenceActionChange(null)}
                        caretRequest={expanded === expandedPromptOpen ? caretRequest : null}
                        onSelectionRangeChange={(range) => {
                            onSelectionChange(range);
                            setCanvasNodePromptSelection(node.id, range);
                        }}
                        onLocateReferenceNode={onLocateReferenceNode}
                        onSelectReference={onAddReference ? (reference) => onAddReference(node.id, reference) : undefined}
                        onSelectExternalReference={(reference) => {
                            if (!reference.externalAssetId) return;
                            const existing = getExternalAssetSnapshot(reference.externalAssetId);
                            const kind = reference.kind === "video" || reference.kind === "audio" ? reference.kind : "image";
                            const snapshot: ProviderExternalAssetSnapshot = existing || {
                                id: reference.externalAssetId,
                                title: reference.title,
                                kind,
                                previewUrl: reference.previewUrl,
                                providerAsset: reference.providerAsset,
                            };
                            rememberExternalAssetSnapshot(snapshot);
                            onConfigChange(node.id, {
                                externalAssetReferences: {
                                    ...(node.metadata?.externalAssetReferences || {}),
                                    [reference.externalAssetId]: snapshot,
                                },
                            });
                        }}
                        includeAssetLibrary
                        includeExternalAssets
                        onChange={onUpdatePrompt}
                        autoLinkEnabled={autoLinkEnabled}
                        onReferenceFilesDrop={onReplaceReferenceFiles ? (reference, files) => onReplaceReferenceFiles(node.id, reference, files) : undefined}
                        onContentSizeChange={onContentSizeChange}
                        containerClassName="min-h-0 flex-1"
                        className={expanded
                            ? "thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent px-3 py-2.5 !outline-none !ring-0 !shadow-none focus:!outline-none focus:!ring-0 focus:!shadow-none placeholder:text-current placeholder:opacity-35"
                            : "thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent px-2.5 py-1.5 !outline-none !ring-0 !shadow-none focus:!outline-none focus:!ring-0 focus:!shadow-none placeholder:text-current placeholder:opacity-35"}
                        style={{ color: theme.node.text, outline: "none", boxShadow: "none", fontSize, lineHeight: "var(--canvas-composer-ui-lh, 1.5)" }}
                        placeholder={effectivePlaceholder}
                        aria-label={l(`${modeDisplayName(mode)}提示词`, `${modeDisplayName(mode)} prompt`)}
                    />
                )}
            </div>
            {mode === "audio" && musicMeta?.mode === "prompt" && musicCaps && (musicCaps.supportsAudioRef || musicCaps.supportsImageRef || musicCaps.supportsVideoRef) ? (
                <p className="px-2.5 pb-0.5 pt-0.5 text-xs leading-4" style={{ color: theme.node.muted }}>
                    {[
                        musicCaps.supportsAudioRef ? l("连入音频可改词翻唱", "Connect audio to rewrite lyrics / remix") : "",
                        musicCaps.supportsImageRef || musicCaps.supportsVideoRef ? l("连入图片或视频可画面配乐", "Connect an image or video for soundtrack scoring") : "",
                    ]
                        .filter(Boolean)
                        .join(l("，", ", "))}
                </p>
            ) : null}
            {musicMeta?.lyricsVisible && effectiveMusicLyrics ? (
                <CanvasMusicLyricsInlineField
                    meta={musicMeta}
                    lyrics={node.metadata?.audioLyrics || ""}
                    maxChars={musicCaps?.lyricsMaxChars ?? 5000}
                    boundTextNode={effectiveMusicLyrics.boundNode}
                    availableTextNodes={connectedTextNodes}
                    theme={theme}
                    onLyricsChange={(val) => onConfigChange(node.id, { audioLyrics: val, audioLyricsNodeId: undefined })}
                    onBindTextNode={(textNodeId) => onConfigChange(node.id, { audioLyricsNodeId: textNodeId })}
                    onClearBoundTextNode={() => onConfigChange(node.id, { audioLyricsNodeId: undefined })}
                />
            ) : null}
            {!expanded && !isAudioTranslation && <PromptResizeHandle height={height} min={bounds.min} max={bounds.manualMax ?? bounds.max} onResize={onManualResize} onReset={onResetManualResize} />}
            <CanvasReferenceFeedback
                key={node.id}
                {...referenceCheck}
                onRetry={referenceCheck.retry}
                onLocate={(issue) => onReferenceActionChange({ type: "locate", token: issue.token, key: Date.now() })}
                onReplace={(issue) => onReferenceActionChange({ type: "replace", token: issue.token, key: Date.now() })}
                onLocateNode={onLocateReferenceNode}
                onRemoveInvalid={(tokens) => onUpdatePrompt(removeCanvasReferenceTokens(prompt, tokens))}
            />
            {mode === "image" && isMidjourneyImageModel(config.model) ? (
                <MidjourneyPromptNotice
                    unsupportedFlags={parseMidjourneyPrompt(prompt).unsupportedFlags}
                    theme={theme}
                    onClean={() => onUpdatePrompt(stripUnsupportedMidjourneyFlags(prompt))}
                />
            ) : null}
            <CanvasNodePromptWarnings
                config={config}
                currentModelCompatibilityError={hideMissingVideoDuplicateWarning ? "" : currentModelCompatibilityError}
                directCompatibilityMessage={Boolean(mode === "audio" && (audioNodeState?.bundle || audioNodeState?.musicMeta)) || isDirectKeyframeLimitMessage}
                livePreflightError={livePreflightError}
                persistedPreflightError={node.metadata?.generationPreflightError}
                needsRecoverySection={needsRecoverySection}
                theme={theme}
                onOpenGenerationHistory={onOpenGenerationHistory}
                onCreateGenerationReplacement={onCreateGenerationReplacement ? () => onCreateGenerationReplacement(node.id) : undefined}
                onSwitchToOmniReference={canSwitchToOmniReference ? () => onConfigChange(node.id, OMNI_REFERENCE_MODE_METADATA_PATCH) : undefined}
            />
        </>
    );
}
