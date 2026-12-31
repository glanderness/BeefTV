import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DirectorLegacyCard } from "@/components/canvas/director-v2/director-legacy-card";
import { DirectorNodeCard } from "@/components/canvas/director-v2/director-node-card";
import { DirectorV2ActorBar } from "@/components/canvas/director-v2/director-v2-actor-bar";
import {
    DirectorV2CloudPopover,
    DirectorV2ScenePopover,
    type DirectorCloudPropController,
} from "@/components/canvas/director-v2/director-v2-cloud-panels";
import { DirectorV2ExportPopover } from "@/components/canvas/director-v2/director-v2-export-popover";
import { DirectorV2ShotInspector } from "@/components/canvas/director-v2/director-v2-shot-inspector";
import { DirectorV2ShotPreview } from "@/components/canvas/director-v2/director-v2-shot-preview";
import { DirectorV2StatusChips, DirectorV2ViewfinderHud } from "@/components/canvas/director-v2/director-v2-viewfinder-hud";
import {
    DirectorV2Workbench,
    resolveDirectorEscapeAction,
    resolveSequenceShotAtTime,
    syncExportSequenceForShotCount,
} from "@/components/canvas/director-v2/director-v2-workbench";
import { DirectorV2EmptyGuide } from "@/components/canvas/director-v2/director-v2-empty-guide";
import { DirectorV2PipViewfinder } from "@/components/canvas/director-v2/director-v2-pip-viewfinder";
import { applyMultiCutPreset, buildCloudPrevisPrompt } from "@/services/api/director-cloud";
import { compileDirectorStage, defaultStageSpec } from "@/lib/director-v2/compiler";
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
        geometryQuality: "low",
        setGeometryQuality: () => {},
        textureResolution: "4k",
        setTextureResolution: () => {},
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
    test("DirectorNodeCard renders cloud reconstruction badge, two-step export action, and total multi-shot duration", () => {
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
        expect(html).toContain("5s · 24fps");
        expect(html).toContain("进入 3D 片场");
        expect(html).toContain("导出白模 (¥0)");

        const multiSpec = applyMultiCutPreset(defaultStageSpec("多镜动作"), "three_cam_chase");
        const multiHtml = renderToStaticMarkup(
            <DirectorNodeCard
                node={node}
                spec={multiSpec}
                theme={canvasThemes.light}
                onOpen={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(multiHtml).toContain("3 镜 · 8s");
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

    test("DirectorV2Workbench renders full-bleed floating glass HUD with zero native selects/checkboxes/ranges on default view", () => {
        const spec = defaultStageSpec("夜景追踪");
        spec.cast = [{ id: "a1", name: "主角", colorTag: "violet", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }];
        const htmlOpen = renderToStaticMarkup(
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
        expect(htmlOpen).toContain('data-director-workbench="true"');
        expect(htmlOpen).toContain('data-director-theme="dark"');
        expect(htmlOpen).toContain('data-canvas-keyboard-scope="director-workbench"');
        expect(htmlOpen).toContain("director-top-hud-host");
        expect(htmlOpen).toContain("director-top-hud-bar");
        expect(htmlOpen).toContain("absolute inset-0");
        expect(htmlOpen).not.toContain("fixed inset-0");
        expect(htmlOpen).not.toContain('aria-label="收起右侧助手栏"');
        expect(htmlOpen).not.toContain('aria-label="展开右侧助手栏"');
        expect(htmlOpen).toContain("环绕");
        expect(htmlOpen).toContain('data-testid="director-v2-keyframe-strip"');
        expect(htmlOpen).toContain("首帧 0s");
        expect(htmlOpen).toContain("3D 道具");
        expect(htmlOpen).toContain("导出到画布");
        expect(htmlOpen).toContain("1 角色");
        expect(htmlOpen).toContain("镜头参数");
        expect(htmlOpen).toContain('data-testid="director-v2-empty-guide"');
        expect(htmlOpen).toContain("一句话自动摆戏");
        expect(htmlOpen).not.toContain("助手改镜");
        expect(htmlOpen).not.toContain("助手同屏");
        expect(htmlOpen).not.toContain("AI 助手");
        expect(htmlOpen).not.toContain(">实景<");
        expect(htmlOpen).toContain('role="slider"');
        // Zero native form controls anywhere on initial screen
        expect(htmlOpen).not.toContain("<select");
        expect(htmlOpen).not.toContain('type="range"');
        expect(htmlOpen).not.toContain('type="checkbox"');
        // Contextual drawers and popovers stay closed by default
        expect(htmlOpen).not.toContain('data-testid="director-v2-scene-popover"');
        expect(htmlOpen).not.toContain('data-testid="director-v2-cloud-popover"');
        expect(htmlOpen).not.toContain('data-testid="director-v2-export-popover"');
        expect(htmlOpen).not.toContain('data-testid="director-v2-shot-inspector"');
        expect(htmlOpen).not.toContain('data-testid="director-v2-actor-bar"');

        const reconstructedSpec = {
            ...spec,
            stage: { ...spec.stage, kind: "metric_3d" as const, sourceImageNodeId: "img-1" },
        };
        const htmlClosed = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={reconstructedSpec}
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "参考空镜", url: "data:image/png;base64,AA" }]}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(htmlClosed).toContain('data-director-theme="light"');
        expect(htmlClosed).not.toContain('aria-label="展开右侧助手栏"');
        expect(htmlClosed).toContain("实景");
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
        expect(desktopHtml).toContain("w-[min(344px,100%)]");
        expect(desktopHtml).toContain("云端 3D 重建（推荐）");
        expect(desktopHtml).toContain("本地免费深度");
        expect(desktopHtml).not.toContain("色块胶囊");
        expect(desktopHtml).not.toContain("高幅人形");
        expect(desktopHtml).toContain("参考空镜");
        expect(desktopHtml).not.toContain("<select");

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
        expect(readOnlyHtml).toMatch(/<button[^>]*disabled=""[^>]*>参考空镜<\/button>/);
    });

    test("DirectorV2CloudPopover renders plain-language 3D prop & dynamic previs panels, switch control, and readOnly protection", () => {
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
                customProps={[{ id: "p1", name: "复古机车", preset: "crate", position: [0, 0, -2], glbResourceId: "res-glb-1" }]}
                propController={makeStubCloudPropController({
                    confirmingProp: true,
                    propNotice: "已挂入 3D 道具",
                })}
                onUploadReferenceImage={async () => null}
                onRemoveProp={() => {}}
            />,
        );
        expect(html).toContain('data-testid="director-v2-cloud-popover"');
        expect(html).toContain("w-[min(392px,100%)]");
        expect(html).not.toContain('data-testid="director-v2-previs-panel"');
        expect(html).toContain('data-testid="director-v2-hy3d-panel"');
        expect(html).toContain("3D 立体道具（挂入片场）");
        expect(html).toContain("混元快速");
        expect(html).toContain("混元精细");
        expect(html).toContain("豆包精雕");
        expect(html).toContain("精细质感贴图");
        expect(html).toContain("片场内已有 3D 道具（1）");
        expect(html).toContain("复古机车");
        expect(html).not.toContain("生成动态预演草稿");
        expect(html).toContain("¥1.20–¥3.60");
        expect(html).toContain("¥3.00–¥9.00");
        expect(html).toContain("图生 · ¥1.12 起");
        expect(html).toContain('role="switch"');
        expect(html).not.toContain("<select");
        expect(html).toContain("text-amber-700 dark:text-amber-300");
        expect(html).toContain("text-emerald-700 dark:text-emerald-400");

        const seed3dClayHtml = renderToStaticMarkup(
            <DirectorV2CloudPopover
                theme={canvasThemes.dark}
                imageOptions={[]}
                propController={makeStubCloudPropController({
                    hy3dModel: "doubao-seed3d-3.0",
                    propImageNodeId: "",
                    enablePbr: false,
                    geometryQuality: "low",
                    confirmingProp: true,
                })}
                onUploadReferenceImage={async () => null}
            />,
        );
        expect(seed3dClayHtml).toContain("仅参考图");
        expect(seed3dClayHtml).toContain("上传图片");
        expect(seed3dClayHtml).toContain("彩色材质贴图");
        expect(seed3dClayHtml).toContain("关=无贴图素模");
        expect(seed3dClayHtml).toContain('data-testid="director-v2-seed3d-options"');
        expect(seed3dClayHtml).toContain("约 ¥1.12（素模）");
        expect(seed3dClayHtml).toContain("无贴图素模约 ¥1.12");
        expect(seed3dClayHtml).not.toContain('aria-label="3D 道具描述"');

        const seed3dPbrHtml = renderToStaticMarkup(
            <DirectorV2CloudPopover
                theme={canvasThemes.dark}
                imageOptions={[{ nodeId: "img-1", title: "纽约街景" }]}
                propController={makeStubCloudPropController({
                    hy3dModel: "doubao-seed3d-3.0",
                    propImageNodeId: "img-1",
                    enablePbr: true,
                    geometryQuality: "ultra",
                    textureResolution: "8k",
                    confirmingProp: true,
                })}
            />,
        );
        expect(seed3dPbrHtml).toContain("4K");
        expect(seed3dPbrHtml).toContain("8K");
        expect(seed3dPbrHtml).toContain("约 ¥17.44（8K 贴图）");
        expect(seed3dPbrHtml).toContain("含 8K 彩色贴图约 ¥17.44");

        const readOnlyHtml = renderToStaticMarkup(
            <DirectorV2CloudPopover
                theme={canvasThemes.light}
                imageOptions={[{ nodeId: "img-1", title: "纽约街景" }]}
                readOnly
                propController={makeStubCloudPropController()}
            />,
        );
        expect(readOnlyHtml).toMatch(/<input[^>]*disabled=""[^>]*aria-label="3D 道具描述"/);
        expect(readOnlyHtml).toMatch(/<button[^>]*role="switch"[^>]*disabled=""/);
    });

    test("DirectorV2ExportPopover, DirectorV2ShotInspector, and DirectorV2ActorBar render custom cinema controls and readOnly guards", () => {
        const exportHtml = renderToStaticMarkup(
            <DirectorV2ExportPopover
                shotCount={3}
                totalDurationSec={8}
                exportSequence
                exporting={false}
                readOnly={false}
                previsModel="wand-vega-previs-1.0-flash"
                onChangePrevisModel={() => {}}
                onToggleExportSequence={() => {}}
                onExportLocalDrafts={() => {}}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(exportHtml).toContain('data-testid="director-v2-export-popover"');
        expect(exportHtml).toContain('data-testid="director-v2-previs-panel"');
        expect(exportHtml).toContain("3 镜连贯 · 共 8s");
        expect(exportHtml).toContain("立即免费导出到画布");
        expect(exportHtml).toContain("云端 AI 动态预演");
        expect(exportHtml).toContain("约 ¥3–¥5");
        expect(exportHtml).toContain("在画布创建预演视频草稿（暂不扣费）");
        expect(exportHtml).not.toContain("助手全包");

        const multiSpec = applyMultiCutPreset(defaultStageSpec("三镜追逐"), "three_cam_chase");
        const inspectorHtml = renderToStaticMarkup(
            <DirectorV2ShotInspector
                shot={multiSpec.shots[0]}
                shotCount={multiSpec.shots.length}
                readOnly
                onUpdateShot={() => {}}
                onApplyPreset={() => {}}
                onRemoveShot={() => {}}
                onClose={() => {}}
            />,
        );
        expect(inspectorHtml).toContain('data-testid="director-v2-shot-inspector"');
        expect(inspectorHtml).toContain("24mm");
        expect(inspectorHtml).toContain("85mm");
        expect(inspectorHtml).toContain("三机位追逐");
        expect(inspectorHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*24mm/);
        expect(inspectorHtml).toMatch(/<button[^>]*disabled=""[^>]*>大远景<\/button>/);

        const compiled = compileDirectorStage({
            ...multiSpec,
            cast: [{ id: "a1", name: "红衣主角", colorTag: "violet", bodyPreset: "standard_male", position: [0, 0, 0], facing: "camera", pose: "stand" }],
        });
        const actorHtml = renderToStaticMarkup(
            <DirectorV2ActorBar
                cast={compiled.cast}
                selectedActor={compiled.cast[0]}
                actorStyle="capsule"
                readOnly={false}
                onSelectActor={() => {}}
                onAddActor={() => {}}
                onChangeActorStyle={() => {}}
                onUpdateSelectedActor={() => {}}
                onRemoveSelectedActor={() => {}}
                onClose={() => {}}
            />,
        );
        expect(actorHtml).toContain('data-testid="director-v2-actor-bar"');
        expect(actorHtml).toContain("红衣主角");
        expect(actorHtml).toContain('aria-label="角色名称"');
        expect(actorHtml).toContain("色块胶囊");
        expect(actorHtml).toContain("写实人形");
        expect(actorHtml).toContain('aria-label="角色颜色 violet"');
        expect(actorHtml).toContain("#8b5cf6");
        expect(actorHtml).toContain("更多姿态：自然站立");
        expect(actorHtml).toContain('data-testid="director-v2-quick-poses"');
        expect(actorHtml).toContain('aria-label="角色向左移"');
        expect(actorHtml).toContain('aria-label="角色向前移"');
        expect(actorHtml).toContain("看镜头");
    });

    test("DirectorV2Workbench respects readOnly mode on dock controls and error banner", () => {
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
        expect(html).toMatch(/<input[^>]*disabled=""[^>]*aria-label="片场名称"[^>]*value="只读片场"/);
    });

    test("resolveDirectorEscapeAction protects IME, higher overlays, all popovers, and side-by-side Agent focus", () => {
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
        for (const pop of ["scene", "cloud", "export", "shot", "actor"] as const) {
            expect(
                resolveDirectorEscapeAction({
                    defaultPrevented: false,
                    isComposing: false,
                    hasHigherOverlay: false,
                    focusOutsideWorkbench: false,
                    openPopover: pop,
                }),
            ).toBe("close_popover");
        }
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

    test("DirectorV2EmptyGuide (QuickPromptBar), DirectorV2PipViewfinder, and sequence playback helper work cleanly", () => {
        const emptySpec = defaultStageSpec("新片场");
        const emptyWorkbenchHtml = renderToStaticMarkup(
            <DirectorV2Workbench
                open
                spec={emptySpec}
                theme={canvasThemes.dark}
                imageOptions={[]}
                onClose={() => {}}
                onChangeSpec={() => {}}
                onReconstruct={() => {}}
                onExportDrafts={() => {}}
            />,
        );
        expect(emptyWorkbenchHtml).toContain('data-testid="director-v2-empty-guide"');
        expect(emptyWorkbenchHtml).toContain("雨夜巷口对峙");
        expect(emptyWorkbenchHtml).toContain("动画教程");

        const guideHtml = renderToStaticMarkup(
            <DirectorV2EmptyGuide
                isEmptyStage
                readOnly={false}
                onApplyPrompt={() => {}}
                onStartInteractiveTour={() => {}}
                onDismiss={() => {}}
            />,
        );
        expect(guideHtml).toContain("自动摆戏");
        expect(guideHtml).toContain("咖啡馆双人聊");

        const pipHtml = renderToStaticMarkup(
            <DirectorV2PipViewfinder
                canvasRef={{ current: null }}
                hasCameraOverride
                readOnly={false}
                onReturnToCamera={() => {}}
                onResetCameraOverride={() => {}}
            />,
        );
        expect(pipHtml).toContain('data-testid="director-v2-pip-viewfinder"');
        expect(pipHtml).toContain("实时机位画面");
        expect(pipHtml).toContain("拖动蓝色相机或准星直接调机位");
        expect(pipHtml).toContain("还原");

        const shots = [
            { id: "s1", durationSec: 4 },
            { id: "s2", durationSec: 6 },
        ];
        expect(resolveSequenceShotAtTime(shots, 1.5)).toEqual({ shotId: "s1", localTimeSec: 1.5 });
        expect(resolveSequenceShotAtTime(shots, 5.2)).toEqual({ shotId: "s2", localTimeSec: 1.2 });
    });

    test("DirectorV2StatusChips, DirectorV2ViewfinderHud, and DirectorV2ShotPreview enforce adaptive contrast and drawer telemetry hiding", () => {
        const chipsHtml = renderToStaticMarkup(
            <DirectorV2StatusChips
                agentSyncedNotice
                warnings={[{ level: "warn", code: "crowded", message: "角色站位过近" }]}
            />,
        );
        expect(chipsHtml).toContain("助手已同步更新画面");
        expect(chipsHtml).toContain("text-emerald-600 dark:text-emerald-400");
        expect(chipsHtml).toContain("角色站位过近");
        expect(chipsHtml).toContain("text-amber-700 dark:text-amber-300");

        const shot = defaultStageSpec("对比检查").shots[0];
        const hudVisible = renderToStaticMarkup(
            <DirectorV2ViewfinderHud cameraView="camera" activeShot={shot} playheadSec={1.5} hideBottomTelemetry={false} />,
        );
        expect(hudVisible).toContain("mm");

        const hudHidden = renderToStaticMarkup(
            <DirectorV2ViewfinderHud cameraView="camera" activeShot={shot} playheadSec={1.5} hideBottomTelemetry />,
        );
        expect(hudHidden).not.toContain("mm");

        const stripHtml = renderToStaticMarkup(
            <DirectorV2ShotPreview thumbs={{}} playheadSec={0} durationSec={4} onJumpToTime={() => {}} />,
        );
        expect(stripHtml).toContain('data-canvas-no-zoom="true"');
        expect(stripHtml).toContain("var(--director-chip-bg)");
        expect(stripHtml).not.toContain("bg-neutral-900");
    });
});
