import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@/lib/canvas/tool-registry/definitions";
import { CanvasNodeActionContext, type CanvasNodeActionContextValue } from "@/components/canvas/canvas-node-action-context";
import { CanvasNodeContent } from "@/components/canvas/canvas-node-content";
import { CanvasNodeGraphContext, type CanvasNodeGraphContextValue } from "@/components/canvas/canvas-node-graph-context";
import { CanvasNodeToolbar } from "@/components/canvas/canvas-node-toolbar";
import { canvasThemes, type CanvasColorTheme } from "@/lib/canvas-theme";
import { setDirectMediaAssetsEnabled } from "@/services/media-asset-url";
import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { FeedbackProvider } from "@/components/ui/product/feedback";

setDirectMediaAssetsEnabled(true);

const params = new URLSearchParams(window.location.search);
const initialTheme = (params.get("theme") === "light" ? "light" : "dark") as CanvasColorTheme;
const nodeKind = params.get("node") === "video" ? "video" : "image";
const isDraftVideo = params.get("draft") === "1";

useThemeStore.setState({ theme: initialTheme });
useCanvasThemeStore.setState({ theme: initialTheme, active: true, followGlobal: false });
document.documentElement.classList.toggle("dark", initialTheme === "dark");
document.documentElement.setAttribute("data-theme", initialTheme);
document.documentElement.style.colorScheme = initialTheme;

const imageNode: CanvasNodeData = {
    id: "img-qa-1",
    type: CanvasNodeType.Image,
    title: "赛博霓虹主角",
    position: { x: 480, y: 260 },
    width: 360,
    height: 240,
    metadata: {
        storageKey: "resource:res-portrait-1",
        content: "/api/resources/res-portrait-1/file",
        mimeType: "image/jpeg",
        status: "success",
        naturalWidth: 1600,
        naturalHeight: 1066,
    },
};

const videoNode: CanvasNodeData = {
    id: "vid-qa-1",
    type: CanvasNodeType.Video,
    title: "赛博追逐长镜头",
    position: { x: 480, y: 260 },
    width: 400,
    height: 240,
    metadata: {
        storageKey: "resource:res-video-1",
        content: "/api/resources/res-video-1/file",
        previewContent: "/api/resources/res-portrait-1/file",
        mimeType: "video/mp4",
        status: "success",
        durationMs: 10000,
        ...(isDraftVideo ? { draft: "true", taskId: "task-draft-1" } : {}),
    },
};

const qaEvents: Array<Record<string, unknown>> = [];
Object.assign(window, { __qaEvents: qaEvents });

function QuickActionsHarness() {
    const themeName = useCanvasThemeStore((state) => state.theme);
    const theme = canvasThemes[themeName];
    const stageRef = useRef<HTMLDivElement>(null);
    const [stageReady, setStageReady] = useState(false);
    const targetNode = nodeKind === "video" ? videoNode : imageNode;

    useEffect(() => {
        setStageReady(true);
    }, []);

    const noop = () => undefined;
    const graphValue: CanvasNodeGraphContextValue = {
        getNode: (nodeId) => (nodeId === targetNode.id ? targetNode : undefined),
        getUpstreamNodes: () => [],
    };
    const actionValue: CanvasNodeActionContextValue = {
        onToggleCollapse: noop,
        onUpdateNodeMetadata: noop,
        onRetryNode: noop,
        onRefreshResourceNode: noop,
        onToggleImageBatchExpanded: noop,
    };

    return (
        <>
            <FeedbackProvider>
                <CanvasNodeGraphContext.Provider value={graphValue}>
                    <CanvasNodeActionContext.Provider value={actionValue}>
                        <div
                            ref={stageRef}
                            data-testid="quick-actions-stage"
                            style={{
                                position: "relative",
                                width: "100vw",
                                height: "100vh",
                                overflow: "hidden",
                                background: theme.canvas.bg,
                                color: theme.node.text,
                            }}
                        >
                            <div
                                data-node-id={targetNode.id}
                                style={{
                                    position: "absolute",
                                    left: 480,
                                    top: 260,
                                    width: targetNode.width,
                                    height: targetNode.height,
                                    borderRadius: 12,
                                    overflow: "hidden",
                                    border: `1.5px solid ${theme.accent.primary}`,
                                    background: theme.node.fill,
                                }}
                            >
                                <CanvasNodeContent
                                    node={targetNode}
                                    theme={theme}
                                    scale={1}
                                    isEditingContent={false}
                                    textareaRef={{ current: null }}
                                    isBatchRoot={false}
                                    batchCount={0}
                                    batchExpanded={false}
                                    batchOpening={false}
                                    batchRecovering={false}
                                    onContentChange={noop}
                                    onStopEditing={noop}
                                    mentionReferences={[]}
                                />
                            </div>
                            <CanvasNodeToolbar
                                node={stageReady ? targetNode : null}
                                viewport={{ x: 0, y: 0, k: 1 }}
                                containerRef={stageRef}
                                onKeep={noop}
                                onLeave={noop}
                                onInfo={(node) => qaEvents.push({ type: "nodeInfo", nodeId: node.id })}
                                onEditText={noop}
                                onDecreaseFont={noop}
                                onIncreaseFont={noop}
                                onToggleDialog={noop}
                                onAnnotate={noop}
                                onColorGrade={noop}
                                onGenerateImage={noop}
                                onUpload={noop}
                                onDownload={(node) => qaEvents.push({ type: "download", nodeId: node.id })}
                                onSaveAsset={noop}
                                onMaskEdit={() => qaEvents.push({ type: "maskEdit", nodeId: targetNode.id })}
                                onEmotion={() => qaEvents.push({ type: "emotion", nodeId: targetNode.id })}
                                onPortraitTexture={noop}
                                onCrop={noop}
                                onSplit={noop}
                                onMatting={() => qaEvents.push({ type: "matting", nodeId: targetNode.id })}
                                onLayerSplit={noop}
                                onSaveAsCharacter={(node) => { qaEvents.push({ type: "saveAsCharacter", nodeId: node.id }); }}
                                onUpscale={noop}
                                onSuperResolve={() => qaEvents.push({ type: "superResolve", nodeId: targetNode.id })}
                                onDraftToFinal={isDraftVideo ? (node) => qaEvents.push({ type: "draftToFinal", nodeId: node.id }) : undefined}
                                onVideoEditOperation={(_n, op) => qaEvents.push({ type: "videoEdit", op })}
                                onVideoRetake={noop}
                                onAngle={noop}
                                onLighting={noop}
                                onPanorama={noop}
                                onViewImage={noop}
                                onExtractVideoFrames={(_n, preset) => qaEvents.push({ type: "extractFrame", preset })}
                                onExtractAudioFromVideo={noop}
                                onSplitVideoShots={noop}
                                onTrimVideoSegments={noop}
                                onDepthCapture={noop}
                                onSubtitleErase={noop}
                                onSubtitles={noop}
                                onTimeline={noop}
                                extractingVideoFrames={false}
                                extractingAudio={false}
                                trimmingVideo={false}
                                onReversePrompt={noop}
                                onRetry={noop}
                                onToggleFreeResize={noop}
                                onToggleLocked={noop}
                                onDelete={noop}
                                onAskAssistant={(node, prompt, options) => {
                                    qaEvents.push({
                                        type: "askAssistant",
                                        nodeId: node.id,
                                        prompt: prompt ?? null,
                                        autoSend: Boolean(options?.autoSend),
                                    });
                                }}
                                onOpenGroupTemplates={noop}
                            />
                        </div>
                    </CanvasNodeActionContext.Provider>
                </CanvasNodeGraphContext.Provider>
            </FeedbackProvider>
        </>
    );
}

createRoot(document.getElementById("root")!).render(<QuickActionsHarness />);
