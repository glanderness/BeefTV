import { QueryClientContext } from "@tanstack/react-query";
import { lazy, Suspense, useContext, useEffect, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { usePersonalAssetLibrary } from "@/hooks/use-personal-asset-library";
import { buildEntityCardDraftFromNode, entityAssetToInsertPayload, getLiveEntityCardsSnapshot, publishLiveEntityCards, refreshCanvasEntityReferenceNodes } from "@/lib/entity-card";
import { buildCanvasCharacterPayloadNode } from "./canvas-upload-asset-payload";
import { normalizeDirectorStageSpec } from "@/lib/director-v2/compiler";
import { useDirectorInStageRender } from "@/components/canvas/director-v2/use-director-in-stage-render";
import type { DirectorImageOption } from "@/components/canvas/director-v2/director-v2-workbench";
import type { MediaRegionQuotePayload } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import type { AssetPickerMediaKind } from "@/components/assets/asset-library-picker-modal";
import { useAssetStore } from "@/stores/use-asset-store";
import { syncNodeSubtitlesToTimeline } from "@/lib/timeline/timeline-build";
import { applyTimelineSubtitleStyleToNodeStyle } from "@/lib/timeline/timeline-subtitle-presets";
import { parseStyleProfile } from "@/lib/canvas/style-profile";
import { CanvasNodeType } from "@/types/canvas";
import type { useCanvasDocumentState } from "./use-canvas-document-state";
import type { useCanvasProjectDialogs } from "./use-canvas-project-dialogs";
import type { useCanvasRenderModel } from "./use-canvas-render-model";
import type { useCanvasGenerationOrchestration } from "./use-canvas-generation-orchestration";
import type { useCanvasNodeEditor } from "./use-canvas-node-editor";
import type { useCanvasMediaTools } from "./use-canvas-media-tools";
import type { useCanvasDirector } from "./use-canvas-director";
import type { useCanvasStyleWorkflow } from "./use-canvas-style-workflow";

import type { InsertAssetPayload } from "@/lib/canvas/asset-insert-payload";
import type { uploadImage } from "@/services/image-storage";
import { CanvasNodeInfoModal } from "@/components/canvas/canvas-node-toolbar";
import { CanvasScriptEditor } from "@/components/canvas/canvas-script-editor";
import type { CanvasImageUpscaleParams } from "@/components/canvas/canvas-node-upscale-dialog";
import type { CanvasVideoFrameParams } from "@/components/canvas/canvas-video-frame-dialog";
import type { PanoramaGenerateConfig } from "@/components/canvas/canvas-panorama-config-modal";
import { WorkspaceState } from "@/components/layout/workspace-state";
import type { CanvasDrawingEngine } from "@/lib/canvas/canvas-drawing-engine";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { ProjectDetail } from "@/services/api/projects";
import type { AiConfig } from "@/stores/use-config-store";
import { type CanvasNodeData, type CanvasNodeMetadata, type ViewportTransform } from "@/types/canvas";
import type { TimelineDirectMedia, TimelineProject } from "@/types/timeline";

import { CanvasProjectMediaDialogs } from "./canvas-project-media-dialogs";
import { CanvasProjectStatusDialogs } from "./canvas-project-status-dialogs";
import { useFeedback } from "@/components/ui/product/feedback";

const AssetPickerModal = lazy(() => import("@/components/canvas/asset-picker-modal").then((module) => ({ default: module.AssetPickerModal })));
const CanvasEntityReferenceDialog = lazy(() => import("@/components/canvas/canvas-character-reference-modal").then((module) => ({ default: module.CanvasEntityReferenceDialog })));
const EntityCardModal = lazy(() => import("@/components/assets/entity-card-modal").then((module) => ({ default: module.EntityCardModal })));
const CanvasFolderBrowserModal = lazy(() => import("@/components/canvas/canvas-folder-browser-modal").then((module) => ({ default: module.CanvasFolderBrowserModal })));
const CanvasGenerationHistoryPicker = lazy(() => import("@/components/canvas/canvas-generation-history-picker").then((module) => ({ default: module.CanvasGenerationHistoryPicker })));
const CanvasNodeSearchModal = lazy(() => import("@/components/canvas/canvas-node-search-modal").then((module) => ({ default: module.CanvasNodeSearchModal })));
const CanvasPanoramaConfigModal = lazy(() => import("@/components/canvas/canvas-panorama-config-modal").then((module) => ({ default: module.CanvasPanoramaConfigModal })));
const CanvasProjectAssetModal = lazy(() => import("@/components/canvas/canvas-project-asset-modal").then((module) => ({ default: module.CanvasProjectAssetModal })));
const CanvasStylePickerModal = lazy(() => import("@/components/canvas/canvas-style-picker-modal").then((module) => ({ default: module.CanvasStylePickerModal })));
const CanvasSubtitleDialog = lazy(() => import("@/components/canvas/canvas-subtitle-dialog").then((module) => ({ default: module.CanvasSubtitleDialog })));
const CanvasTextEditorModal = lazy(() => import("@/components/canvas/canvas-text-editor-modal").then((module) => ({ default: module.CanvasTextEditorModal })));
const CanvasTimelineDialog = lazy(() => import("@/components/canvas/canvas-timeline-dialog").then((module) => ({ default: module.CanvasTimelineDialog })));
const CanvasVersionCompareModal = lazy(() => import("@/components/canvas/canvas-version-compare-modal").then((module) => ({ default: module.CanvasVersionCompareModal })));
const CanvasVideoFrameDialog = lazy(() => import("@/components/canvas/canvas-video-frame-dialog").then((module) => ({ default: module.CanvasVideoFrameDialog })));
const CanvasVideoSubtitleEraseDialog = lazy(() => import("@/components/canvas/video-subtitle-erase-dialog").then((module) => ({ default: module.CanvasVideoSubtitleEraseDialog })));
const CanvasSoundDialog = lazy(() => import("@/components/canvas/canvas-sound-dialog").then((module) => ({ default: module.CanvasSoundDialog })));
const CanvasVideoReversePromptDialog = lazy(() => import("@/components/canvas/canvas-video-reverse-prompt-dialog").then((module) => ({ default: module.CanvasVideoReversePromptDialog })));
const DirectorV2Workbench = lazy(() => import("@/components/canvas/director-v2/director-v2-workbench").then((module) => ({ default: module.DirectorV2Workbench })));
const CanvasDrawingEditorModal = lazy(() => import("@/components/canvas/canvas-drawing-editor-modal").then((module) => ({ default: module.CanvasDrawingEditorModal })));

export type CanvasProjectEditorDialogsProps = {
    projectId: string;
    readOnly?: boolean;
    theme: CanvasTheme;
    config: AiConfig;
    document: ReturnType<typeof useCanvasDocumentState>;
    dialogs: ReturnType<typeof useCanvasProjectDialogs>;
    renderModel: ReturnType<typeof useCanvasRenderModel>;
    generation: ReturnType<typeof useCanvasGenerationOrchestration>;
    nodeEditor: ReturnType<typeof useCanvasNodeEditor>;
    mediaTools: ReturnType<typeof useCanvasMediaTools>;
    styles: ReturnType<typeof useCanvasStyleWorkflow>;
    director: ReturnType<typeof useCanvasDirector>;
    viewport: ViewportTransform;
    viewportSize: { width: number; height: number };
    onFocusNode: (nodeId: string) => void;
    onSearchFocusNode: (nodeId: string) => void;
    onOpenNodePromptPanel?: (nodeId: string) => void;
    onRequestAssistantDraft?: (text: string) => void;
    onQuoteMediaRegion?: (payload: MediaRegionQuotePayload) => void;
    timeline: {
        project: TimelineProject | null;
        onSave: (next: TimelineProject) => void | Promise<void>;
        onUpdate: (next: TimelineProject) => void;
        onOpenAssetLibrary: () => void;
        onOpenProjectAssets: () => void;
        onUploadLocalFiles: (files: File[]) => Promise<TimelineDirectMedia[]>;
        addNodeToTimelineRef: MutableRefObject<((node: CanvasNodeData) => void) | null>;
        addMediaToTimelineRef: MutableRefObject<((media: TimelineDirectMedia) => void) | null>;
        externalSeekRequest?: { seq: number; timeMs: number; play?: boolean } | null;
        onConsumeExternalSeek?: (seq: number) => void;
        pendingNodesRequest?: { seq: number; canvasId: string; nodeIds: string[] } | null;
        onConsumePendingNodes?: (seq: number) => void;
        onRequestRegionComment?: () => void;
    };
    directorOnboardingScope?: string;
    onDeleteNodes: (nodeIds: Set<string>) => void;
    onAddDirectorImage?: (image: Awaited<ReturnType<typeof uploadImage>>, title: string, signal: AbortSignal) => Promise<{ assetId?: string; persisted?: boolean } | void>;
    onFlush: () => void | Promise<void>;
    onClearCanvas: () => void;
    onSetPrimaryVersion: (nodeId: string) => void;
    assets: {
        pickerOpen: boolean;
        multiple: boolean;
        onInsertLibrary: (payloads: InsertAssetPayload[]) => void | Promise<void>;
        onClosePicker: () => void;
        projectOpen: boolean;
        detail?: ProjectDetail;
        initialCategory?: string;
        initialMediaKind?: AssetPickerMediaKind | "all";
        initialFolderId?: string;
        onCloseProject: () => void;
        onInsertProject: (payloads: InsertAssetPayload[]) => void | Promise<void>;
        onInsertFolder?: (folderId: string) => Promise<void> | void;
    };
};

function CanvasEntityReferenceSync({ nodes, setNodes, readOnly = false }: { nodes: CanvasNodeData[]; setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>; readOnly?: boolean }) {
    const storeAssets = useAssetStore((state) => state.assets);
    const personalAssets = usePersonalAssetLibrary(true);
    useEffect(() => {
        const merged = [...personalAssets, ...storeAssets];
        publishLiveEntityCards(merged, nodes);
        if (readOnly || !merged.length) return;
        setNodes((current) => refreshCanvasEntityReferenceNodes(current, merged));
    }, [personalAssets, storeAssets, nodes, setNodes, readOnly]);
    return null;
}

export function CanvasProjectEditorDialogs({
    projectId, readOnly = false, theme, config, document, dialogs, renderModel, generation,
    nodeEditor, mediaTools, styles, director, viewport, viewportSize, onFocusNode, onSearchFocusNode, onOpenNodePromptPanel, onRequestAssistantDraft, onQuoteMediaRegion,
    timeline, onDeleteNodes,
    onFlush, onClearCanvas, onSetPrimaryVersion, assets,
}: CanvasProjectEditorDialogsProps) {
    const { message } = useFeedback();
    const { nodes, connections, setNodes } = document;
    const queryClient = useContext(QueryClientContext);
    const shouldMountEntitySync = Boolean(queryClient);
    const { nodeById, infoNode, previewNode, activeScriptNode, activeDirectorNode, versionCompareNodes } = renderModel;
    const directorInStageRender = useDirectorInStageRender({
        projectId,
        directorNodeId: dialogs.directorNodeId,
        nodes,
        nodesRef: document.nodesRef,
        exportDraftsForRender: director.exportDirectorDrafts,
        handleGenerateNode: generation.handleGenerateNode,
    });
    const activeStyleProfileJson = nodes.find((node) => node.metadata?.workflowKind === "styleboard")?.metadata?.styleProfileJson;
    const activeStyleProfile = useMemo(() => parseStyleProfile(activeStyleProfileJson), [activeStyleProfileJson]);
    const directorImageOptions: DirectorImageOption[] = nodes
        .filter((node) => node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.storageKey))
        .map((node) => {
            const resId = node.metadata?.storageKey?.startsWith("resource:") ? node.metadata.storageKey.slice("resource:".length) : undefined;
            return {
                nodeId: node.id,
                title: node.title,
                resourceId: resId,
                url: node.metadata?.content || (resId ? `/api/resources/${resId}/file` : undefined),
            };
        });
    const findNode = (id: string | null) => id ? nodeById.get(id) || null : null;
    const folderBrowserNode = findNode(nodeEditor.folderBrowserNodeId);
    const folderBrowserChildren = folderBrowserNode ? renderModel.frameChildrenById.get(folderBrowserNode.id) || [] : [];
    const subtitleNode = findNode(dialogs.subtitleNodeId);
    const subtitleEraseNode = findNode(mediaTools.subtitleEraseNodeId);
    const soundNode = findNode(mediaTools.soundDialog?.nodeId ?? null);
    const videoReversePromptNode = findNode(mediaTools.videoReversePromptNodeId);
    const timelineNode = findNode(dialogs.timelineNodeId);
    const frameNode = findNode(mediaTools.frameDialogNodeId);
    const characterNode = findNode(dialogs.characterReferenceNodeId);
    const textNode = findNode(dialogs.textEditorNodeId);
    const drawingNode = findNode(dialogs.drawingNodeId);
    const saveText = (nodeId: string, title: string, content: string, richText?: Record<string, unknown>) => {
        setNodes(current => current.map(node => node.id === nodeId ? { ...node, title, metadata: { ...node.metadata, content, richText } } : node));
    };
    const saveDrawing = (nodeId: string, summary: { engine: CanvasDrawingEngine; revision: number; updatedAt: string; shapeCount: number; pageCount: number }) => {
        setNodes(current => current.map(node => node.id === nodeId ? { ...node, metadata: { ...node.metadata,
            drawingEngine: summary.engine, drawingRevision: summary.revision, drawingUpdatedAt: summary.updatedAt,
            drawingShapeCount: summary.shapeCount, drawingPageCount: summary.pageCount,
        } } : node));
        message.success("绘图已保存");
    };
    const saveSubtitles = (nodeId: string, patch: Partial<CanvasNodeMetadata>) => {
        nodeEditor.handleConfigNodeChange(nodeId, patch);
        if (timeline.project && "subtitleEntries" in patch) {
            const next = syncNodeSubtitlesToTimeline(timeline.project, nodeId, patch.subtitleEntries || []);
            if (next !== timeline.project) timeline.onUpdate(next);
        }
    };
    return (
        <>
            {shouldMountEntitySync ? <CanvasEntityReferenceSync nodes={nodes} setNodes={setNodes} readOnly={readOnly} /> : null}
            {dialogs.nodeSearchOpen ? (
                <Suspense fallback={null}>
                    <CanvasNodeSearchModal open nodes={nodes} onClose={() => dialogs.setNodeSearchOpen(false)} onFocus={onSearchFocusNode} />
                </Suspense>
            ) : null}
            {folderBrowserNode ? (
                <Suspense fallback={null}>
                    <CanvasFolderBrowserModal
                        folder={folderBrowserNode}
                        childNodes={folderBrowserChildren}
                        readOnly={readOnly}
                        onClose={() => nodeEditor.setFolderBrowserNodeId(null)}
                        onRenameNode={(nodeId, title) => { if (!readOnly) nodeEditor.handleNodeTitleChange(nodeId, title); }}
                        onOpenNode={(node) => {
                            nodeEditor.setFolderBrowserNodeId(null);
                            if ((node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) && (node.metadata?.content || node.metadata?.previewContent)) {
                                dialogs.setPreviewNodeId(node.id);
                                return;
                            }
                            if (!readOnly && node.type === CanvasNodeType.Text) {
                                dialogs.openTextNodeEditor(node);
                                return;
                            }
                            if (!readOnly && node.type === CanvasNodeType.Drawing) {
                                dialogs.openDrawingNode(node);
                                return;
                            }
                            if (!readOnly && node.type === CanvasNodeType.Script) {
                                dialogs.setScriptEditorNodeId(node.id);
                                return;
                            }
                            dialogs.setInfoNodeId(node.id);
                        }}
                        onExtractNode={(nodeId) => { if (!readOnly) nodeEditor.removeNodeFromFolder(nodeId); }}
                        onUnpackFolder={(folderId) => { if (!readOnly) nodeEditor.unpackFolder(folderId); }}
                        onDeleteNode={(nodeId) => { if (!readOnly) onDeleteNodes(new Set([nodeId])); }}
                    />
                </Suspense>
            ) : null}
            {dialogs.generationHistoryOpen ? (
                <Suspense fallback={null}>
                    <CanvasGenerationHistoryPicker projectId={projectId} open onClose={() => dialogs.setGenerationHistoryOpen(false)} onSelect={task => void generation.insertGenerationHistoryTask(task)} />
                </Suspense>
            ) : null}
            {dialogs.stylePickerOpen ? (
                <Suspense fallback={null}>
                    <CanvasStylePickerModal
                        open
                        value={renderModel.activeStylePresetId}
                        currentProfile={activeStyleProfile}
                        applying={styles.styleApplying}
                        onClose={() => dialogs.setStylePickerOpen(false)}
                        onSelect={styles.selectCanvasStyle}
                    />
                </Suspense>
            ) : null}
            <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} readOnly={readOnly} onClose={() => dialogs.setInfoNodeId(null)} onMetadataChange={readOnly ? undefined : nodeEditor.handleConfigNodeChange} />
            {subtitleNode ? <Suspense fallback={null}><CanvasSubtitleDialog node={subtitleNode} open projectId={projectId} config={config} onClose={() => dialogs.setSubtitleNodeId(null)} onSave={saveSubtitles} /></Suspense> : null}
            {subtitleEraseNode ? <Suspense fallback={null}><CanvasVideoSubtitleEraseDialog node={subtitleEraseNode} open initialEraseType={mediaTools.subtitleEraseInitialType} onClose={() => mediaTools.setSubtitleEraseNodeId(null)} onPrepareResource={mediaTools.prepareUpscaleResource} onConfirm={mediaTools.submitVideoSubtitleErase} /></Suspense> : null}
            {soundNode && mediaTools.soundDialog ? (
                <Suspense fallback={null}>
                    <CanvasSoundDialog
                        key={soundNode.id + mediaTools.soundDialog.mode}
                        node={soundNode}
                        allNodes={nodes}
                        initialMode={mediaTools.soundDialog.mode}
                        onClose={mediaTools.closeSoundDialog}
                        onDub={mediaTools.submitVideoDubbing}
                        onTranslate={mediaTools.submitVideoTranslation}
                        onSeparate={mediaTools.submitAudioStemSeparation}
                    />
                </Suspense>
            ) : null}
            {videoReversePromptNode ? <Suspense fallback={null}><CanvasVideoReversePromptDialog node={videoReversePromptNode} open onClose={() => mediaTools.setVideoReversePromptNodeId(null)} onConfirm={mediaTools.submitVideoReversePrompt} onFallbackLegacy={mediaTools.createImageReversePromptNodes} /></Suspense> : null}
            {frameNode ? <Suspense fallback={null}><CanvasVideoFrameDialog node={frameNode} open onClose={mediaTools.closeFrameDialog} onConfirm={params => { if (frameNode) void mediaTools.extractVideoFrames(frameNode, params); }} /></Suspense> : null}
            {dialogs.timelineOpen || timelineNode ? (
                <Suspense fallback={null}>
                    <CanvasTimelineDialog
                        projectId={projectId}
                        node={timelineNode}
                        open
                        nodes={nodes}
                        timeline={timeline.project}
                        externalSeekRequest={timeline.externalSeekRequest}
                        onConsumeExternalSeek={timeline.onConsumeExternalSeek}
                        pendingNodesRequest={timeline.pendingNodesRequest}
                        onConsumePendingNodes={timeline.onConsumePendingNodes}
                        onClose={() => {
                            if (timeline.externalSeekRequest) {
                                timeline.onConsumeExternalSeek?.(timeline.externalSeekRequest.seq);
                            }
                            dialogs.setTimelineOpen?.(false);
                            dialogs.setTimelineNodeId(null);
                        }}
                        onOpenSubtitleDialog={nodeId => {
                            dialogs.setTimelineOpen?.(false);
                            dialogs.setTimelineNodeId(null);
                            dialogs.setSubtitleNodeId(nodeId);
                        }}
                        onSave={timeline.onSave}
                        onSaveSubtitles={(nodeId, entries, subtitleStyle, updatedAt) => {
                            const targetNode = findNode(nodeId);
                            nodeEditor.handleConfigNodeChange(nodeId, {
                                subtitleEntries: entries,
                                ...(entries.length ? {} : { subtitleHighlights: [] }),
                                ...(subtitleStyle ? { subtitleStyle: applyTimelineSubtitleStyleToNodeStyle(targetNode?.metadata?.subtitleStyle, subtitleStyle) } : {}),
                                subtitleUpdatedAt: updatedAt || new Date().toISOString(),
                            });
                        }}
                        onOpenAssetLibrary={timeline.onOpenAssetLibrary}
                        onOpenProjectAssets={timeline.onOpenProjectAssets}
                        onUploadLocalFiles={timeline.onUploadLocalFiles}
                        addNodeToTimelineRef={timeline.addNodeToTimelineRef}
                        addMediaToTimelineRef={timeline.addMediaToTimelineRef}
                        onRequestAgentEdit={onRequestAssistantDraft}
                        onRequestRegionComment={timeline.onRequestRegionComment}
                    />
                </Suspense>
            ) : null}
            {characterNode ? (
                <Suspense fallback={null}>
                    <CanvasEntityReferenceDialog
                        node={characterNode}
                        open
                        readOnly={readOnly}
                        canvasId={projectId}
                        canvasNodes={nodes}
                        onClose={() => dialogs.setCharacterReferenceNodeId(null)}
                        onSaved={(saved) => {
                            const existingLive = getLiveEntityCardsSnapshot().filter((item) => item.id !== saved.id);
                            publishLiveEntityCards([saved, ...existingLive]);
                            setNodes((current) => {
                                const hasBoundNode = current.some((item) => item.metadata?.workflowKind === "character" && item.metadata?.characterAssetId === saved.id);
                                if (hasBoundNode) return refreshCanvasEntityReferenceNodes(current, [saved]);
                                const placed = buildCanvasCharacterPayloadNode(entityAssetToInsertPayload(saved), {
                                    x: characterNode.position.x + characterNode.width + 48 + 160,
                                    y: characterNode.position.y + 130,
                                });
                                return [...current, placed];
                            });
                        }}
                    />
                </Suspense>
            ) : null}
            {textNode ? (
                <Suspense fallback={null}>
                    <CanvasTextEditorModal node={textNode} open onClose={() => dialogs.setTextEditorNodeId(null)} onSave={saveText} />
                </Suspense>
            ) : null}
            {drawingNode ? (
                <Suspense
                    fallback={
                        <div className="fixed inset-0 z-[var(--z-toast)] grid place-items-center px-5" style={{ background: theme.canvas.background, color: theme.node.text }}>
                            <WorkspaceState icon="loading" title="正在加载绘图编辑器" description="正在准备绘图画布。" />
                        </div>
                    }
                >
                    <CanvasDrawingEditorModal node={drawingNode} projectId={projectId} open={Boolean(drawingNode)} onClose={() => dialogs.setDrawingNodeId(null)} onSaved={saveDrawing} />
                </Suspense>
            ) : null}
            {mediaTools.panoramaConfigNodeId ? (
                <Suspense fallback={null}>
                    <CanvasPanoramaConfigModal
                        open
                        onCancel={() => mediaTools.setPanoramaConfigNodeId(null)}
                        onConfirm={(prompt, config) => { const node = findNode(mediaTools.panoramaConfigNodeId); if (node) mediaTools.createPanoramaViewerWithConfig(node, prompt, config); }}
                        onCopyPrompt={prompt => { void navigator.clipboard?.writeText(prompt).then(() => message.success("已复制全景提示词")); }}
                        initialNodeId={mediaTools.panoramaConfigNodeId}
                        previewImageUrl={nodes.find((node) => node.id === mediaTools.panoramaConfigNodeId)?.metadata?.content}
                        nodes={nodes}
                    />
                </Suspense>
            ) : null}
            <CanvasScriptEditor
                node={activeScriptNode}
                nodes={nodes}
                selectedCanvasNodeIds={renderModel.selectedNodeIds}
                readOnly={readOnly}
                open={Boolean(activeScriptNode)}
                onClose={() => dialogs.setScriptEditorNodeId(null)}
                onUpdateRows={rows => { if (activeScriptNode) generation.replaceScriptRows(activeScriptNode.id, rows); }}
                onVisibleColumnsChange={visibleColumns => { if (!activeScriptNode || !visibleColumns.length) return; setNodes(current => current.map(node => node.id === activeScriptNode.id ? { ...node, metadata: { ...node.metadata, storyboardVisibleColumnsCustomized: true, storyboard: { rows: node.metadata?.storyboard?.rows || [], visibleColumns, referenceNodeIds: node.metadata?.storyboard?.referenceNodeIds || [] } } } : node)); }}
                onGenerateImages={rowIds => { if (activeScriptNode) void generation.generateScriptImages(activeScriptNode.id, rowIds); }}
                onGenerateVideos={rowIds => { if (!activeScriptNode) return; if (activeScriptNode.metadata?.storyboardVideoInputMode === "keyframe") void generation.generateScriptVideos(activeScriptNode.id, rowIds); else void generation.createAndGenerateScriptVideos(activeScriptNode.id, rowIds); }}
                onVideoInputModeChange={storyboardVideoInputMode => { if (activeScriptNode) nodeEditor.handleConfigNodeChange(activeScriptNode.id, { storyboardVideoInputMode }); }}
            />
            {dialogs.directorNodeId && activeDirectorNode && !(activeDirectorNode.metadata?.directorSceneId && !activeDirectorNode.metadata?.directorStage) ? (
                <Suspense
                    fallback={
                        <div className="absolute inset-0 z-[var(--z-popover)] grid place-items-center px-5" style={{ background: theme.canvas.background, color: theme.node.text }}>
                            <WorkspaceState icon="loading" title="正在加载 3D 导演台" description="准备场景、镜头与空间控制。" />
                        </div>
                    }
                >
                    <DirectorV2Workbench
                        key={activeDirectorNode.id}
                        open
                        nodeId={activeDirectorNode.id}
                        projectId={projectId}
                        spec={normalizeDirectorStageSpec(activeDirectorNode.metadata?.directorStage, activeDirectorNode.title)}
                        theme={theme}
                        imageOptions={directorImageOptions}
                        reconstructing={director.reconstructing}
                        reconstructError={director.reconstructError}
                        exporting={director.exporting}
                        readOnly={readOnly}
                        inStageRenderState={directorInStageRender.renderState}
                        onClose={() => dialogs.setDirectorNodeId(null)}
                        onChangeSpec={(next) => director.saveDirectorSpec(activeDirectorNode.id, next)}
                        onAppendProp={(prop) => director.appendDirectorProp(activeDirectorNode.id, prop)}
                        onUploadReferenceImage={readOnly ? undefined : (file) => director.uploadDirectorReferenceImage(activeDirectorNode.id, file)}
                        onReconstruct={(mode, srcId) => void director.reconstructDirectorStage(activeDirectorNode.id, mode, srcId)}
                        onExportDrafts={(sequence) => void director.exportDirectorDrafts(activeDirectorNode.id, { sequence })}
                        onStartInStageRender={(params) => void directorInStageRender.startInStageRender(params)}
                        onResetInStageRender={directorInStageRender.resetInStageRender}
                        onRevealCanvasDrafts={() => {
                            const targetId = directorInStageRender.renderState.videoNodeId || directorInStageRender.renderState.heroNodeId;
                            dialogs.setDirectorNodeId(null);
                            if (targetId) onFocusNode(targetId);
                        }}
                        onAskAssistant={onRequestAssistantDraft}
                        onCreateCloudPrevisDraft={(model) => director.createCloudPrevisDraft(activeDirectorNode.id, model)}
                    />
                </Suspense>
            ) : null}
            {dialogs.versionCompareRootId ? (
                <Suspense fallback={null}>
                    <CanvasVersionCompareModal open versions={versionCompareNodes} onClose={() => dialogs.setVersionCompareRootId(null)} onSetPrimary={onSetPrimaryVersion} onFocus={nodeId => { dialogs.setVersionCompareRootId(null); onFocusNode(nodeId); }} />
                </Suspense>
            ) : null}
            <CanvasProjectMediaDialogs upscaleNode={renderModel.upscaleNode} onCloseUpscale={() => mediaTools.setUpscaleNodeId(null)} onUpscale={(node, params) => void mediaTools.upscaleImageNode(node, params)} config={config} />
            <CanvasProjectStatusDialogs
                projectId={projectId}
                readOnly={readOnly}
                theme={theme}
                task={generation.taskDetail}
                taskLogs={generation.taskDetailLogs}
                taskLoading={generation.taskDetailLoading}
                taskError={generation.taskDetailError}
                onCloseTask={() => generation.setTaskDetail(null)}
                onCancelTask={generation.cancelCanvasTask}
                onRetrieveTask={task => void generation.retrieveTaskResult(task)}
                retrievingTaskId={generation.retrievingTaskId}
                previewNode={previewNode}
                previewVideoNodes={nodes}
                onSelectPreviewNode={(nodeId) => dialogs.setPreviewNodeId(nodeId)}
                onClosePreview={() => dialogs.setPreviewNodeId(null)}
                onSelectPrimaryImage={(nodeId, item) => nodeEditor.switchNodePrimaryHistoryImage(nodeId, item)}
                onSetBatchPrimary={readOnly ? undefined : nodeEditor.setBatchPrimary}
                onRemoveHistoryItem={(nodeId, itemId, discoveredItems) => nodeEditor.removeNodeHistoryImage(nodeId, itemId, discoveredItems)}
                onSyncDiscoveredHistory={(nodeId, discoveredItems) => nodeEditor.syncDiscoveredNodeHistory(nodeId, discoveredItems)}
                onApplyImageParameters={(nodeId, patch) => {
                    nodeEditor.handleConfigNodeChange(nodeId, { ...patch, generationResultPlacement: "replace-node" });
                    onOpenNodePromptPanel?.(nodeId);
                }}
                onOpenNodeInfo={(nodeId) => dialogs.setInfoNodeId(nodeId)}
                onQuoteMediaRegion={onQuoteMediaRegion}
                clearConfirmOpen={dialogs.clearConfirmOpen}
                onCancelClear={() => dialogs.setClearConfirmOpen(false)}
                onConfirmClear={onClearCanvas}
            />
            {assets.pickerOpen ? (
                <Suspense fallback={null}>
                    <AssetPickerModal open multiple={assets.multiple} onInsert={assets.onInsertLibrary} onClose={assets.onClosePicker} />
                </Suspense>
            ) : null}
            {assets.projectOpen ? (
                <Suspense fallback={null}>
                    <CanvasProjectAssetModal
                        open
                        detail={assets.detail}
                        canvasId={projectId}
                        canvasNodes={nodes}
                        initialCategory={assets.initialCategory}
                        initialMediaKind={assets.initialMediaKind}
                        initialFolderId={assets.initialFolderId}
                        onClose={assets.onCloseProject}
                        onInsert={assets.onInsertProject}
                        onInsertFolder={assets.onInsertFolder}
                    />
                </Suspense>
            ) : null}
            {dialogs.saveAsEntityCardTarget ? (() => {
                const sourceNode = nodes.find((item) => item.id === dialogs.saveAsEntityCardTarget?.nodeId);
                if (!sourceNode) return null;
                return (
                    <Suspense fallback={null}>
                        <EntityCardModal
                            open
                            mode="create"
                            initialCategory={dialogs.saveAsEntityCardTarget.category}
                            initialDraft={buildEntityCardDraftFromNode(sourceNode, dialogs.saveAsEntityCardTarget.category)}
                            defaultCanvasId={projectId}
                            canvasNodes={nodes}
                            onSaved={(saved) => {
                                const existingLive = getLiveEntityCardsSnapshot().filter((item) => item.id !== saved.id);
                                publishLiveEntityCards([saved, ...existingLive]);
                                setNodes((current) => {
                                    if (current.some((item) => item.metadata?.workflowKind === "character" && item.metadata?.characterAssetId === saved.id)) {
                                        return refreshCanvasEntityReferenceNodes(current, [saved]);
                                    }
                                    const placed = buildCanvasCharacterPayloadNode(entityAssetToInsertPayload(saved), {
                                        x: sourceNode.position.x - 368 + 160,
                                        y: sourceNode.position.y + 130,
                                    });
                                    return [...current, placed];
                                });
                            }}
                            onClose={() => dialogs.setSaveAsEntityCardTarget(null)}
                        />
                    </Suspense>
                );
            })() : null}
        </>
    );
}

export type { PanoramaGenerateConfig, CanvasImageUpscaleParams, CanvasVideoFrameParams };
