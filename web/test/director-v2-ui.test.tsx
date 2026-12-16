import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DirectorLegacyCard } from "@/components/canvas/director-v2/director-legacy-card";
import { DirectorNodeCard } from "@/components/canvas/director-v2/director-node-card";
import { DirectorV2Workbench } from "@/components/canvas/director-v2/director-v2-workbench";
import { applyMultiCutPreset, buildCloudPrevisPrompt } from "@/services/api/director-cloud";
import { defaultStageSpec } from "@/lib/director-v2/compiler";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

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

    test("DirectorV2Workbench isolates keyboard scope and shows cloud-default + local-free engine selector", () => {
        const spec = defaultStageSpec("夜景追踪");
        const html = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={spec}
                theme={canvasThemes.dark}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(html).toContain('data-director-workbench="true"');
        expect(html).toContain('data-canvas-keyboard-scope="director-workbench"');
        expect(html).toContain("云端 3D 重建（推荐）");
        expect(html).toContain("本地免费深度");
        expect(html).toContain("自由环绕");
        expect(html).toContain('data-testid="director-v2-keyframe-strip"');
        expect(html).toContain("首帧 0s");
        expect(html).toContain("导出精修首帧+视频草稿");
    });

    test("DirectorV2Workbench in Web Edition locks to cloud engine without local fallback UI", () => {
        const spec = defaultStageSpec("网页版片场");
        const html = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={spec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜" }]}
                allowLocalEngine={false}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(html).toContain('data-testid="director-v2-web-cloud-badge"');
        expect(html).toContain("云端 3D 重建");
        expect(html).not.toContain("本地免费深度");
        expect(html).toContain("自由环绕");
        expect(html).toContain("导出精修首帧+视频草稿");
    });

    test("DirectorV2Workbench renders multi-cut presets, WAND Previs draft action, and Hy3D prop panel", () => {
        const base = defaultStageSpec("多机位追逐");
        const multiSpec = applyMultiCutPreset(base, "three_cam_chase");
        expect(multiSpec.shots).toHaveLength(3);
        const previsPrompt = buildCloudPrevisPrompt(multiSpec);
        expect(previsPrompt).toContain("多机位分镜切镜顺序");
        expect(previsPrompt).toContain("镜头1");
        expect(previsPrompt).toContain("镜头3");

        const html = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                projectId="proj-1"
                spec={multiSpec}
                theme={canvasThemes.dark}
                imageOptions={[{ nodeId: "img-1", title: "纽约街景" }]}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(html).toContain("三机位追逐");
        expect(html).toContain("过肩正反打");
        expect(html).toContain("俯拍切近景");
        expect(html).toContain("创建 WAND Previs 草稿");
        expect(html).toContain("生成 3D 道具");
        expect(html).toContain("连贯多镜导出");
    });

    test("DirectorV2Workbench disables mutating and paid actions when readOnly is true", () => {
        const spec = defaultStageSpec("只读片场");
        const html = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                readOnly
                projectId="proj-1"
                spec={spec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考图" }]}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(html).toContain("只读预览");
        expect(html).not.toContain("导出精修首帧+视频草稿");
    });
});
