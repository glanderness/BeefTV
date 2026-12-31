import { AnimatePresence } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import {
    ArrowLeft,
    AudioLines,
    BookmarkPlus,
    Check,
    ChevronRight,
    Clapperboard,
    Clipboard,
    Copy,
    Download,
    FolderOpen,
    FolderPlus,
    Image as ImageIcon,
    Info,
    Languages,
    Layers3,
    LayoutTemplate,
    MapPin,
    Maximize2,
    Mic,
    Music2,
    Package,
    Palette,
    PanelTop,
    Pencil,
    Play,
    Plus,
    Redo2,
    RotateCcw,
    Tags,
    Trash2,
    Undo2,
    Upload,
    UserRound,
} from "lucide-react";

import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { CanvasStoryboardBindSubmenu, type CanvasStoryboardMenuTarget } from "@/components/canvas/canvas-context-menu-storyboard";
import { useI18n } from "@/i18n";
import { ASSET_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { canvasMenuClass, canvasThemes } from "@/lib/canvas-theme";
import { hasCanvasImagePreviewMedia } from "@/lib/canvas/canvas-batch-preview";
import { canvasNodeAssetCategory } from "@/lib/canvas/canvas-node-asset";
import { isCanvasFolderNode, isFrameNode } from "@/lib/canvas/canvas-frame";
import { resolveAddNodeMenuCommands, type AddNodeMenuContext } from "@/lib/canvas/tool-registry";
import { entityCategoryLabel, entityCategoryShortLabel } from "@/lib/entity-card";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import type { EntityCategory } from "@/stores/asset-types";
import { cn } from "@/lib/utils";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeTypeId, type CanvasWorkspaceMode, type ContextMenuState, type Position } from "@/types/canvas";

type CanvasAssetCategory = NonNullable<NonNullable<CanvasNodeData["metadata"]>["assetCategory"]>;

const assetCategoryOptions: Array<{ value: CanvasAssetCategory; label: string }> = ASSET_CATEGORY_OPTIONS;

type CanvasNodeContextMenuProps = {
    menu: ContextMenuState;
    node?: CanvasNodeData | null;
    hasBatchPreview?: boolean;
    workspaceMode?: CanvasWorkspaceMode;
    isProjectLinked?: boolean;
    canUndo: boolean;
    canRedo: boolean;
    canPaste: boolean;
    selectedCount?: number;
    onClose: () => void;
    onAddNode: (type: CanvasNodeTypeId, position?: Position) => void;
    onAddFolder: () => void;
    onChooseStyle: () => void;
    onOpenDirector: (position: Position) => void;
    onUpload: () => void;
    onOpenAssets: () => void;
    onOpenGroupTemplates?: () => void;
    onOpenProjectCharacters: () => void;
    onOpenGenerationHistory: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onPaste: () => void;
    onCopyNode: () => void;
    onCreateGenerationCopy: () => void;
    onDuplicate: () => void;
    onResetNodeSize?: () => void;
    onDelete: () => void;
    onSaveAsset: () => void;
    onViewMedia: () => void;
    onNodeInfo?: () => void;
    onEditText: () => void;
    onOpenDrawing: () => void;
    onGenerateImage: () => void;
    onCopyContent: () => void;
    onCopyMediaUrl: () => void;
    onUploadToArkPrivateAsset: () => void;
    onSetAssetCategory?: (category: CanvasAssetCategory) => void;
    onToggleFrame: () => void;
    onRenameFrame?: () => void;
    onRunFrame?: () => void;
    onFitFrameToContents?: () => void;
    onSaveFrameAsTemplate?: () => void;
    onExportFrameTemplate?: () => void;
    onSendFrameVideosToTimeline?: () => void;
    frameRunnableCount?: number;
    frameReadyVideoCount?: number;
    onUnpackFolder?: () => void;
    onSpreadSelection?: () => void;
    onPackSelectionToFolder?: () => void;
    runnableSelectionCount?: number;
    onRunSelection?: () => void;
    onCopySelection?: () => void;
    onDeleteSelection?: () => void;
    downloadableSelectionCount?: number;
    onBatchDownloadSelection?: () => void;
    bindableAssetCount?: number;
    storyboardTargets?: CanvasStoryboardMenuTarget[];
    onBindAssetsToStoryboardShots?: (scriptNodeId: string, rowIds: string[]) => void;
    extractingAudio?: boolean;
    extractingAudioNode?: boolean;
    splittingVideoShots?: boolean;
    trimmingVideo?: boolean;
    onExtractAudio?: () => void;
    onExtractAudioNode?: () => void;
    onSplitVideoShots?: () => void;
    onStemSeparation?: () => void;
    onVideoDubbing?: () => void;
    onVideoTranslation?: () => void;
    onSendToTimeline?: () => void;
    onSaveAsEntityCard?: (category: EntityCategory) => void;
};

export function CanvasNodeContextMenu({
    menu,
    node,
    hasBatchPreview = false,
    workspaceMode = "professional",
    isProjectLinked = false,
    canUndo,
    canRedo,
    canPaste,
    selectedCount = 0,
    onClose,
    onAddNode,
    onAddFolder,
    onChooseStyle,
    onOpenDirector,
    onUpload,
    onOpenAssets,
    onOpenGroupTemplates,
    onOpenProjectCharacters,
    onOpenGenerationHistory,
    onUndo,
    onRedo,
    onPaste,
    onCopyNode,
    onCreateGenerationCopy,
    onDuplicate,
    onResetNodeSize,
    onDelete,
    onSaveAsset,
    onViewMedia,
    onNodeInfo,
    onEditText,
    onOpenDrawing,
    onGenerateImage,
    onCopyContent,
    onCopyMediaUrl,
    onUploadToArkPrivateAsset,
    onSetAssetCategory,
    onToggleFrame,
    onRenameFrame,
    onRunFrame,
    onFitFrameToContents,
    onSaveFrameAsTemplate,
    onExportFrameTemplate,
    onSendFrameVideosToTimeline,
    frameRunnableCount = 0,
    frameReadyVideoCount = 0,
    onUnpackFolder,
    onSpreadSelection,
    onPackSelectionToFolder,
    runnableSelectionCount = 0,
    onRunSelection,
    onCopySelection,
    onDeleteSelection,
    downloadableSelectionCount = 0,
    onBatchDownloadSelection,
    bindableAssetCount = 0,
    storyboardTargets = [],
    onBindAssetsToStoryboardShots,
    extractingAudio = false,
    extractingAudioNode = false,
    splittingVideoShots = false,
    trimmingVideo = false,
    onExtractAudio,
    onExtractAudioNode,
    onSplitVideoShots,
    onStemSeparation,
    onVideoDubbing,
    onVideoTranslation,
    onSendToTimeline,
    onSaveAsEntityCard,
}: CanvasNodeContextMenuProps) {
    const { l } = useI18n();
    const theme = canvasThemes[useActiveTheme()];
    const [addOpen, setAddOpen] = useState(false);
    const [categoryOpen, setCategoryOpen] = useState(false);
    const [entityCardOpen, setEntityCardOpen] = useState(false);
    const [storyboardOpen, setStoryboardOpen] = useState(false);

    useEffect(() => {
        const close = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-slot='popover'], [data-slot='popconfirm']")) return;
            onClose();
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (categoryOpen) setCategoryOpen(false);
            else if (entityCardOpen) setEntityCardOpen(false);
            else if (storyboardOpen) setStoryboardOpen(false);
            else onClose();
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", closeOnEscape);
        return () => {
            window.removeEventListener("pointerdown", close);
            window.removeEventListener("keydown", closeOnEscape);
        };
    }, [categoryOpen, entityCardOpen, onClose, storyboardOpen]);

    useEffect(() => {
        setAddOpen(menu.type === "canvas" && Boolean(menu.createOpen));
        setCategoryOpen(false);
        setEntityCardOpen(false);
        setStoryboardOpen(false);
    }, [menu]);

    const runAction = (action: () => void) => {
        action();
        onClose();
    };
    const nodeContent = typeof node?.metadata?.content === "string" ? node.metadata.content : "";
    const isImage = node?.type === CanvasNodeType.Image;
    const isText = node?.type === CanvasNodeType.Text;
    const isCharacterReference = Boolean(isText && node?.metadata?.workflowKind === "character" && node.metadata.characterAssetId);
    const isStyleBoard = Boolean(isText && node?.metadata?.workflowKind === "styleboard");
    const isDrawing = node?.type === CanvasNodeType.Drawing;
    const isVideo = node?.type === CanvasNodeType.Video;
    const isMedia = isImage || isVideo;
    const isAudio = node?.type === CanvasNodeType.Audio;
    const isFrame = isFrameNode(node);
    const isFolder = isCanvasFolderNode(node);
    const isLinkedAssetFolder = Boolean(node?.metadata?.folder?.assetFolderId);
    const containerLabel = isLinkedAssetFolder ? "文件夹" : "分组";
    const hasNodeContent = isText ? Boolean(nodeContent.trim()) : Boolean(nodeContent);
    const canSaveAsset = Boolean(node && !isCharacterReference && !isStyleBoard && (isText ? hasNodeContent : hasNodeContent && (isImage || isVideo || isAudio)));
    const canOpenPreview = Boolean(isImage ? (hasCanvasImagePreviewMedia(node) || hasBatchPreview) : isVideo && (hasNodeContent || node?.metadata?.storageKey));
    const hasVideoPayload = Boolean(isVideo && (nodeContent || node?.metadata?.storageKey));
    const canGenerateFromText = Boolean(isText && !isCharacterReference && !isStyleBoard && hasNodeContent);
    const canCopyMediaUrl = Boolean(isMedia && hasNodeContent);
    const assetCategory = node ? canvasNodeAssetCategory(node) : "other";
    const hasMultiSelection = selectedCount >= 2;
    const canBindToStoryboard = Boolean(bindableAssetCount > 0 && storyboardTargets.length > 0 && onBindAssetsToStoryboardShots);
    const storyboardMenuButton = canBindToStoryboard ? (
        <MenuButton
            icon={<Clapperboard className="size-4" />}
            label="关联至分镜镜头"
            detail={bindableAssetCount > 1 ? `批量关联 ${bindableAssetCount} 个素材` : undefined}
            chevron
            onClick={() => setStoryboardOpen(true)}
        />
    ) : null;
    const position = getContextMenuPosition(menu, hasMultiSelection);
    const pluginContextMenuEntries = usePluginSlot("canvas.contextMenu");
    const pluginContextTarget = menu.type === "canvas" ? "canvas" : hasMultiSelection ? "selection" : "node";
    const pluginContextMenuCtx = {
        target: pluginContextTarget as "canvas" | "node" | "selection",
        node: node ?? null,
        selectedNodeIds: node ? [node.id] : [],
        selectedNodes: node ? [node] : [],
        position: { x: menu.x, y: menu.y },
    };
    const visiblePluginMenuItems = pluginContextMenuEntries.filter((entry) => {
        const declaredTarget = entry.payload.target;
        if (declaredTarget && declaredTarget !== "both") {
            if (declaredTarget === "canvas" && menu.type !== "canvas") return false;
            if (declaredTarget === "node" && menu.type !== "node") return false;
        }
        const predicate = entry.payload.applicable ?? entry.payload.when;
        return predicate ? predicate(pluginContextMenuCtx) : true;
    });

    return (
        <>
            <SpotlightSurface
                spotlightColor={theme.toolbar.itemHover}
                data-canvas-context-menu
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
                className={cn(
                    canvasMenuClass(theme),
                    "fixed z-[var(--z-popover)] flex w-[224px] max-h-[calc(100vh-84px)] origin-top-left flex-col overflow-hidden",
                    menu.type === "canvas" && addOpen && "pointer-events-none invisible",
                )}
                style={{ left: position.left, top: position.top }}
                onContextMenu={(event) => event.preventDefault()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <div className="thin-scrollbar min-h-0 overflow-y-auto">
                    {storyboardOpen && canBindToStoryboard && onBindAssetsToStoryboardShots ? (
                        <CanvasStoryboardBindSubmenu
                            targets={storyboardTargets}
                            assetCount={bindableAssetCount}
                            onBack={() => setStoryboardOpen(false)}
                            onBindShots={(scriptNodeId, rowIds) => runAction(() => onBindAssetsToStoryboardShots(scriptNodeId, rowIds))}
                        />
                    ) : menu.type === "node" && isImage && entityCardOpen && onSaveAsEntityCard ? (
                        <>
                            <MenuHeader title="存为主体卡" description={node?.title || "图片节点"} onBack={() => setEntityCardOpen(false)} />
                            <MenuSection label="选择主体卡类型" />
                            <MenuButton icon={<UserRound />} label="存为角色卡" detail="人物外观、画风与音色跨镜头复用" onClick={() => runAction(() => onSaveAsEntityCard("character"))} />
                            <MenuButton icon={<MapPin />} label="存为场景卡" detail="固定场景空间、光影与氛围" onClick={() => runAction(() => onSaveAsEntityCard("environment"))} />
                            <MenuButton icon={<Package />} label="存为道具卡" detail="锁定关键道具材质、尺寸与用途" onClick={() => runAction(() => onSaveAsEntityCard("prop"))} />
                        </>
                    ) : menu.type === "node" && isMedia && categoryOpen && onSetAssetCategory ? (
                        <>
                            <MenuHeader title="资产分类" description={node?.title || nodeTypeLabel(node)} onBack={() => setCategoryOpen(false)} />
                            <MenuSection label="项目用途" />
                            {assetCategoryOptions.map((option) => (
                                <MenuButton key={option.value} icon={assetCategory === option.value ? <Check /> : <Tags />} label={option.label} active={assetCategory === option.value} onClick={() => runAction(() => onSetAssetCategory(option.value))} />
                            ))}
                        </>
                    ) : menu.type === "canvas" ? (
                        <>
                            <MenuHeader title={l("画布命令", "Canvas")} />
                            {hasMultiSelection ? (
                                <>
                                    {storyboardMenuButton}
                                    {runnableSelectionCount > 0 && onRunSelection ? (
                                        <MenuButton icon={<Play className="size-4" />} label={l(`运行选中 (${runnableSelectionCount})`, `Run Selected (${runnableSelectionCount})`)} detail={l("按连线顺序运行选中的生成节点", "Run selected nodes in pipeline order")} onClick={() => runAction(onRunSelection)} />
                                    ) : null}
                                    <MenuButton icon={<FolderPlus className="size-4" />} label={l("创建分组", "Group Selection")} detail={l("把选中节点打成一个可命名、可收起的分组", "Group selected nodes into a collapsible frame")} disabled={!onPackSelectionToFolder} onClick={() => onPackSelectionToFolder && runAction(onPackSelectionToFolder)} />
                                    <MenuButton icon={<LayoutTemplate className="size-4" />} label={l("自适应整理画布", "Tidy Layout")} detail={l("保持相对布局并加大边距", "Auto-space nodes cleanly")} disabled={!onSpreadSelection} onClick={() => onSpreadSelection && runAction(onSpreadSelection)} />
                                    <MenuButton icon={<Download className="size-4" />} label={downloadableSelectionCount ? l(`批量下载素材 (${downloadableSelectionCount})`, `Download Media (${downloadableSelectionCount})`) : l("批量下载素材", "Download Media")} disabled={!downloadableSelectionCount || !onBatchDownloadSelection} onClick={() => onBatchDownloadSelection && runAction(onBatchDownloadSelection)} />
                                    <MenuDivider />
                                </>
                            ) : null}
                            <MenuButton icon={<Plus className="size-4" />} label={l("添加节点", "Add Node")} chevron active={addOpen} onClick={() => setAddOpen((value) => !value)} />
                            <MenuButton icon={<Upload className="size-4" />} label={l("上传到这里", "Upload Here")} onClick={() => runAction(onUpload)} />
                            {!isProjectLinked ? <MenuButton icon={<FolderOpen className="size-4" />} label={l("从素材库插入", "Insert from Library")} onClick={() => runAction(onOpenAssets)} /> : null}
                            {onOpenGroupTemplates ? <MenuButton icon={<LayoutTemplate className="size-4" />} label={l("插入分组模板", "Insert Group Template")} detail={l("跨项目复用已保存的玩法分组", "Reuse saved node workflows")} onClick={() => runAction(onOpenGroupTemplates)} /> : null}
                            <MenuDivider />
                            <MenuSection label={l("历史与剪贴板", "Edit")} />
                            <MenuButton icon={<Undo2 className="size-4" />} label={l("撤销", "Undo")} shortcut="⌘Z" disabled={!canUndo} onClick={() => runAction(onUndo)} />
                            <MenuButton icon={<Redo2 className="size-4" />} label={l("重做", "Redo")} shortcut="⇧⌘Z" disabled={!canRedo} onClick={() => runAction(onRedo)} />
                            <MenuButton icon={<Clipboard className="size-4" />} label={l("粘贴", "Paste")} shortcut="⌘V" disabled={!canPaste} onClick={() => runAction(onPaste)} />
                        </>
                    ) : menu.type === "node" && hasMultiSelection ? (
                        <>
                            <MenuHeader title={l(`已选 ${selectedCount} 个节点`, `${selectedCount} nodes selected`)} />
                            <MenuSection label={l("选区", "Selection")} />
                            {storyboardMenuButton}
                            {runnableSelectionCount > 0 && onRunSelection ? (
                                <MenuButton icon={<Play />} label={l(`运行选中 (${runnableSelectionCount})`, `Run Selected (${runnableSelectionCount})`)} detail={l("按连线顺序运行选中的生成节点", "Run selected nodes in pipeline order")} onClick={() => runAction(onRunSelection)} />
                            ) : null}
                            <MenuButton icon={<FolderPlus />} label={l("创建分组", "Group Selection")} detail={l("把选中节点打成一个可命名、可收起的分组", "Group selected nodes into a collapsible frame")} disabled={!onPackSelectionToFolder} onClick={() => onPackSelectionToFolder && runAction(onPackSelectionToFolder)} />
                            <MenuButton icon={<LayoutTemplate />} label={l("自适应整理画布", "Tidy Layout")} detail={l("保持相对布局并加大边距", "Auto-space nodes cleanly")} disabled={!onSpreadSelection} onClick={() => onSpreadSelection && runAction(onSpreadSelection)} />
                            <MenuButton icon={<Download />} label={downloadableSelectionCount ? l(`批量下载素材 (${downloadableSelectionCount})`, `Download Media (${downloadableSelectionCount})`) : l("批量下载素材", "Download Media")} disabled={!downloadableSelectionCount || !onBatchDownloadSelection} onClick={() => onBatchDownloadSelection && runAction(onBatchDownloadSelection)} />
                            <MenuDivider />
                            <MenuButton icon={<Copy />} label={l(`复制 ${selectedCount} 个节点`, `Copy ${selectedCount} nodes`)} shortcut="⌘C" disabled={!onCopySelection} onClick={() => onCopySelection && runAction(onCopySelection)} />
                            <MenuButton icon={<Trash2 />} label={l(`删除 ${selectedCount} 个节点`, `Delete ${selectedCount} nodes`)} danger disabled={!onDeleteSelection} onClick={() => onDeleteSelection && runAction(onDeleteSelection)} />
                        </>
                    ) : menu.type === "node" ? (
                        <>
                            {isCharacterReference ? (() => {
                                const entityCat = node?.metadata?.entityCategory;
                                const entityShort = entityCategoryShortLabel(entityCat);
                                const entityIcon = entityCat === "environment" ? <MapPin /> : entityCat === "prop" ? <Package /> : <UserRound />;
                                return (
                                <>
                                    <MenuHeader title={entityCategoryLabel(entityCat)} description={node?.metadata?.characterName || node?.title} />
                                    <MenuSection label={`${entityShort}引用`} />
                                    <MenuButton icon={entityIcon} label={`查看${entityShort}详情`} onClick={() => runAction(onEditText)} />
                                    {storyboardMenuButton}
                                    <MenuDivider />
                                    <MenuSection label="节点" />
                                    <MenuButton icon={<Copy />} label={`复制${entityShort}引用`} shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                    <MenuButton icon={<Layers3 />} label="创建引用副本" shortcut="⌘D" onClick={() => runAction(onDuplicate)} />
                                    <MenuButton icon={<Trash2 />} label="删除节点" danger onClick={() => runAction(onDelete)} />
                                </>
                                );
                            })() : isStyleBoard ? (
                                <>
                                    <MenuHeader title={l("项目画风", "Project Style")} description={node?.title || l("项目画风", "Project Style")} />
                                    <MenuSection label={l("画风设置", "Style Settings")} />
                                    <MenuButton icon={<Palette />} label={l("切换 / 编辑画风", "Edit style")} onClick={() => runAction(onChooseStyle)} />
                                    <MenuDivider />
                                    <MenuButton icon={<Trash2 />} label={l("移除画风节点", "Remove style node")} danger onClick={() => runAction(onDelete)} />
                                </>
                            ) : isMedia ? (
                                <>
                                    {isImage ? (
                                        <>
                                            <MenuButton icon={<Maximize2 />} label="全景预览" disabled={!canOpenPreview} onClick={() => runAction(onViewMedia)} />
                                            <MenuButton
                                                icon={<Info />}
                                                label={(node?.metadata?.imageHistory?.length || 0) > 1 ? `生成信息与历史 (${node!.metadata!.imageHistory!.length})` : "生成信息"}
                                                disabled={!canOpenPreview && !(node?.metadata?.imageHistory?.length)}
                                                onClick={() => runAction(onViewMedia)}
                                            />
                                            {storyboardMenuButton}
                                            {onSendToTimeline ? (
                                                <MenuButton
                                                    icon={<Clapperboard />}
                                                    label="添加到剪辑"
                                                    detail="加入时间线轨道进行剪辑合成"
                                                    disabled={!hasNodeContent && !node?.metadata?.storageKey}
                                                    onClick={() => runAction(onSendToTimeline)}
                                                />
                                            ) : null}
                                            {onSaveAsEntityCard ? (
                                                <MenuButton
                                                    icon={<UserRound />}
                                                    label="存为主体卡"
                                                    detail="转为角色卡 / 场景卡 / 道具卡跨镜头复用"
                                                    chevron
                                                    disabled={!hasNodeContent && !node?.metadata?.storageKey}
                                                    onClick={() => setEntityCardOpen(true)}
                                                />
                                            ) : null}
                                            {onNodeInfo ? <MenuButton icon={<Tags />} label="节点信息与标签" onClick={() => runAction(onNodeInfo)} /> : null}
                                            {onSetAssetCategory ? <MenuButton icon={<Tags />} label="资产分类" chevron onClick={() => setCategoryOpen(true)} /> : null}
                                            {onResetNodeSize ? <MenuButton icon={<RotateCcw />} label="恢复默认尺寸" onClick={() => runAction(onResetNodeSize)} /> : null}
                                            <MenuButton icon={<Clipboard />} label="复制图片" disabled={!hasNodeContent && !node?.metadata?.storageKey} onClick={() => runAction(onCopyContent)} />
                                            <MenuButton icon={<Copy />} label="复制节点" shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                        </>
                                    ) : (
                                        <>
                                            <MenuButton icon={<Maximize2 />} label="全景预览" disabled={!canOpenPreview} onClick={() => runAction(onViewMedia)} />
                                            {onSendToTimeline ? (
                                                <MenuButton
                                                    icon={<Clapperboard />}
                                                    label="添加到剪辑"
                                                    detail="加入时间线轨道并自动同步字幕"
                                                    disabled={!hasVideoPayload}
                                                    onClick={() => runAction(onSendToTimeline)}
                                                />
                                            ) : null}
                                            {onExtractAudioNode ? (
                                                <MenuButton
                                                    icon={<Music2 />}
                                                    label={extractingAudioNode ? "正在提取音频" : "提取音频为节点"}
                                                    detail="仅保留声音，避免参考画面串脸"
                                                    disabled={!hasVideoPayload || extractingAudioNode || extractingAudio || splittingVideoShots || trimmingVideo}
                                                    onClick={() => runAction(onExtractAudioNode)}
                                                />
                                            ) : null}
                                            {workspaceMode !== "simple" && onExtractAudio ? (
                                                <MenuButton
                                                    icon={<AudioLines />}
                                                    label={extractingAudio ? "正在分离音视频" : "音视频分离"}
                                                    disabled={!hasVideoPayload || extractingAudio || extractingAudioNode || splittingVideoShots || trimmingVideo}
                                                    onClick={() => runAction(onExtractAudio)}
                                                />
                                            ) : null}
                                            {workspaceMode !== "simple" && onSplitVideoShots ? (
                                                <MenuButton
                                                    icon={<Clapperboard />}
                                                    label={splittingVideoShots ? "正在自动拆镜" : "自动拆镜"}
                                                    detail={isWebWorkspaceMode() ? "浏览器检测切点并由云端拆出子视频与分镜表" : "免费本地检测切点，一键拆出子视频、关键帧与分镜表"}
                                                    disabled={!hasVideoPayload || splittingVideoShots || extractingAudio || extractingAudioNode || trimmingVideo}
                                                    onClick={() => runAction(onSplitVideoShots)}
                                                />
                                            ) : null}
                                            {workspaceMode !== "simple" && onVideoDubbing ? (
                                                <MenuButton
                                                    icon={<Mic />}
                                                    label="视频配音"
                                                    detail="结合画面生成配音音轨"
                                                    disabled={!hasVideoPayload || trimmingVideo}
                                                    onClick={() => runAction(onVideoDubbing)}
                                                />
                                            ) : null}
                                            {workspaceMode !== "simple" && onVideoTranslation ? (
                                                <MenuButton
                                                    icon={<Languages />}
                                                    label="视频翻译"
                                                    detail="保留原音色并生成字幕"
                                                    disabled={!hasVideoPayload || trimmingVideo}
                                                    onClick={() => runAction(onVideoTranslation)}
                                                />
                                            ) : null}
                                            {workspaceMode !== "simple" && onStemSeparation ? (
                                                <MenuButton
                                                    icon={<AudioLines />}
                                                    label="人声分离"
                                                    detail="提取音轨并拆出人声/配乐/音效"
                                                    disabled={!hasVideoPayload || trimmingVideo}
                                                    onClick={() => runAction(onStemSeparation)}
                                                />
                                            ) : null}
                                            {storyboardMenuButton}
                                            {onSetAssetCategory ? <MenuButton icon={<Tags />} label="资产分类" chevron onClick={() => setCategoryOpen(true)} /> : null}
                                            {onResetNodeSize ? <MenuButton icon={<RotateCcw />} label="恢复默认尺寸" onClick={() => runAction(onResetNodeSize)} /> : null}
                                            <MenuButton icon={<Clipboard />} label="复制视频" disabled={!hasVideoPayload} onClick={() => runAction(onCopyContent)} />
                                            <MenuButton icon={<Copy />} label={l("复制节点", "Copy Node")} shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                        </>
                                    )}
                                    <MenuButton icon={<Trash2 />} label={l("删除节点", "Delete Node")} danger onClick={() => runAction(onDelete)} />
                                </>
                            ) : (
                                <>
                                    <MenuHeader title={node?.title || nodeTypeLabel(node)} />
                                    <MenuSection label="节点操作" />
                                    {isFrame ? (
                                        <>
                                            {!isLinkedAssetFolder && onRenameFrame ? (
                                                <MenuButton
                                                    icon={<Pencil />}
                                                    label="重命名"
                                                    onClick={() => runAction(onRenameFrame)}
                                                />
                                            ) : null}
                                            {!isLinkedAssetFolder && frameRunnableCount > 0 && onRunFrame ? (
                                                <MenuButton
                                                    icon={<Play />}
                                                    label={frameRunnableCount > 1 ? `运行分组 (${frameRunnableCount})` : "运行分组"}
                                                    detail="按连线顺序运行分组内的生成节点"
                                                    onClick={() => runAction(onRunFrame)}
                                                />
                                            ) : null}
                                            <MenuButton
                                                icon={isLinkedAssetFolder ? <FolderOpen /> : <PanelTop />}
                                                label={node?.metadata?.frame?.collapsed ? (isLinkedAssetFolder ? "打开文件夹" : "展开分组") : (isLinkedAssetFolder ? "收起文件夹" : "收起分组")}
                                                onClick={() => runAction(onToggleFrame)}
                                            />
                                            {!isLinkedAssetFolder && !node?.metadata?.frame?.collapsed && !node?.metadata?.locked && onFitFrameToContents ? (
                                                <MenuButton
                                                    icon={<Maximize2 />}
                                                    label="贴合内容"
                                                    detail="按当前内部节点收紧或撑开分组框"
                                                    onClick={() => runAction(onFitFrameToContents)}
                                                />
                                            ) : null}
                                            {!isLinkedAssetFolder && frameReadyVideoCount > 0 && onSendFrameVideosToTimeline ? (
                                                <MenuButton
                                                    icon={<Clapperboard />}
                                                    label={frameReadyVideoCount > 1 ? `将组内视频添加到剪辑 (${frameReadyVideoCount})` : "将组内视频添加到剪辑"}
                                                    detail="按画布顺序送入时间线轨道拼合成片"
                                                    onClick={() => runAction(onSendFrameVideosToTimeline)}
                                                />
                                            ) : null}
                                            {!isLinkedAssetFolder && onSaveFrameAsTemplate ? (
                                                <MenuButton
                                                    icon={<BookmarkPlus />}
                                                    label="存为分组模板"
                                                    detail="跨项目复用这套节点与连线"
                                                    onClick={() => runAction(onSaveFrameAsTemplate)}
                                                />
                                            ) : null}
                                            {!isLinkedAssetFolder && onExportFrameTemplate ? (
                                                <MenuButton
                                                    icon={<Download />}
                                                    label="导出分组分享"
                                                    detail="导出 .beeftv-group.json 给他人导入"
                                                    onClick={() => runAction(onExportFrameTemplate)}
                                                />
                                            ) : null}
                                            {!isLinkedAssetFolder && onUnpackFolder ? (
                                                <MenuButton
                                                    icon={<Layers3 />}
                                                    label="解散分组"
                                                    detail="保留内部节点并移除分组框"
                                                    onClick={() => runAction(onUnpackFolder)}
                                                />
                                            ) : null}
                                        </>
                                    ) : (
                                        <MenuButton icon={<FolderPlus />} label="保存到我的素材" disabled={!canSaveAsset} onClick={() => runAction(onSaveAsset)} />
                                    )}
                                    {isAudio && onSendToTimeline ? (
                                        <MenuButton
                                            icon={<Clapperboard />}
                                            label="添加到剪辑"
                                            detail="加入音频轨道参与多轨混音"
                                            disabled={!hasNodeContent && !node?.metadata?.storageKey}
                                            onClick={() => runAction(onSendToTimeline)}
                                        />
                                    ) : null}
                                    {isAudio && workspaceMode !== "simple" && onStemSeparation ? (
                                        <MenuButton
                                            icon={<AudioLines />}
                                            label="音频分轨"
                                            detail="拆分人声、音效与背景音乐"
                                            disabled={!hasNodeContent && !node?.metadata?.storageKey}
                                            onClick={() => runAction(onStemSeparation)}
                                        />
                                    ) : null}
                                    {isAudio || isDrawing ? storyboardMenuButton : null}
                                    {isText ? <MenuButton icon={<Maximize2 />} label="放大编辑" onClick={() => runAction(onEditText)} /> : null}
                                    {isDrawing ? <MenuButton icon={<Pencil />} label="打开绘图" onClick={() => runAction(onOpenDrawing)} /> : null}
                                    {isText ? <MenuButton icon={<ImageIcon />} label="用文本生图" disabled={!canGenerateFromText} onClick={() => runAction(onGenerateImage)} /> : null}
                                    {onResetNodeSize ? <MenuButton icon={<RotateCcw />} label="恢复默认尺寸" onClick={() => runAction(onResetNodeSize)} /> : null}
                                    <MenuDivider />
                                    <MenuSection label="副本与内容" />
                                            <MenuButton icon={<Copy />} label={isFrame ? `复制${containerLabel}及内容` : "复制节点"} shortcut="⌘C" onClick={() => runAction(onCopyNode)} />
                                    {isText ? <MenuButton icon={<Clipboard />} label="复制文本" disabled={!hasNodeContent} onClick={() => runAction(onCopyContent)} /> : null}
                                    <MenuButton icon={<Copy />} label={isFrame ? `创建${containerLabel}副本` : "创建参数变体"} shortcut="⌘D" onClick={() => runAction(onDuplicate)} />
                                    <MenuButton icon={<Clipboard />} label="粘贴" shortcut="⌘V" disabled={!canPaste} onClick={() => runAction(onPaste)} />
                                    <MenuButton icon={<Trash2 />} label={isFrame ? `删除${containerLabel}` : "删除节点"} danger onClick={() => runAction(onDelete)} />
                                </>
                            )}
                        </>
                    ) : (
                        <>
                            <MenuHeader title={l("连接", "Connection")} />
                            <MenuButton icon={<Trash2 className="size-4" />} label={l("删除连接", "Delete Connection")} danger onClick={() => runAction(onDelete)} />
                        </>
                    )}
                    {!categoryOpen && !storyboardOpen && visiblePluginMenuItems.length > 0 ? (
                        <>
                            <MenuDivider />
                            <MenuSection label="插件扩展" />
                            {visiblePluginMenuItems.map((entry) => (
                                <MenuButton
                                    key={entry.entryId}
                                    icon={entry.payload.icon ?? <Plus className="size-4" />}
                                    label={entry.payload.label}
                                    shortcut={entry.payload.shortcut}
                                    onClick={() => runAction(() => void entry.payload.onSelect(pluginContextMenuCtx))}
                                />
                            ))}
                        </>
                    ) : null}
                </div>
            </SpotlightSurface>

            <AnimatePresence>
                {menu.type === "canvas" && addOpen ? (
                    <AddNodeContextMenu
                        parentPosition={position}
                        createPosition={menu.position}
                        workspaceMode={workspaceMode}
                        isProjectLinked={isProjectLinked}
                        onAddNode={(type, position) => runAction(() => onAddNode(type, position))}
                        onAddFolder={() => runAction(onAddFolder)}
                        onChooseStyle={() => runAction(onChooseStyle)}
                        onOpenDirector={() => runAction(() => onOpenDirector(menu.position))}
                        onUpload={() => runAction(onUpload)}
                        onOpenAssets={() => runAction(onOpenAssets)}
                        onOpenProjectCharacters={() => runAction(onOpenProjectCharacters)}
                        onOpenGenerationHistory={() => runAction(onOpenGenerationHistory)}
                    />
                ) : null}
            </AnimatePresence>
        </>
    );
}

function AddNodeContextMenu({
    parentPosition,
    createPosition,
    workspaceMode,
    isProjectLinked,
    onAddNode,
    onAddFolder,
    onChooseStyle,
    onOpenDirector,
    onUpload,
    onOpenAssets,
    onOpenProjectCharacters,
    onOpenGenerationHistory,
}: {
    parentPosition: { left: number; top: number };
    createPosition: Position;
    workspaceMode: CanvasWorkspaceMode;
    isProjectLinked: boolean;
    onAddNode: (type: CanvasNodeTypeId, position?: Position) => void;
    onAddFolder: () => void;
    onChooseStyle: () => void;
    onOpenDirector: () => void;
    onUpload: () => void;
    onOpenAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenGenerationHistory: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const installations = usePluginStore((state) => state.installations);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const left = getSubmenuLeft(parentPosition.left);
    const createContext: AddNodeMenuContext = {
        workspaceMode,
        isProjectLinked,
        enabledPluginIds: new Set(installations.filter((item) => pluginStates[item.manifest.id]?.effectiveEnabled ?? item.enabled).map((item) => item.manifest.id)),
        handlers: {
            onAddText: () => onAddNode(CanvasNodeType.Text, createPosition),
            onAddImage: () => onAddNode(CanvasNodeType.Image, createPosition),
            onAddVideo: () => onAddNode(CanvasNodeType.Video, createPosition),
            onAddAudio: () => onAddNode(CanvasNodeType.Audio, createPosition),
            onAddScript: () => onAddNode(CanvasNodeType.Script, createPosition),
            onAddFolder,
            onAddDrawing: () => onAddNode(CanvasNodeType.Drawing, createPosition),
            onAddExtensionNode: (type) => onAddNode(type, createPosition),
            onAddWorkflow: () => onAddNode(CanvasNodeType.Config, createPosition),
            onChooseStyle,
            onOpenDirector,
            onUpload,
            onOpenMyAssets: onOpenAssets,
            onOpenProjectCharacters,
            onOpenGenerationHistory,
        },
    };
    const commands: CanvasCreateCommand[] = resolveAddNodeMenuCommands(createContext).map((command) => ({
        id: command.id,
        label: command.label,
        icon: command.icon,
        badge: command.badge,
        section: command.section,
        disabledReason: command.disabledReason,
        onClick: () => command.run(createContext),
    }));

    return (
        <SpotlightSurface
            spotlightColor={theme.toolbar.itemHover}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: aceternityMotion.duration.instant, ease: aceternityMotion.easing.enter }}
            className={`canvas-create-menu-surface ${canvasMenuClass(theme)} fixed z-[var(--z-popover)] w-[232px] origin-top overflow-hidden`}
            style={{ left: getListMenuLeft(parentPosition.left), top: getListMenuTop(parentPosition.top) }}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <CanvasCreateMenu commands={commands} layout="list" />
        </SpotlightSurface>
    );
}

function MenuHeader({ title, description, onBack }: { title: string; description?: string; onBack?: () => void }) {
    const theme = canvasThemes[useActiveTheme()];
    return (
        <div className="mb-0.5 flex items-start gap-1 px-1.5 py-1.5">
            {onBack ? (
                <button type="button" onClick={onBack} className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="返回媒体操作">
                    <ArrowLeft className="size-3.5" />
                </button>
            ) : null}
            <span className="min-w-0">
                <span className="block truncate text-xs font-semibold">{title}</span>
                {description && description !== title ? (
                    <span className="block truncate text-xs" style={{ color: theme.node.muted }}>
                        {description}
                    </span>
                ) : null}
            </span>
        </div>
    );
}

function MenuSection({ label }: { label: string }) {
    return <div className="px-2 pb-1 pt-1.5 text-[var(--fs-micro)] font-medium opacity-45">{label}</div>;
}

function MenuButton({
    icon,
    label,
    detail,
    shortcut,
    badge,
    chevron = false,
    active = false,
    disabled = false,
    danger = false,
    onClick,
}: {
    icon: ReactNode;
    label: string;
    detail?: string;
    shortcut?: string;
    badge?: string;
    chevron?: boolean;
    active?: boolean;
    disabled?: boolean;
    danger?: boolean;
    onClick?: () => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const color = danger ? theme.accent.danger : theme.node.text;
    return (
        <button
            type="button"
            className="canvas-menu-item app-menu-row flex w-full items-center gap-2 disabled:cursor-not-allowed disabled:opacity-35"
            style={{ color }}
            data-selected={active || undefined}
            disabled={disabled}
            onClick={onClick}
        >
            <span className="canvas-menu-item-icon grid size-4 shrink-0 place-items-center [&_svg]:size-4">
                {icon}
            </span>
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1">
                    <span className="truncate">{label}</span>
                    {badge ? (
                        <span className="rounded-full border px-1 py-0.5 text-[var(--fs-nano)] font-bold" style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border, color: theme.node.muted }}>
                            {badge}
                        </span>
                    ) : null}
                </span>
                {detail ? (
                    <span className="block truncate text-xs" style={{ color: theme.node.muted }}>
                        {detail}
                    </span>
                ) : null}
            </span>
            {shortcut ? <span className="shrink-0 text-[var(--fs-micro)] opacity-38">{shortcut}</span> : null}
            {chevron ? <ChevronRight className="size-3 shrink-0 opacity-45" /> : null}
        </button>
    );
}

function MenuDivider() {
    const theme = canvasThemes[useActiveTheme()];
    return <div className="mx-1.5 my-1 h-px" style={{ background: `linear-gradient(90deg, transparent, ${theme.toolbar.border}, transparent)` }} />;
}

function getContextMenuPosition(menu: ContextMenuState, hasMultiSelection = false) {
    if (typeof window === "undefined" || typeof document === "undefined") return { left: menu.x, top: menu.y };
    const width = 224;
    // Text/media node menus contain several action groups. Reserve enough
    // vertical space before clamping so the destructive action stays inside
    // the viewport instead of ending below the fold.
    const estimatedHeight = menu.type === "node" ? Math.min(hasMultiSelection ? 300 : 480, window.innerHeight - 72) : menu.type === "canvas" ? (hasMultiSelection ? 300 : 250) : 84;
    const agentPanel = document.querySelector<HTMLElement>(".canvas-assistant-sidebar");
    const agentLeft = agentPanel?.getBoundingClientRect().left;
    const rightEdge = typeof agentLeft === "number" && agentLeft > 0 ? Math.min(window.innerWidth - width - 12, agentLeft - width - 8) : window.innerWidth - width - 12;
    return {
        // LibTV keeps context menus clear of the docked Agent surface; when
        // the click lands in the panel's horizontal band, place the menu just
        // to its left instead of allowing the two overlays to overlap.
        left: clamp(menu.x, 12, Math.max(12, rightEdge)),
        top: clamp(menu.y, 68, Math.max(68, window.innerHeight - estimatedHeight - 12)),
    };
}

function getSubmenuLeft(parentLeft: number) {
    if (typeof window === "undefined") return parentLeft + 192;
    return parentLeft + 224 + 8 + 360 <= window.innerWidth - 12 ? parentLeft + 232 : Math.max(12, parentLeft - 368);
}

function getListMenuLeft(parentLeft: number) {
    if (typeof window === "undefined") return parentLeft;
    // LibTV keeps the compact palette close to the double-click anchor instead
    // of centering it over the hidden canvas context surface.
    return Math.min(Math.max(12, parentLeft - 44), Math.max(12, window.innerWidth - 244));
}

function getListMenuTop(parentTop: number) {
    if (typeof window === "undefined") return parentTop;
    return Math.min(Math.max(68, parentTop - 220), Math.max(68, window.innerHeight - 460));
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function nodeTypeLabel(node?: CanvasNodeData | null) {
    if (!node) return "节点";
    if (node.type === CanvasNodeType.Image) return "图片节点";
    if (node.type === CanvasNodeType.Text) return "文本节点";
    if (node.type === CanvasNodeType.Script) return "分镜脚本节点";
    if (node.type === CanvasNodeType.Skill) return "技能节点";
    if (node.type === CanvasNodeType.Video) return "视频节点";
    if (node.type === CanvasNodeType.Audio) return "音频节点";
    if (node.type === CanvasNodeType.Drawing) return "绘图节点";
    if (isFrameNode(node)) return node.type === CanvasNodeType.Workflow ? "工作流" : node.metadata?.folder?.assetFolderId ? "文件夹" : "分组";
    return "生成配置节点";
}
