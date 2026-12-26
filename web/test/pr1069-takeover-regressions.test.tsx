import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createPastedMediaLayout } from "@/pages/canvas/canvas-upload-asset-payload";
import { uploadNodeType } from "@/lib/canvas/canvas-file-upload";
import { MEDIA_NODE_MIN_SIZE } from "@/lib/canvas/canvas-node-size";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { CanvasMediaToolModelField } from "@/components/canvas/canvas-media-tool-model-field";
import { canvasThemes } from "@/lib/canvas-theme";
import { CloudSyncCanvasRow } from "@/components/cloud-sync/CloudSyncCanvasList";
import { UpscaleNodePanel } from "@/components/canvas/nodes/upscale-node";
import { CanvasNodeGraphContext } from "@/components/canvas/canvas-node-graph-context";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";

describe("pr1069 takeover regressions", () => {
    test("uploadNodeType respects explicit non-media MIME over extension", () => {
        expect(uploadNodeType({ name: "fake.mp4", type: "application/pdf" })).toBeNull();
        expect(uploadNodeType({ name: "clip.mp4", type: "" })).toBe(CanvasNodeType.Video);
        expect(uploadNodeType({ name: "notes.md", type: "text/markdown" })).toBe(CanvasNodeType.Text);
    });

    test("createPastedMediaLayout keeps extreme-aspect image widths bounded and avoids overlap", () => {
        const layout = createPastedMediaLayout({ x: 0, y: 0 }, [CanvasNodeType.Image, CanvasNodeType.Image], []);
        const first = layout.place({ id: "a", width: 4000, height: 100 });
        const second = layout.place({ id: "b", width: 1000, height: 1000 });
        expect(first.width).toBeGreaterThanOrEqual(Math.min(MEDIA_NODE_MIN_SIZE.width, first.width));
        expect(second.position.x).toBeGreaterThan(first.position.x);
    });

    test("CanvasMediaToolModelField keeps model label separate and does not rewrite official model names", () => {
        const html = renderToStaticMarkup(
            <CanvasMediaToolModelField
                tools={[
                    {
                        modelOption: "beeftv::seed-audio-1.5-video-dubbing",
                        modelId: "seed-audio-1.5-video-dubbing",
                        modelLabel: "seed-audio-1.5-video-dubbing",
                        channelId: "beeftv",
                        channelName: "BeefTV",
                        isManagedBeefTV: true,
                        capability: {} as never,
                    },
                ]}
                selectedModelOption="beeftv::seed-audio-1.5-video-dubbing"
                onSelectModelOption={() => {}}
                toolLabel="视频配音"
                theme={canvasThemes.dark}
            />,
        );
        expect(html).toContain("处理模型");
        expect(html).toContain("seed-audio-1.5-video-dubbing");
        expect(html).not.toContain("台词与声音指令");
    });

    test("CloudSyncCanvasRow does not turn expired ahead canvas into 1-click overwrite pull", () => {
        const html = renderToStaticMarkup(
            <CloudSyncCanvasRow
                item={{
                    canvasId: "c1",
                    title: "本地更新中",
                    localExists: true,
                    cloudExists: true,
                    syncState: "ahead",
                    localRevision: 5,
                    cloudRevision: 3,
                }}
                canWrite={false}
                busyKey={null}
                activeRevisionCanvasId={null}
                confirmDeleteCanvasId={null}
                onPushCanvas={() => {}}
                onPullCanvas={() => {}}
                onToggleRevisions={() => {}}
                onRequestDeleteCanvas={() => {}}
                onCancelDeleteCanvas={() => {}}
                onConfirmDeleteCanvas={() => {}}
            />,
        );
        expect(html).toContain("上传「本地更新中」");
        expect(html).toContain("disabled");
        expect(html).not.toContain("拉取「本地更新中」");
    });

    test("UpscaleNodePanel renders normal responsive layout without CSS zoom", () => {
        const client = new QueryClient();
        const node: CanvasNodeData = {
            id: "u1",
            type: CanvasNodeType.Upscale,
            title: "画质提升",
            position: { x: 0, y: 0 },
            width: 560,
            height: 208,
            metadata: {},
        };
        const html = renderToStaticMarkup(
            <QueryClientProvider client={client}>
                <CanvasNodeGraphContext.Provider value={{ getNode: () => undefined, getUpstreamNodes: () => [] }}>
                    <CanvasNodeActionContext.Provider value={{}}>
                        <UpscaleNodePanel node={node} theme={canvasThemes.dark} readOnly />
                    </CanvasNodeActionContext.Provider>
                </CanvasNodeGraphContext.Provider>
            </QueryClientProvider>,
        );
        expect(html).not.toContain("zoom:");
        expect(html).toContain("画质提升参数");
    });
});
