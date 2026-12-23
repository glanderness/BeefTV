import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { InfiniteCanvas } from "@/components/canvas/infinite-canvas";
import { CanvasLodLayer } from "@/components/canvas/canvas-lod-layer";
import { CanvasNodeContent } from "@/components/canvas/canvas-node-content";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveCanvasLodActive, canvasLodTypicalNodeExtent } from "@/lib/canvas/canvas-lod";
import { prewarmCanvasLodThumbnails } from "@/lib/canvas/canvas-lod-thumbnails";
import { setDirectMediaAssetsEnabled } from "@/services/media-asset-url";
import { CanvasNodeType, type CanvasNodeData, type ViewportTransform } from "@/types/canvas";

setDirectMediaAssetsEnabled(true);

const theme = canvasThemes.dark;
const NOOP = () => undefined;
const EMPTY_SET = new Set<string>();
const EMPTY_STACK: string[] = [];

const NODES: CanvasNodeData[] = Array.from({ length: 7 }, (_, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    return {
        id: `img-${i + 1}`,
        type: CanvasNodeType.Image,
        title: `图片节点 ${i + 1}`,
        position: { x: col * 380, y: row * 280 },
        width: 340,
        height: 240,
        metadata: {
            storageKey: `resource:zoom-flicker-${i + 1}`,
            content: `/api/resources/zoom-flicker-${i + 1}/file`,
            mimeType: "image/png",
            naturalWidth: 1200,
            naturalHeight: 800,
            status: "success",
        },
    };
});

function ZoomFlickerHarness() {
    const containerRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const initialScale = Number(new URLSearchParams(window.location.search).get("scale") || "0.55");
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 120, y: 80, k: initialScale });
    const [interacting, setInteracting] = useState(false);
    const lodActiveRef = useRef(false);
    const typicalExtent = canvasLodTypicalNodeExtent(NODES);
    const lodActive = resolveCanvasLodActive({
        previous: lodActiveRef.current,
        typicalExtent,
        scale: viewport.k,
        deferExit: interacting,
    });
    lodActiveRef.current = lodActive;

    const handlePreview = useCallback(() => {
        setInteracting(true);
    }, []);
    const handleCommit = useCallback((next: ViewportTransform) => {
        setInteracting(false);
        setViewport(next);
    }, []);

    useEffect(() => {
        prewarmCanvasLodThumbnails(NODES);
        Object.assign(window, {
            zoomHarnessReady: true,
            getViewport: () => viewport,
            isLodActive: () => lodActiveRef.current,
            setHarnessScale: (k: number) => {
                setInteracting(false);
                setViewport((prev) => ({ ...prev, k }));
            },
        });
    }, [viewport]);

    return (
        <div style={{ width: "100vw", height: "100vh", position: "relative" }}>
            <InfiniteCanvas
                containerRef={containerRef}
                viewport={viewport}
                backgroundMode="lines"
                wheelBehavior="zoom"
                lodDomHidden={lodActive}
                onViewportChange={handleCommit}
                onViewportPreviewChange={handlePreview}
                graphicsLayer={
                    <CanvasLodLayer
                        containerRef={containerRef}
                        active={lodActive}
                        viewport={viewport}
                        nodes={NODES}
                        nodeStackOrder={EMPTY_STACK}
                        selectedNodeIds={EMPTY_SET}
                        theme={theme}
                        onNodePointerDown={NOOP}
                        onNodeContextMenu={NOOP}
                        onNodeDoubleClick={NOOP}
                        onHoverNodeChange={NOOP}
                    />
                }
            >
                {!lodActive ? NODES.map((node) => (
                    <div
                        key={node.id}
                        data-node-id={node.id}
                        className="node-element absolute"
                        style={{
                            left: node.position.x,
                            top: node.position.y,
                            width: node.width,
                            height: node.height,
                            borderRadius: 12,
                            overflow: "hidden",
                        }}
                    >
                        <CanvasNodeContent
                            node={node}
                            theme={theme}
                            scale={viewport.k}
                            isEditingContent={false}
                            textareaRef={textareaRef}
                            isBatchRoot={false}
                            batchCount={0}
                            batchExpanded={false}
                            batchOpening={false}
                            batchRecovering={false}
                            onContentChange={NOOP}
                            onStopEditing={NOOP}
                            mentionReferences={[]}
                        />
                    </div>
                )) : null}
            </InfiniteCanvas>
            <div style={{ position: "fixed", left: 16, bottom: 16, zIndex: 10, color: "#fff", background: "rgba(0,0,0,0.7)", padding: "4px 10px", borderRadius: 8, fontSize: 12 }}>
                {Math.round(viewport.k * 100)}% {lodActive ? "(LOD)" : "(DOM)"}
            </div>
        </div>
    );
}

createRoot(document.getElementById("root")!).render(<ZoomFlickerHarness />);
