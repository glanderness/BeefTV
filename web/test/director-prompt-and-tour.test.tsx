import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DirectorV2ActorBar } from "@/components/canvas/director-v2/director-v2-actor-bar";
import { DirectorV2CloudPopover, type DirectorCloudPropController } from "@/components/canvas/director-v2/director-v2-cloud-panels";
import { DirectorV2ExportPopover } from "@/components/canvas/director-v2/director-v2-export-popover";
import { syncCustomPropTransforms } from "@/components/canvas/director-v2/director-v2-viewport";
import { InteractiveTourOverlay } from "@/components/canvas/interactive-tour/interactive-tour-overlay";
import { resolveInteractiveTour } from "@/components/canvas/interactive-tour/tour-catalog";
import { useInteractiveTourStore } from "@/components/canvas/interactive-tour/tour-store";
import { buildStageFromPrompt } from "@/lib/director-v2/prompt-stage";
import { compileDirectorStage, defaultStageSpec } from "@/lib/director-v2/compiler";

describe("prompt-to-stage choreography compiler", () => {
    test("compiles Chinese standoff multi-shot prompt into articulated mannequins with 2 shots", () => {
        const { spec, summary } = buildStageFromPrompt("雨夜巷口两人对峙，镜 1 全景推进、镜 2 环绕中景");
        expect(spec.stage.templateId).toBe("street_alley");
        expect(spec.stage.lightingMood).toBe("night");
        expect(spec.stage.actorStyle).toBe("mannequin");
        expect(spec.cast).toHaveLength(2);
        expect(spec.cast[0].pose).toBe("arms_crossed");
        expect(spec.cast[1].pose).toBe("hands_hips");
        expect(spec.shots).toHaveLength(2);
        expect(spec.shots[0].cameraMove).toBe("dolly_in");
        expect(spec.shots[1].cameraMove).toBe("orbit_right");
        expect(summary).toContain("街头巷口");
        expect(summary).toContain("2 镜连贯");
    });

    test("compiles chase prompt with running paths and rear chase camera", () => {
        const { spec } = buildStageFromPrompt("天台广场两人奔跑追逐，镜 1 背后跟拍、镜 2 低角度仰拍");
        expect(spec.stage.templateId).toBe("rooftop_plaza");
        expect(spec.cast.every((c) => c.pose === "run" && Boolean(c.moveTo))).toBe(true);
        expect(spec.shots).toHaveLength(2);
        expect(spec.shots[0].cameraMove).toBe("rear_chase");
        expect(spec.shots[1].angle).toBe("low_angle");
    });

    test("preserves existing reconstructed 3D scene when prompt-staging actors", () => {
        const base = defaultStageSpec("我的实景");
        base.stage.kind = "metric_3d";
        base.stage.depthMapResourceId = "res-depth-1";
        const { spec, summary } = buildStageFromPrompt("咖啡馆两人坐着聊天");
        expect(spec.stage.templateId).toBe("cafe_interior");
        expect(summary).toContain("咖啡馆室内");

        const preserved = buildStageFromPrompt("两人对峙", base);
        expect(preserved.spec.stage.kind).toBe("metric_3d");
        expect(preserved.spec.stage.depthMapResourceId).toBe("res-depth-1");
        expect(preserved.summary).toContain("当前实景空间");
    });
});

describe("interactive animated spotlight tour store & overlay", () => {
    test("resolves builtin & custom tours and steps cleanly", () => {
        const directorTour = resolveInteractiveTour({ tourId: "director_3d" });
        expect(directorTour?.steps.length).toBe(4);
        expect(directorTour?.steps[0].target).toBe("director-prompt-bar");
        expect(directorTour?.steps[3].target).toBe("director-export-btn");

        const customTour = resolveInteractiveTour({
            tourTitle: "自定义演示",
            tourSteps: [
                { target: "director-export-btn", title: "导出到画布", body: "免费导出 3D 白模草稿到画布", gesture: "click" },
            ],
        });
        expect(customTour?.title).toBe("自定义演示");
        expect(customTour?.steps).toHaveLength(1);

        const store = useInteractiveTourStore.getState();
        expect(store.startTour("director_3d", "agent")).toBe(true);
        expect(useInteractiveTourStore.getState().source).toBe("agent");
        expect(useInteractiveTourStore.getState().stepIndex).toBe(0);

        const activeTour = useInteractiveTourStore.getState().activeTour!;
        const html = renderToStaticMarkup(
            <InteractiveTourOverlay previewState={{ activeTour, stepIndex: 0, source: "agent" }} />,
        );
        expect(html).toContain('data-testid="interactive-tour-overlay"');
        expect(html).toContain("助手指引 · 3D 导演片场互动教程");
        expect(html).toContain("第 1 步 · 一句话摆戏或上传实景图");
        expect(html).toContain("1/4");

        useInteractiveTourStore.getState().nextStep();
        expect(useInteractiveTourStore.getState().stepIndex).toBe(1);
        useInteractiveTourStore.getState().prevStep();
        expect(useInteractiveTourStore.getState().stepIndex).toBe(0);
        useInteractiveTourStore.getState().stopTour();
        expect(useInteractiveTourStore.getState().activeTour).toBeNull();
    });
});

describe("DirectorV2ExportPopover, manual character binding & local GLB prop controls", () => {
    test("renders free canvas export popover without in-stage blind cinema render", () => {
        const html = renderToStaticMarkup(
            <DirectorV2ExportPopover
                shotCount={2}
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
        expect(html).toContain("¥0 免费导出");
        expect(html).toContain("30fps MP4");
        expect(html).toContain("立即免费导出到画布");
        expect(html).toContain("云端 AI 动态预演");
        expect(html).not.toContain("原地一键出成片");
    });

    test("renders manual character portrait binding in actor bar", () => {
        const base = defaultStageSpec("对峙");
        base.cast = [
            {
                id: "actor-1",
                name: "主角A",
                colorTag: "blue",
                bodyPreset: "standard_male",
                position: [0, 0, -1],
                facing: "camera",
                pose: "stand",
                characterNodeId: "char-img-1",
            },
        ];
        const compiled = compileDirectorStage(base, base.activeShotId);
        const html = renderToStaticMarkup(
            <DirectorV2ActorBar
                cast={compiled.cast}
                selectedActor={compiled.cast[0]}
                actorStyle="mannequin"
                imageOptions={[{ nodeId: "char-img-1", title: "女主定妆照", url: "https://example.com/char.png" }]}
                readOnly={false}
                onSelectActor={() => {}}
                onAddActor={() => {}}
                onChangeActorStyle={() => {}}
                onUpdateSelectedActor={() => {}}
                onRemoveSelectedActor={() => {}}
                onUploadReferenceImage={async () => null}
                onClose={() => {}}
            />,
        );
        expect(html).toContain('data-testid="director-actor-character-binding"');
        expect(html).toContain("角色定妆图");
        expect(html).toContain("女主定妆照");
        expect(html).toContain("已绑图");
        expect(html).toContain("传定妆图");
    });

    test("renders local GLB upload button and inline prop transform controls", () => {
        const stubController: DirectorCloudPropController = {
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
            uploadingGlb: false,
            confirmingProp: false,
            setConfirmingProp: () => {},
            propNotice: null,
            propError: null,
            glbNotice: null,
            glbError: null,
            handleGenerateProp: async () => {},
            handleUploadGlbFile: async () => {},
        };
        const html = renderToStaticMarkup(
            <DirectorV2CloudPopover
                imageOptions={[]}
                customProps={[
                    {
                        id: "prop-car",
                        name: "复古跑车",
                        preset: "crate",
                        shape: "box",
                        position: [1.2, 0, -2.4],
                        scale: [1.4, 1.4, 1.4],
                        rotationY: 30,
                        glbResourceId: "res-glb-1",
                    },
                ]}
                selectedPropId="prop-car"
                propController={stubController}
                onSelectProp={() => {}}
                onUpdateProp={() => {}}
                onRemoveProp={() => {}}
            />,
        );
        expect(html).toContain('data-testid="director-upload-glb-prop"');
        expect(html).toContain("上传 .glb · ¥0");
        expect(html).toContain('data-testid="director-prop-transform-controls"');
        expect(html).toContain("摆放微调：复古跑车");
        expect(html).toContain("朝向角度");
        expect(html).toContain("30°");
    });

    test("syncCustomPropTransforms converts degrees to radians and ignores fallback boxes", () => {
        const glbHolder = {
            name: "prop:car",
            userData: { isGlbPropHolder: true },
            position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
            scale: { x: 1, y: 1, z: 1, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
            rotation: { y: 0 },
        };
        const fallbackBox = {
            name: "prop:broken",
            userData: {},
            position: { x: 0, y: 0.6, z: -2, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
            scale: { x: 1, y: 1, z: 1, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; } },
            rotation: { y: 0 },
        };
        const fakeStage = {
            getObjectByName(name: string) {
                if (name === "prop:car") return glbHolder;
                if (name === "prop:broken") return fallbackBox;
                return undefined;
            },
        } as unknown as import("three").Object3D;

        const changed = syncCustomPropTransforms(fakeStage, [
            { id: "car", name: "跑车", preset: "crate", shape: "box", position: [2, 0.5, -3], scale: [1.8, 1.8, 1.8], rotationY: 90, glbResourceId: "res-1" },
            { id: "broken", name: "坏模型", preset: "crate", shape: "box", position: [1, 0, -2], scale: [2, 2, 2], rotationY: 45, glbResourceId: "res-2" },
        ]);
        expect(changed).toBe(true);
        expect(glbHolder.position.x).toBe(2);
        expect(glbHolder.position.y).toBe(0.5);
        expect(glbHolder.scale.x).toBe(1.8);
        expect(glbHolder.rotation.y).toBeCloseTo(Math.PI / 2, 5);
        // Fallback box without isGlbPropHolder must stay untouched (no double-scaling or ground clipping)
        expect(fallbackBox.scale.x).toBe(1);
        expect(fallbackBox.position.y).toBe(0.6);
    });
});
