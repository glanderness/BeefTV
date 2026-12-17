import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DirectorLegacyCard } from "@/components/canvas/director-v2/director-legacy-card";
import { DirectorNodeCard } from "@/components/canvas/director-v2/director-node-card";
import {
    DirectorV2CloudPopover,
    DirectorV2ScenePopover,
    type DirectorCloudPropController,
} from "@/components/canvas/director-v2/director-v2-cloud-panels";
import {
    DirectorV2Workbench,
    resolveDirectorEscapeAction,
    syncExportSequenceForShotCount,
} from "@/components/canvas/director-v2/director-v2-workbench";
import { applyMultiCutPreset, buildCloudPrevisPrompt } from "@/services/api/director-cloud";
import { defaultStageSpec } from "@/lib/director-v2/compiler";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeStubCloudPropController(overrides?: Partial<DirectorCloudPropController>): DirectorCloudPropController {
    return {
        hy3dModel: "hy-3d-3.6-flash",
        setHy3dModel: () => {},
        propInputMode: "prompt",
        setPropInputMode: () => {},
        propPrompt: "",
        setPropPrompt: () => {},
        propImageNodeId: "",
        setPropImageNodeId: () => {},
        enablePbr: false,
        setEnablePbr: () => {},
        generatingProp: false,
        confirmingProp: false,
        setConfirmingProp: () => {},
        propNotice: null,
        propError: null,
        handleGenerateProp: async () => {},
        ...overrides,
    };
}

describe("director-v2 UI components", () => {
    test("DirectorNodeCard renders cloud reconstruction badge and two-step export action", () => {
        const spec = defaultStageSpec("街头片场");
        spec.stage.kind = "metric_3d";
        spec.stage.reconstructionMode = "cloud";
        spec.cast = [{ id: "a1", name: "主角", colorTag: "blue", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }];
        const node: CanvasNodeData = {
            id: "dir-1",
            type: CanvasNodeType.Director,
            title: "街头片场",
            position: { x: 0, y: 0 },
            width: 340,
            height: 280,
            metadata: { directorStage: spec },
        };
        const html = renderToStaticMarkup(
            <DirectorNodeCard
                node={node}
                spec={spec}
                theme={canvasThemes.dark}
                onOpen={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(html).toContain("云端 3D 重建");
        expect(html).toContain("街头片场");
        expect(html).toContain("1 角色");
        expect(html).toContain("进入 3D 片场");
        expect(html).toContain("生成首帧+视频");
    });

    test("DirectorLegacyCard renders read-only notice and create V2 button", () => {
        const legacyNode: CanvasNodeData = {
            id: "dir-legacy",
            type: CanvasNodeType.Director,
            title: "旧场景",
            position: { x: 0, y: 0 },
            width: 340,
            height: 280,
            metadata: { directorSceneId: "legacy-scene-1" },
        };
        const html = renderToStaticMarkup(
            <DirectorLegacyCard node={legacyNode} theme={canvasThemes.light} onCreateV2={() => {}} />,
        );
        expect(html).toContain("旧版 3D 导演台节点（只读兼容）");
        expect(html).toContain("新建新版 3D 导演片场");
    });

    test("DirectorV2Workbench docks inside canvas pane for side-by-side Agent and keeps default bar minimal", () => {
        const spec = defaultStageSpec("夜景追踪");
        spec.cast = [{ id: "a1", name: "主角", colorTag: "violet", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }];
        const htmlOpen = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={spec}
                theme={canvasThemes.dark}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine
                assistantOpen
                onToggleAssistant={() => {}}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(htmlOpen).toContain('data-director-workbench="true"');
        expect(htmlOpen).toContain('data-canvas-keyboard-scope="director-workbench"');
        expect(htmlOpen).toContain("absolute inset-0");
        expect(htmlOpen).not.toContain("fixed inset-0");
        expect(htmlOpen).toContain("助手同屏");
        expect(htmlOpen).toContain('aria-pressed="true"');
        expect(htmlOpen).toContain("环绕");
        expect(htmlOpen).toContain('data-testid="director-v2-keyframe-strip"');
        expect(htmlOpen).toContain("首帧 0s");
        expect(htmlOpen).toContain("导出草稿");
        expect(htmlOpen).toContain('aria-label="角色颜色 violet"');
        expect(htmlOpen).toContain("#8b5cf6");
        // Advanced popovers stay closed by default.
        expect(htmlOpen).not.toContain('data-testid="director-v2-scene-popover"');
        expect(htmlOpen).not.toContain('data-testid="director-v2-cloud-popover"');
        expect(htmlOpen).not.toContain("首帧提示词预览");

        const htmlClosed = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={spec}
                theme={canvasThemes.light}
                imageOptions={[]}
                assistantOpen={false}
                onToggleAssistant={() => {}}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(htmlClosed).toContain("AI 助手");
        expect(htmlClosed).not.toContain("助手同屏");
    });

    test("DirectorV2ScenePopover shows desktop cloud/local engines, Web Edition lock, and enforces readOnly disabled controls", () => {
        const spec = defaultStageSpec("夜景追踪");
        const desktopHtml = renderToStaticMarkup(
            <DirectorV2ScenePopover
                spec={spec}
                theme={canvasThemes.dark}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine
                engineMode="cloud"
                reconstructing={false}
                readOnly={false}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
            />,
        );
        expect(desktopHtml).toContain('data-testid="director-v2-scene-popover"');
        expect(desktopHtml).toContain("w-[min(340px,100%)]");
        expect(desktopHtml).toContain("云端 3D 重建（推荐）");
        expect(desktopHtml).toContain("本地免费深度");
        expect(desktopHtml).toContain("色块胶囊");
        expect(desktopHtml).toContain("高幅人形");

        const webHtml = renderToStaticMarkup(
            <DirectorV2ScenePopover
                spec={spec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine={false}
                engineMode="cloud"
                reconstructing={false}
                readOnly={false}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
            />,
        );
        expect(webHtml).toContain('data-testid="director-v2-web-cloud-badge"');
        expect(webHtml).toContain("云端 3D 重建");
        expect(webHtml).not.toContain("本地免费深度");

        const readOnlyHtml = renderToStaticMarkup(
            <DirectorV2ScenePopover
                spec={spec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine
                engineMode="cloud"
                reconstructing={false}
                readOnly
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
            />,
        );
        expect(readOnlyHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*?云端 3D 重建（推荐）/);
        expect(readOnlyHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*?本地免费深度/);
        expect(readOnlyHtml).toMatch(/<select[^>]*aria-label="选择实景参考图"[^>]*disabled=""/);
    });

    test("DirectorV2CloudPopover renders WAND Previs, Hy3D prop panel, accessible contrast, and readOnly protection", () => {
        const base = defaultStageSpec("多机位追逐");
        const multiSpec = applyMultiCutPreset(base, "three_cam_chase");
        expect(multiSpec.shots).toHaveLength(3);
        const previsPrompt = buildCloudPrevisPrompt(multiSpec);
        expect(previsPrompt).toContain("多机位分镜切镜顺序");
        expect(previsPrompt).toContain("镜头1");
        expect(previsPrompt).toContain("镜头3");

        const html = renderToStaticMarkup(
            <DirectorV2CloudPopover
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "纽约街景" }]}
                propController={makeStubCloudPropController({
                    confirmingProp: true,
                    propNotice: "已挂入 3D 道具",
                })}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(html).toContain('data-testid="director-v2-cloud-popover"');
        expect(html).toContain("w-[min(368px,100%)]");
        expect(html).toContain('data-testid="director-v2-previs-panel"');
        expect(html).toContain('data-testid="director-v2-hy3d-panel"');
        expect(html).toContain("WAND Previs 1.0 Flash");
        expect(html).toContain("创建 WAND Previs 草稿");
        expect(html).toContain("混元 3D 3.6 Flash");
        expect(html).toContain("¥1.20–¥3.60");
        expect(html).toContain("¥3.00–¥9.00");
        expect(html).toContain("text-amber-700 dark:text-amber-300");
        expect(html).toContain("text-emerald-700 dark:text-emerald-400");

        const readOnlyHtml = renderToStaticMarkup(
            <DirectorV2CloudPopover
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "纽约街景" }]}
                readOnly
                propController={makeStubCloudPropController()}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(readOnlyHtml).toMatch(/<select[^>]*aria-label="混元 3D 模型"[^>]*disabled=""/);
        expect(readOnlyHtml).toMatch(/<input[^>]*disabled=""[^>]*aria-label="混元 3D 道具描述"/);
        expect(readOnlyHtml).toMatch(/<select[^>]*aria-label="WAND 预演模型"[^>]*disabled=""/);
    });

    test("DirectorV2Workbench respects readOnly mode on bottom dock controls and error banner", () => {
        const multiSpec = applyMultiCutPreset(defaultStageSpec("只读片场"), "three_cam_chase");
        multiSpec.stage.sourceImageNodeId = "img-1";
        multiSpec.cast = [{ id: "a1", name: "主角", colorTag: "blue", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }];
        const html = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={multiSpec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考图" }]}
                reconstructError="云端重建超时"
                allowLocalEngine
                readOnly
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(html).toContain("只读预览");
        expect(html).not.toContain("一键改用本地免费深度");
        expect(html).toContain("套用多镜模板");
        expect(html).toMatch(/<select[^>]*aria-label="景别"[^>]*disabled=""/);
        expect(html).toMatch(/<select[^>]*aria-label="角度"[^>]*disabled=""/);
        expect(html).toMatch(/<select[^>]*aria-label="运镜"[^>]*disabled=""/);
        expect(html).toMatch(/<select[^>]*aria-label="焦段"[^>]*disabled=""/);
        expect(html).toMatch(/<select[^>]*aria-label="角色动作姿态"[^>]*disabled=""/);
        expect(html).toMatch(/<select[^>]*aria-label="角色身形比例"[^>]*disabled=""/);
        expect(html).toMatch(/<input[^>]*disabled=""[^>]*aria-label="导出连贯多镜头成片"/);
    });

    test("resolveDirectorEscapeAction protects IME, higher overlays, and side-by-side Agent focus", () => {
        expect(
            resolveDirectorEscapeAction({
                defaultPrevented: false,
                isComposing: true,
                hasHigherOverlay: false,
                focusOutsideWorkbench: false,
                openPopover: "cloud",
            }),
        ).toBe("ignore");
        expect(
            resolveDirectorEscapeAction({
                defaultPrevented: false,
                isComposing: false,
                hasHigherOverlay: true,
                focusOutsideWorkbench: false,
                openPopover: "scene",
            }),
        ).toBe("ignore");
        expect(
            resolveDirectorEscapeAction({
                defaultPrevented: false,
                isComposing: false,
                hasHigherOverlay: false,
                focusOutsideWorkbench: true,
                openPopover: "scene",
            }),
        ).toBe("ignore");
        expect(
            resolveDirectorEscapeAction({
                defaultPrevented: false,
                isComposing: false,
                hasHigherOverlay: false,
                focusOutsideWorkbench: false,
                openPopover: "scene",
            }),
        ).toBe("close_popover");
        expect(
            resolveDirectorEscapeAction({
                defaultPrevented: false,
                isComposing: false,
                hasHigherOverlay: false,
                focusOutsideWorkbench: false,
                openPopover: null,
            }),
        ).toBe("close_workbench");
    });

    test("syncExportSequenceForShotCount auto-enables on 1->N transition and preserves manual opt-out across multi-shot edits", () => {
        expect(syncExportSequenceForShotCount(false, 1, 3)).toBe(true);
        expect(syncExportSequenceForShotCount(true, 3, 1)).toBe(false);
        expect(syncExportSequenceForShotCount(false, 3, 4)).toBe(false);
        expect(syncExportSequenceForShotCount(true, 3, 2)).toBe(true);
    });
});
