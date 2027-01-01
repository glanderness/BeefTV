import { l, useI18n } from "@/i18n";
import { Popover } from "@/components/ui/base/popover";
import { Fragment, useState, type ComponentProps } from "react";
import { ArrowLeftRight, AtSign, FileText, ImageIcon, Link2, MapPin, Music2, Package, Pencil, Plus, SlidersHorizontal, UserRound, Video, VolumeX, X } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { Tooltip } from "@/components/ui/base/tooltip";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeMetadata } from "@/types/canvas";
import { canonicalizeCanvasSlotLabel, canvasResourceDisplayName, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { acceptsReferenceReplacementDrop, matchingReferenceReplacementFiles } from "@/lib/canvas/canvas-reference-replace";
import { imageSupportsTransparency } from "@/lib/media-transparency";
import { buildVideoFrameChangePatch, type VideoReferenceModeState } from "@/lib/canvas/video-reference-mode";
import { isProtectedResourceFileUrl } from "@/services/api/resources";
import { isMentionReferenceLocatable, mentionLocateModifierLabel, resolveInlineMentionChipAction } from "./canvas-mention-editable-dom";

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];
type ReferenceReorderActions = Pick<ComponentProps<"button">, "draggable" | "onDragStart" | "onDragEnd" | "onKeyDown">;

export const OMNI_REFERENCE_MODE_METADATA_PATCH: Partial<CanvasNodeMetadata> = {
    videoEditOperation: "reference_to_video",
    videoStartFrameNodeId: undefined,
    videoEndFrameNodeId: undefined,
    videoMiddleFrameNodeId: undefined,
    videoMiddleFrameTime: undefined,
};

export function VideoReferenceModeSwitch({
    state,
    theme,
    onChange,
    onSelectMode,
}: {
    state: VideoReferenceModeState;
    theme: CanvasTheme;
    onChange?: (patch: Partial<CanvasNodeMetadata>) => void;
    onSelectMode?: (mode: "frames" | "all") => void;
}) {
    useI18n();
    const framesActive = state.mode === "frames";
    const allActive = state.mode === "all";
    const applyMode = (nextMode: "frames" | "all") => {
        onSelectMode?.(nextMode);
        if (!onChange) return;
        if (nextMode === "all") {
            onChange(OMNI_REFERENCE_MODE_METADATA_PATCH);
            return;
        }
        onChange({
            videoEditOperation: "image_to_video",
            videoStartFrameNodeId: undefined,
            videoEndFrameNodeId: undefined,
        });
    };
    const framesButton = (
        <button
            type="button"
            aria-pressed={framesActive}
            aria-disabled={!state.canSelectFrames}
            aria-label={state.endFrameSupported ? l("首尾帧模式", "First/last frame mode") : l("首帧模式", "First frame mode")}
            data-canvas-no-drag
            className={`inline-flex h-5 items-center rounded-[var(--r-sm)] px-2 text-[length:var(--canvas-composer-ui-fs,var(--fs-tiny))] font-medium leading-[var(--canvas-composer-ui-lh,1)] transition-colors ${state.canSelectFrames ? "cursor-pointer" : "cursor-not-allowed opacity-45"}`}
            style={{
                background: framesActive ? theme.node.panel : "transparent",
                color: framesActive ? theme.node.text : theme.node.muted,
                boxShadow: framesActive ? "0 1px 2px rgba(0, 0, 0, 0.14)" : undefined,
            }}
            onClick={(event) => {
                event.stopPropagation();
                if (!state.canSelectFrames || framesActive) return;
                applyMode("frames");
            }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {state.endFrameSupported ? l("首尾帧", "Start/End") : l("首帧", "Start")}
        </button>
    );

    const allButton = (
        <button
            type="button"
            aria-pressed={allActive}
            aria-disabled={!state.canSelectAll}
            aria-label={l("全能参考模式", "Omni reference mode")}
            data-canvas-no-drag
            className={`inline-flex h-5 items-center rounded-[var(--r-sm)] px-2 text-[length:var(--canvas-composer-ui-fs,var(--fs-tiny))] font-medium leading-[var(--canvas-composer-ui-lh,1)] transition-colors ${state.canSelectAll ? "cursor-pointer" : "cursor-not-allowed opacity-45"}`}
            style={{
                background: allActive ? theme.node.panel : "transparent",
                color: allActive ? theme.node.text : theme.node.muted,
                boxShadow: allActive ? "0 1px 2px rgba(0, 0, 0, 0.14)" : undefined,
            }}
            onClick={(event) => {
                event.stopPropagation();
                if (!state.canSelectAll || (allActive && state.canSelectFrames)) return;
                applyMode("all");
            }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {l("全能参考", "Omni Ref")}
        </button>
    );

    // 仅当模型同时支持「全能参考」时才展示顶部模式切换器；
    // 纯首帧/首尾帧模型只展示缩略图帧角标，不渲染多余切换栏。
    if (!state.canSelectAll) return null;

    return (
        <div
            role="group"
            aria-label={l("视频参考模式", "Video reference mode")}
            data-canvas-no-drag
            data-canvas-no-zoom
            className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-[var(--r-md)] p-0.5"
            style={{ background: theme.toolbar.itemHover }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {allButton}
            {state.framesDisabledReason ? <Tooltip title={state.framesDisabledReason}>{framesButton}</Tooltip> : framesButton}
        </div>
    );
}

export function ReferenceToolsPopover({
    canAutoMention,
    autoLinkEnabled,
    onAutoMention,
    onAutoLinkEnabledChange,
    pickConnectActive = false,
    onTogglePickConnect,
    accent,
    compact,
    label = l("引用", "Ref"),
}: {
    canAutoMention: boolean;
    autoLinkEnabled: boolean;
    onAutoMention: () => void;
    onAutoLinkEnabledChange: (enabled: boolean) => void;
    pickConnectActive?: boolean;
    onTogglePickConnect?: () => void;
    accent: string;
    compact: boolean;
    label?: string;
}) {
    useI18n();
    const [open, setOpen] = useState(false);
    const picker = (
        <Popover
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement="topRight"
            rootClassName="canvas-reference-tools-popover"
            arrow={false}
            align={{ offset: [0, -8] }}
            styles={{ root: { width: "min(280px, calc(100vw - 24px))" }, container: { width: "100%" }, content: { width: "100%", padding: 10 } }}
            content={
                <div className="space-y-1.5">
                    <div>
                        <div className="text-sm font-medium leading-5">{l("智能引用", "Smart Ref")}</div>
                        <div className="mt-0.5 text-xs leading-4 text-black/50 dark:text-white/50">{l("输入素材序号或名称后按 Tab，可快速引用；按住 Option/Alt 点击节点或开启「点选连线」可快速连线并插入 @引用", "Type a media number or name and press Tab to reference quickly. Option/Alt-click a node or enable Pick Link to connect and insert @reference")}</div>
                    </div>
                    <div className="flex min-h-6 items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-sm"><Link2 className="size-3.5" />AutoLink</div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={autoLinkEnabled}
                            aria-label={autoLinkEnabled ? l("关闭 AutoLink", "Disable AutoLink") : l("开启 AutoLink", "Enable AutoLink")}
                            className="canvas-reference-autolink-switch relative inline-flex h-5 w-9 items-center rounded-full border transition-colors"
                            style={{ background: autoLinkEnabled ? `${accent}14` : "transparent", borderColor: autoLinkEnabled ? accent : "color-mix(in srgb, currentColor 22%, transparent)", color: accent }}
                            onClick={() => onAutoLinkEnabledChange(!autoLinkEnabled)}
                        >
                            <span className={`size-3.5 rounded-full shadow-sm transition-transform ${autoLinkEnabled ? "translate-x-[18px]" : "translate-x-0.5"}`} style={{ background: autoLinkEnabled ? accent : "currentColor" }} />
                        </button>
                    </div>
                    {onTogglePickConnect ? (
                        <button
                            type="button"
                            aria-pressed={pickConnectActive}
                            aria-label={pickConnectActive ? l("退出点选连线引用", "Exit pick link mode") : l("点选连线引用", "Pick link reference")}
                            className="canvas-reference-tools-pick-connect-button flex h-7 w-full items-center justify-center gap-1.5 rounded-md border px-2.5 text-sm transition-colors"
                            style={{ borderColor: accent, color: pickConnectActive ? "#fff" : accent, background: pickConnectActive ? accent : "transparent" }}
                            onClick={onTogglePickConnect}
                        >
                            <Link2 className="size-3.5" />
                            {pickConnectActive ? l("正在点选连线（按 Esc 退出）", "Picking link (press Esc to exit)") : l("点选连线引用", "Pick link reference")}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="canvas-reference-tools-mention-button flex h-7 w-full items-center justify-center gap-1.5 rounded-md border px-2.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-45"
                        style={{ borderColor: accent, color: accent, background: "transparent" }}
                        disabled={!canAutoMention}
                        onClick={onAutoMention}
                    >
                        <AtSign className="size-3.5" />{l("一键引用全文", "Auto-mention all")}
                    </button>
                </div>
            }
        >
            <button
                type="button"
                className={`canvas-node-composer-settings-trigger canvas-node-composer-reference-tools-trigger inline-flex shrink-0 items-center gap-1 ${compact ? "is-compact" : ""}`}
                aria-label={l("智能引用", "Smart Ref")}
                aria-expanded={open}
            >
                <SlidersHorizontal className="size-3.5" />
                {!compact ? <span>{label}</span> : null}
            </button>
        </Popover>
    );

    return (
        <Tooltip title={open ? null : l("智能引用", "Smart Ref")} trigger={["hover", "focus"]} delay={120}>
            <span className="inline-flex shrink-0">{picker}</span>
        </Tooltip>
    );
}

export function referenceShelfHeading(references: CanvasResourceReference[]) {
    const label = references.every((reference) => reference.kind === "image" || reference.kind === "character") ? l("参考图", "Refs") : l("参考素材", "Refs");
    return `${label} · ${references.length}`;
}

export function ConnectedReferenceShelf({
    targetNodeId,
    references,
    theme,
    onInsert,
    onLocateReferenceNode,
    onRemove,
    onReorder,
    onReplaceReference,
    onReplaceReferenceFiles,
    videoModeState,
    videoAudioOnlyNodeIds,
    videoMutedNodeIds,
    videoEditOperation,
    pickConnectActive = false,
    onTogglePickConnect,
    onVideoMetadataChange,
    audioLyricsNodeId,
    onAudioLyricsNodeChange,
}: {
    targetNodeId?: string;
    references: CanvasResourceReference[];
    theme: CanvasTheme;
    onInsert: (reference: CanvasResourceReference) => void;
    onLocateReferenceNode?: (nodeId: string) => void;
    onRemove?: (reference: CanvasResourceReference) => void;
    onReorder?: (orderedNodeIds: string[]) => void;
    onReplaceReference?: (oldReference: CanvasResourceReference, sourceNodeId: string) => void;
    onReplaceReferenceFiles?: (oldReference: CanvasResourceReference, files: File[]) => void;
    videoModeState?: VideoReferenceModeState;
    videoAudioOnlyNodeIds?: string[];
    videoMutedNodeIds?: string[];
    videoEditOperation?: string;
    pickConnectActive?: boolean;
    onTogglePickConnect?: () => void;
    onVideoMetadataChange?: (patch: Partial<CanvasNodeMetadata>) => void;
    audioLyricsNodeId?: string;
    onAudioLyricsNodeChange?: (nodeId: string | undefined) => void;
}) {
    useI18n();
    const activeReferences = references.filter((item) => item.active && item.kind !== "skill");
    const standardReferences = activeReferences.filter((item) => item.kind !== "character");
    const entityReferences = activeReferences.filter((item) => item.kind === "character");
    // Display order mirrors the actual request array: standard references first, then entity cards.
    const displayReferences = [...standardReferences, ...entityReferences];
    const hasEntityDivider = standardReferences.length > 0 && entityReferences.length > 0;
    const [draggedReferenceId, setDraggedReferenceId] = useState<string | null>(null);
    const [dropTargetReferenceId, setDropTargetReferenceId] = useState<string | null>(null);
    const isAddImagePromptMode = videoEditOperation === "replace_element" || videoEditOperation === "style_transfer";
    const imageReferences = standardReferences.filter((item) => item.kind === "image");
    const hasImageOrCharacterRef = activeReferences.some((item) => item.kind === "image" || item.kind === "character");
    const showAddRefSlot = Boolean(isAddImagePromptMode && onTogglePickConnect && !hasImageOrCharacterRef);
    if (!activeReferences.length && !showAddRefSlot) return null;
    const audioOnlyVideoSet = new Set(videoAudioOnlyNodeIds ?? []);
    const mutedVideoSet = new Set(videoMutedNodeIds ?? []);

    // 三态循环：音画（默认）-> 仅画面（去原声，防台词串音）-> 仅声音（去原画面人脸）-> 音画
    const cycleVideoReferenceMode = (nodeId: string) => {
        if (!onVideoMetadataChange) return;
        const nextAudioOnly = new Set(audioOnlyVideoSet);
        const nextMuted = new Set(mutedVideoSet);
        if (nextAudioOnly.has(nodeId)) {
            nextAudioOnly.delete(nodeId);
            nextMuted.delete(nodeId);
        } else if (nextMuted.has(nodeId)) {
            nextMuted.delete(nodeId);
            nextAudioOnly.add(nodeId);
        } else {
            nextAudioOnly.delete(nodeId);
            nextMuted.add(nodeId);
        }
        onVideoMetadataChange({
            videoAudioOnlyNodeIds: nextAudioOnly.size ? [...nextAudioOnly] : undefined,
            videoMutedNodeIds: nextMuted.size ? [...nextMuted] : undefined,
        });
    };

    const moveReference = (sourceId: string, targetId: string) => {
        if (!onReorder || sourceId === targetId) return;
        const sourceIndex = displayReferences.findIndex((reference) => reference.nodeId === sourceId);
        const targetIndex = displayReferences.findIndex((reference) => reference.nodeId === targetId);
        if (sourceIndex < 0 || targetIndex < 0) return;
        // Keep reordering inside the same group so standard images and entity cards stay partitioned.
        const sourceIsEntity = displayReferences[sourceIndex]!.kind === "character";
        const targetIsEntity = displayReferences[targetIndex]!.kind === "character";
        if (sourceIsEntity !== targetIsEntity) return;
        const ordered = [...displayReferences];
        const [moved] = ordered.splice(sourceIndex, 1);
        ordered.splice(targetIndex, 0, moved);
        const nextIds = ordered.map((reference) => reference.nodeId);
        onReorder(nextIds);
        if (videoModeState?.mode === "frames" && onVideoMetadataChange) {
            const nextImages = ordered.filter((item) => item.kind === "image");
            onVideoMetadataChange({
                videoEditOperation: "image_to_video",
                videoStartFrameNodeId: nextImages[0]?.nodeId,
                videoEndFrameNodeId: videoModeState.endFrameSupported && nextImages.length === 2 ? nextImages[1]?.nodeId : undefined,
            });
        }
    };

    const moveReferenceByOffset = (sourceId: string, offset: -1 | 1) => {
        const sourceIndex = displayReferences.findIndex((reference) => reference.nodeId === sourceId);
        const target = displayReferences[sourceIndex + offset];
        if (!target || (target.kind === "character") !== (displayReferences[sourceIndex]!.kind === "character")) return;
        moveReference(sourceId, target.nodeId);
    };

    const swapStartAndEndFrames = () => {
        if (!videoModeState || videoModeState.mode !== "frames" || imageReferences.length !== 2) return;
        const [first, second] = imageReferences;
        const nextStart = videoModeState.startFrameNodeId === first.nodeId ? second.nodeId : first.nodeId;
        const nextEnd = nextStart === first.nodeId ? second.nodeId : first.nodeId;
        if (onReorder) {
            const reordered = displayReferences.map((ref) => {
                if (ref.nodeId === first.nodeId) return second;
                if (ref.nodeId === second.nodeId) return first;
                return ref;
            });
            onReorder(reordered.map((ref) => ref.nodeId));
        }
        onVideoMetadataChange?.({
            videoEditOperation: "image_to_video",
            videoStartFrameNodeId: nextStart,
            videoEndFrameNodeId: videoModeState.endFrameSupported ? nextEnd : undefined,
        });
    };

    const clearFrameRole = (slot: "start" | "end") => {
        if (!videoModeState || !onVideoMetadataChange) return;
        onVideoMetadataChange(
            buildVideoFrameChangePatch({
                slot,
                nextNodeId: undefined,
                currentStartFrameNodeId: videoModeState.startFrameNodeId,
                currentEndFrameNodeId: videoModeState.endFrameNodeId,
                canSelectAll: videoModeState.canSelectAll,
                clearMiddleFrameOnUnset: true,
            }),
        );
    };

    const handleFrameBadgeClick = (reference: CanvasResourceReference) => {
        if (!videoModeState || !onVideoMetadataChange) return;
        const isStart = videoModeState.startFrameNodeId === reference.nodeId;
        const isEnd = videoModeState.endFrameNodeId === reference.nodeId;
        if (!isStart && !isEnd) {
            const targetSlot: "start" | "end" = videoModeState.startFrameNodeId && videoModeState.endFrameSupported ? "end" : "start";
            onVideoMetadataChange(
                buildVideoFrameChangePatch({
                    slot: targetSlot,
                    nextNodeId: reference.nodeId,
                    currentStartFrameNodeId: videoModeState.startFrameNodeId,
                    currentEndFrameNodeId: videoModeState.endFrameNodeId,
                    canSelectAll: videoModeState.canSelectAll,
                }),
            );
            return;
        }
        if (imageReferences.length === 2 && videoModeState.endFrameSupported && videoModeState.startFrameNodeId && videoModeState.endFrameNodeId) {
            swapStartAndEndFrames();
            return;
        }
        // 单图或仅剩尾帧时点击尾帧切回首帧；仅单图且模型声明支持单尾帧时，点击首帧直接切换为尾帧。
        if (isEnd && !videoModeState.startFrameNodeId) {
            onVideoMetadataChange(
                buildVideoFrameChangePatch({
                    slot: "start",
                    nextNodeId: reference.nodeId,
                    currentStartFrameNodeId: videoModeState.startFrameNodeId,
                    currentEndFrameNodeId: videoModeState.endFrameNodeId,
                    canSelectAll: videoModeState.canSelectAll,
                    clearMiddleFrameOnUnset: true,
                }),
            );
            return;
        }
        if (imageReferences.length === 1 && isStart && !videoModeState.endFrameNodeId && videoModeState.lastFrameOnlySupported) {
            onVideoMetadataChange(
                buildVideoFrameChangePatch({
                    slot: "end",
                    nextNodeId: reference.nodeId,
                    currentStartFrameNodeId: videoModeState.startFrameNodeId,
                    currentEndFrameNodeId: videoModeState.endFrameNodeId,
                    canSelectAll: videoModeState.canSelectAll,
                    clearMiddleFrameOnUnset: true,
                }),
            );
        }
    };

    const renderVideoRoleAction = (reference: CanvasResourceReference) => {
        if (reference.kind === "text" && onAudioLyricsNodeChange) {
            const isLyrics = audioLyricsNodeId === reference.nodeId;
            return (
                <Tooltip title={isLyrics ? l("当前作为歌曲新歌词传入（不混入风格描述）；点击解除", "Currently used as new song lyrics (separate from style prompt). Click to unlink") : l("将此文本节点作为新歌词传入（不混入风格描述）", "Use this text node as new lyrics (separate from style prompt)")}>
                    <button
                        type="button"
                        aria-pressed={isLyrics}
                        data-reference-text-lyrics={isLyrics ? "true" : "false"}
                        className="mr-1.5 inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 self-center rounded px-1.5 text-xs font-medium leading-none transition-colors hover:opacity-85"
                        style={
                            isLyrics
                                ? { background: theme.node.activeStroke, color: theme.canvas.background }
                                : {
                                      background: theme.node.panel,
                                      color: theme.node.muted,
                                      boxShadow: "inset 0 0 0 1px color-mix(in srgb, currentColor 24%, transparent)",
                                  }
                        }
                        onPointerDown={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            onAudioLyricsNodeChange(isLyrics ? undefined : reference.nodeId);
                        }}
                    >
                        <FileText className="size-2.5" aria-hidden="true" />
                        <span>{isLyrics ? l("已作歌词", "Lyrics") : l("用作歌词", "Use lyrics")}</span>
                    </button>
                </Tooltip>
            );
        }
        if (reference.kind === "video" && !reference.providerAsset && onVideoMetadataChange) {
            const isAudioOnly = audioOnlyVideoSet.has(reference.nodeId);
            const isVideoOnly = !isAudioOnly && mutedVideoSet.has(reference.nodeId);
            const refMode = isAudioOnly ? "audio-only" : isVideoOnly ? "video-only" : "av";
            const tooltipTitle = isAudioOnly
                ? l("已设为仅引用声音（生成时自动提取音轨，不带入原画面与人脸）；点击恢复音画引用", "Audio-only reference (extracts audio track without video frames or faces). Click to restore A/V")
                : isVideoOnly
                  ? l("已设为仅引用画面（生成时自动剥离原片音轨，保留运镜与动作、防原片台词串音）；点击切为「仅声音」", "Video-only reference (strips original audio before generating to prevent dialogue bleed). Click to switch to audio-only")
                  : l("当前同时引用画面与声音；点击切为「仅画面（去原声）」，防原片台词串入新视频", "Referencing both video and audio. Click to switch to video-only (mute source audio) to avoid dialogue bleed");
            const active = isAudioOnly || isVideoOnly;
            return (
                <Tooltip title={tooltipTitle}>
                    <button
                        type="button"
                        aria-pressed={active}
                        data-reference-video-mode={refMode}
                        data-reference-video-audio-only={isAudioOnly ? "true" : "false"}
                        data-reference-video-muted={isVideoOnly ? "true" : "false"}
                        className="mr-1.5 inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 self-center rounded px-1.5 text-[var(--fs-label)] font-medium leading-none transition-colors hover:opacity-85"
                        style={
                            active
                                ? { background: theme.node.activeStroke, color: theme.canvas.background }
                                : {
                                      background: theme.node.panel,
                                      color: theme.node.muted,
                                      boxShadow: "inset 0 0 0 1px color-mix(in srgb, currentColor 24%, transparent)",
                                  }
                        }
                        onPointerDown={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            cycleVideoReferenceMode(reference.nodeId);
                        }}
                    >
                        {isVideoOnly ? <VolumeX className="size-2.5" aria-hidden="true" /> : <Music2 className="size-2.5" aria-hidden="true" />}
                        <span>{isAudioOnly ? l("仅声音", "Audio only") : isVideoOnly ? l("仅画面", "Video only") : l("音画", "A/V")}</span>
                    </button>
                </Tooltip>
            );
        }
        if (!videoModeState) return null;
        if (videoModeState.mode === "frames") {
            if (reference.kind !== "image") return null;
            const isStart = videoModeState.startFrameNodeId === reference.nodeId;
            const isEnd = videoModeState.endFrameNodeId === reference.nodeId;
            const assignAsEnd = !isStart && !isEnd && Boolean(videoModeState.startFrameNodeId) && videoModeState.endFrameSupported;
            const badgeLabel = isStart ? l("首帧", "Start") : isEnd ? l("尾帧", "End") : assignAsEnd ? l("设为尾帧", "Set End") : l("设为首帧", "Set Start");
            const bothAssigned = Boolean(videoModeState.startFrameNodeId && videoModeState.endFrameNodeId);
            const canToggleSingleStartToEnd = Boolean(imageReferences.length === 1 && isStart && !videoModeState.endFrameNodeId && videoModeState.lastFrameOnlySupported);
            const interactive = Boolean(
                onVideoMetadataChange
                && (
                    (!isStart && !isEnd)
                    || (imageReferences.length === 2 && videoModeState.endFrameSupported && bothAssigned)
                    || (isEnd && !videoModeState.startFrameNodeId)
                    || canToggleSingleStartToEnd
                ),
            );
            const canClearRole = Boolean(
                onVideoMetadataChange
                && (
                    (isEnd && (videoModeState.canSelectAll || Boolean(videoModeState.startFrameNodeId)))
                    || (isStart && (videoModeState.canSelectAll || Boolean(videoModeState.endFrameNodeId)))
                ),
            );
            const clearTooltip = isEnd
                ? (videoModeState.startFrameNodeId
                    ? l("取消尾帧（仅保留首帧）", "Remove end frame (keep start frame)")
                    : l("取消尾帧（切换为全能参考）", "Remove end frame (switch to Omni Reference)"))
                : videoModeState.endFrameNodeId
                  ? (videoModeState.lastFrameOnlySupported ? l("取消首帧（仅保留尾帧）", "Remove start frame (keep end frame)") : l("取消首帧", "Remove start frame"))
                  : l("取消首帧（切换为全能参考）", "Remove start frame (switch to Omni Reference)");
            const tooltipText =
                !isStart && !isEnd
                    ? (assignAsEnd ? l("点击设为尾帧", "Click to set as end frame") : l("点击设为首帧", "Click to set as start frame"))
                    : imageReferences.length === 2 && videoModeState.endFrameSupported && bothAssigned
                      ? l(`当前为${badgeLabel}（点击互换首尾帧）`, `${badgeLabel} frame (click to swap start/end)`)
                      : isEnd && !videoModeState.startFrameNodeId
                        ? (videoModeState.lastFrameOnlySupported ? l("当前为尾帧（点击切换为首帧）", "End frame (click to switch to start)") : l("当前为尾帧（点击恢复为首帧）", "End frame (click to reset to start)"))
                        : canToggleSingleStartToEnd
                          ? l("当前为首帧（点击切换为尾帧）", "Start frame (click to switch to end)")
                          : l(`当前作为视频${badgeLabel}`, `Used as video ${badgeLabel.toLowerCase()} frame`);
            return (
                <span className="mr-1.5 inline-flex shrink-0 items-center gap-0.5 self-center">
                    <Tooltip title={tooltipText}>
                        <button
                            type="button"
                            aria-pressed={isStart || isEnd}
                            data-reference-frame-role={isStart ? "first_frame" : isEnd ? "last_frame" : "none"}
                            className={`inline-flex h-5 shrink-0 items-center self-center rounded px-1.5 text-[var(--fs-micro)] font-medium leading-none transition-colors ${interactive ? "cursor-pointer hover:opacity-85" : "cursor-default"}`}
                            style={
                                isStart
                                    ? { background: theme.node.activeStroke, color: theme.canvas.background }
                                    : isEnd
                                      ? {
                                            background: theme.toolbar.activeBg,
                                            color: theme.node.text,
                                            boxShadow: `inset 0 0 0 1px ${theme.node.activeStroke}`,
                                        }
                                      : {
                                            background: theme.node.panel,
                                            color: theme.node.muted,
                                            boxShadow: "inset 0 0 0 1px color-mix(in srgb, currentColor 24%, transparent)",
                                        }
                            }
                            onPointerDown={(event) => event.stopPropagation()}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (interactive) handleFrameBadgeClick(reference);
                            }}
                        >
                            {badgeLabel}
                        </button>
                    </Tooltip>
                    {canClearRole ? (
                        <Tooltip title={clearTooltip}>
                            <button
                                type="button"
                                aria-label={isEnd ? l("取消尾帧", "Remove end frame") : l("取消首帧", "Remove start frame")}
                                data-reference-frame-clear={isEnd ? "last_frame" : "first_frame"}
                                data-canvas-no-drag
                                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity hover:opacity-85"
                                style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}
                                onPointerDown={(event) => event.stopPropagation()}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    clearFrameRole(isEnd ? "end" : "start");
                                }}
                            >
                                <X className="size-2.5" aria-hidden="true" />
                            </button>
                        </Tooltip>
                    ) : null}
                </span>
            );
        }

        return null;
    };

    return (
        <>
            <div className="canvas-node-composer-references" role="group" aria-label={l("已连接素材", "Connected references")}>
                <div className="canvas-node-composer-references-track thin-scrollbar">
                    {displayReferences.map((reference, index) => {
                        const displayName = canvasResourceDisplayName(reference);
                        const isDropTarget = dropTargetReferenceId === reference.id;
                        const showDividerBefore = hasEntityDivider && index === standardReferences.length;
                        const showSwapAfter =
                            videoModeState?.mode === "frames" &&
                            videoModeState.endFrameSupported &&
                            imageReferences.length === 2 &&
                            Boolean(videoModeState.startFrameNodeId && videoModeState.endFrameNodeId) &&
                            reference.nodeId === imageReferences[0]?.nodeId;
                        const reorderActions: ReferenceReorderActions | undefined = onReorder ? {
                            draggable: true,
                            onDragStart: (event) => {
                                setDraggedReferenceId(reference.nodeId);
                                event.dataTransfer.effectAllowed = "move";
                                event.dataTransfer.setData("text/plain", reference.nodeId);
                            },
                            onDragEnd: () => setDraggedReferenceId(null),
                            onKeyDown: (event) => {
                                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                                event.preventDefault();
                                event.stopPropagation();
                                moveReferenceByOffset(reference.nodeId, event.key === "ArrowLeft" ? -1 : 1);
                            },
                        } : undefined;
                        const removeButton = onRemove ? (
                            <button
                                type="button"
                                className="canvas-node-reference-remove"
                                title={l("移除参考并删除连接", "Remove reference and disconnect")}
                                aria-label={l(`移除参考 ${displayName}`, `Remove reference ${displayName}`)}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onRemove(reference);
                                }}
                                onPointerDown={(event) => event.stopPropagation()}
                            >
                                <X className="size-3" />
                            </button>
                        ) : null;
                        return (
                            <Fragment key={reference.id}>
                                {showDividerBefore ? (
                                    <span
                                        className="canvas-node-reference-divider"
                                        role="separator"
                                        aria-orientation="vertical"
                                        aria-label={l("主体参考卡分区", "Entity reference cards")}
                                        data-reference-entity-divider="true"
                                        style={{ background: theme.node.stroke }}
                                    />
                                ) : null}
                                <span
                                    className="canvas-node-reference-chip"
                                    data-reference-chip="true"
                                    data-reference-id={reference.id}
                                    data-reference-node-id={reference.nodeId}
                                    data-reference-label={reference.label}
                                    data-reference-title={reference.title || reference.label}
                                    data-target-node-id={targetNodeId}
                                    data-dragging={draggedReferenceId === reference.nodeId || undefined}
                                    data-drop-target={isDropTarget ? "true" : undefined}
                                    style={{
                                        boxShadow: isDropTarget ? "0 0 0 2px #3b82f6, 0 0 16px rgba(59, 130, 246, 0.45)" : undefined,
                                    }}
                                    onDragOver={(event) => {
                                        if (draggedReferenceId) {
                                            if (!onReorder) return;
                                            const draggedRef = displayReferences.find((item) => item.nodeId === draggedReferenceId);
                                            if ((draggedRef?.kind === "character") !== (reference.kind === "character")) return;
                                            event.preventDefault();
                                            event.dataTransfer.dropEffect = "move";
                                            return;
                                        }
                                        const hasImageNode = event.dataTransfer.types.includes("application/x-canvas-image-node-id");
                                        const hasFiles = Boolean(onReplaceReferenceFiles)
                                            && event.dataTransfer.types.includes("Files")
                                            && acceptsReferenceReplacementDrop(reference.kind, event.dataTransfer);
                                        if (hasImageNode || hasFiles) {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            event.dataTransfer.dropEffect = "copy";
                                            if (dropTargetReferenceId !== reference.id) {
                                                setDropTargetReferenceId(reference.id);
                                            }
                                        }
                                    }}
                                    onDragLeave={(event) => {
                                        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                                            if (dropTargetReferenceId === reference.id) {
                                                setDropTargetReferenceId(null);
                                            }
                                        }
                                    }}
                                    onDrop={(event) => {
                                        if (dropTargetReferenceId === reference.id) {
                                            setDropTargetReferenceId(null);
                                        }
                                        if (draggedReferenceId) {
                                            event.preventDefault();
                                            const sourceId = draggedReferenceId || event.dataTransfer.getData("text/plain");
                                            setDraggedReferenceId(null);
                                            moveReference(sourceId, reference.nodeId);
                                            return;
                                        }
                                        const sourceNodeId = event.dataTransfer.getData("application/x-canvas-image-node-id");
                                        if (sourceNodeId && sourceNodeId !== reference.nodeId && onReplaceReference) {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            onReplaceReference(reference, sourceNodeId);
                                            return;
                                        }
                                        const files = matchingReferenceReplacementFiles(reference.kind, Array.from(event.dataTransfer.files));
                                        if (files.length && onReplaceReferenceFiles) {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            onReplaceReferenceFiles(reference, files);
                                            return;
                                        }
                                    }}
                                >
                                    <span className="canvas-node-reference-tile">
                                        <ReferenceTileInsert
                                            reference={reference}
                                            theme={theme}
                                            order={index + 1}
                                            hasStandardImages={standardReferences.some((item) => item.kind === "image")}
                                            previewEnabled={!draggedReferenceId}
                                            reorderActions={reorderActions}
                                            onInsert={onInsert}
                                            onLocateReferenceNode={onLocateReferenceNode}
                                        />
                                        {removeButton}
                                    </span>
                                    {renderVideoRoleAction(reference)}
                                </span>
                                {showSwapAfter ? (
                                    <Tooltip title={l("互换首尾帧", "Swap start/end frames")}>
                                        <button
                                            type="button"
                                            aria-label={l("互换首尾帧", "Swap start/end frames")}
                                            data-canvas-no-drag
                                            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center self-center rounded-full transition-colors hover:opacity-85"
                                            style={{
                                                background: theme.toolbar.itemHover,
                                                color: theme.node.text,
                                                boxShadow: `inset 0 0 0 1px ${theme.node.stroke}`,
                                            }}
                                            onPointerDown={(event) => event.stopPropagation()}
                                            onMouseDown={(event) => event.stopPropagation()}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                swapStartAndEndFrames();
                                            }}
                                        >
                                            <ArrowLeftRight className="size-3" />
                                        </button>
                                    </Tooltip>
                                ) : null}
                            </Fragment>
                        );
                    })}
                    {showAddRefSlot ? (
                        <button
                            type="button"
                            aria-pressed={pickConnectActive}
                            data-reference-add-slot="true"
                            data-canvas-no-drag
                            className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-[var(--r-md)] border border-dashed px-2.5 text-xs font-medium transition-opacity hover:opacity-90"
                            style={{
                                borderColor: pickConnectActive ? theme.accent.primary : theme.node.stroke,
                                background: pickConnectActive ? theme.accent.primarySoft : "transparent",
                                color: pickConnectActive ? theme.accent.primary : theme.node.muted,
                            }}
                            onPointerDown={(event) => event.stopPropagation()}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onTogglePickConnect?.();
                            }}
                        >
                            <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>
                                {pickConnectActive
                                    ? l("点击画布图片完成连线", "Click a canvas image to link")
                                    : videoEditOperation === "style_transfer"
                                      ? l("添加风格参考图", "Add style reference")
                                      : l("添加替换主体图", "Add replacement subject")}
                            </span>
                        </button>
                    ) : null}
                </div>
            </div>
        </>
    );
}

function ReferenceTileInsert({ reference, theme, order, hasStandardImages, previewEnabled, reorderActions, onInsert, onLocateReferenceNode }: {
    reference: CanvasResourceReference;
    theme: CanvasTheme;
    order: number;
    hasStandardImages: boolean;
    previewEnabled: boolean;
    reorderActions?: ReferenceReorderActions;
    onInsert: (reference: CanvasResourceReference) => void;
    onLocateReferenceNode?: (nodeId: string) => void;
}) {
    useI18n();
    const [open, setOpen] = useState(false);
    const displayName = canvasResourceDisplayName(reference);
    const slot = canonicalizeCanvasSlotLabel(reference.label);
    const numPart = slot?.match(/\d+$/u)?.[0] ?? String(order);
    const isEntity = reference.kind === "character";
    const entityKindLabel = reference.category === "environment" ? l("场景卡", "Scene card") : reference.category === "prop" ? l("道具卡", "Prop card") : l("角色卡", "Character card");
    const EntityIcon = reference.category === "environment" ? MapPin : reference.category === "prop" ? Package : UserRound;
    const repCount = isEntity && reference.representationCount && reference.representationCount > 1 ? reference.representationCount : 0;
    const canLocate = isMentionReferenceLocatable(reference, Boolean(onLocateReferenceNode));
    const locateHint = canLocate ? l(` · ${mentionLocateModifierLabel()}+点击定位`, ` · ${mentionLocateModifierLabel()}+click to locate`) : "";
    const hoverCaption = isEntity
        ? `${displayName} · ${entityKindLabel}${repCount ? l(`（${repCount} 张图）`, ` (${repCount} images)`) : ""}${hasStandardImages ? l(" · 追加在普通图后，不占普通图编号", " · Appended after standard images") : l(` · 点击插入 @${displayName}`, ` · Click to insert @${displayName}`)}${locateHint}`
        : `${displayName}${slot && slot !== displayName ? ` · ${slot}` : ""}${locateHint}`;
    const previewStorageKey = reference.kind === "video" ? reference.previewStorageKey : reference.drawingId ? undefined : reference.storageKey;
    const hasPreview = (reference.kind === "image" || reference.kind === "video" || reference.kind === "character") &&
        Boolean(reference.previewUrl || previewStorageKey);
    const insertLabel = l(`插入 @${displayName}${slot && slot !== displayName ? `（${slot}）` : ""}`, `Insert @${displayName}${slot && slot !== displayName ? ` (${slot})` : ""}`);
    const button = (
        <button
            {...reorderActions}
            type="button"
            className="canvas-node-reference-insert"
            aria-label={insertLabel}
            aria-description={reorderActions ? l("可拖动或使用左右方向键调整顺序", "Drag or use Left/Right arrow keys to reorder") : undefined}
            title={hasPreview ? undefined : `${insertLabel}${locateHint}`}
            style={{ outlineColor: theme.node.activeStroke }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => {
                const shouldLocate = resolveInlineMentionChipAction(reference, "click", {
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    button: event.button,
                    canLocate,
                }) === "locate";
                if (!reorderActions || shouldLocate) {
                    event.preventDefault();
                }
                event.stopPropagation();
            }}
            onClick={(event) => {
                event.stopPropagation();
                setOpen(false);
                if (reference.nodeId && resolveInlineMentionChipAction(reference, "click", {
                    metaKey: event.metaKey,
                    ctrlKey: event.ctrlKey,
                    altKey: event.altKey,
                    button: event.button,
                    canLocate,
                }) === "locate") {
                    event.preventDefault();
                    onLocateReferenceNode?.(reference.nodeId);
                    return;
                }
                onInsert(reference);
            }}
            onKeyDown={(event) => {
                if (event.key === "Escape" && open) {
                    event.stopPropagation();
                    setOpen(false);
                } else {
                    reorderActions?.onKeyDown?.(event);
                }
            }}
        >
            <ReferenceThumbnail reference={reference} />
            <span
                className={`canvas-node-reference-order${isEntity ? " is-entity" : ""}`}
                aria-hidden
                data-reference-slot-label={displayName !== slot ? slot ?? undefined : undefined}
            >
                {isEntity ? <EntityIcon className="size-2.5" strokeWidth={2.25} aria-hidden="true" /> : numPart}
            </span>
            {repCount ? (
                <span className="canvas-node-reference-count" aria-hidden>{l(`${repCount}图`, `${repCount}`)}</span>
            ) : null}
        </button>
    );
    if (!hasPreview) return button;

    return (
        <Popover
            open={open && previewEnabled}
            onOpenChange={(next) => setOpen(next && previewEnabled)}
            trigger={["hover", "focus"]}
            mouseEnterDelay={0.18}
            mouseLeaveDelay={0}
            placement="top"
            arrow={false}
            destroyOnHidden
            styles={{ root: { pointerEvents: "none" }, content: { padding: 6 } }}
            content={(
                <div>
                    <CachedResourceImage
                        eager
                        src={reference.previewUrl}
                        storageKey={previewStorageKey}
                        previewSize={512}
                        alt={displayName}
                        className={`canvas-node-reference-hover-image ${reference.kind === "image" && (reference.transparentCapable ?? imageSupportsTransparency({ url: reference.previewUrl })) ? "media-alpha-checker" : ""}`}
                        fallback={<span className="px-2 py-1 text-xs text-foreground/65">{l("预览暂不可用", "Preview unavailable")}</span>}
                        loadingFallback={<span className="px-2 py-1 text-xs text-foreground/65">{l("正在加载预览", "Loading preview…")}</span>}
                    />
                    <div className="canvas-node-reference-hover-caption">{hoverCaption}</div>
                </div>
            )}
        >
            {button}
        </Popover>
    );
}

function ReferenceThumbnail({ reference }: { reference: CanvasResourceReference }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const previewUrl = reference.previewUrl && !isProtectedResourceFileUrl(reference.previewUrl) && reference.previewUrl !== failedUrl ? reference.previewUrl : "";
    const showAlphaChecker = reference.kind === "image" && (reference.transparentCapable ?? imageSupportsTransparency({ url: previewUrl }));
    if (reference.kind === "image" && previewUrl) return <img src={previewUrl} alt="" draggable={false} className={`size-full object-cover ${showAlphaChecker ? "media-alpha-checker media-alpha-checker-sm" : ""}`} onError={() => setFailedUrl(previewUrl)} />;
    if (reference.kind === "video" && previewUrl) return <img src={previewUrl} alt="" className="size-full bg-black object-cover" loading="lazy" decoding="async" onError={() => setFailedUrl(previewUrl)} />;
    if (reference.kind === "character" && previewUrl) return <img src={previewUrl} alt="" className="size-full bg-black/5 object-contain" onError={() => setFailedUrl(previewUrl)} />;

    const entityIcon = reference.category === "environment" ? MapPin : reference.category === "prop" ? Package : UserRound;
    const Icon = reference.sourceType === CanvasNodeType.Drawing ? Pencil : reference.kind === "character" ? entityIcon : reference.kind === "audio" ? Music2 : reference.kind === "video" ? Video : reference.kind === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-full place-items-center bg-black/10 text-current dark:bg-white/10">
            <Icon className="size-3.5 opacity-75" />
        </span>
    );
}
