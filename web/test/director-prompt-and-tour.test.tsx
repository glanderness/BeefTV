import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { DirectorV2RenderPanel } from "@/components/canvas/director-v2/director-v2-render-panel";
import { InteractiveTourOverlay } from "@/components/canvas/interactive-tour/interactive-tour-overlay";
import { resolveInteractiveTour } from "@/components/canvas/interactive-tour/tour-catalog";
import { useInteractiveTourStore } from "@/components/canvas/interactive-tour/tour-store";
import { buildStageFromPrompt } from "@/lib/director-v2/prompt-stage";
import { defaultStageSpec } from "@/lib/director-v2/compiler";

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

        const customTour = resolveInteractiveTour({
            tourTitle: "自定义演示",
            tourSteps: [
                { target: "director-cinema-render", title: "点一键出片", body: "原地生成电影成片", gesture: "click" },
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
        expect(html).toContain("第 1 步 · 一句话自动摆戏");
        expect(html).toContain("1/4");

        useInteractiveTourStore.getState().nextStep();
        expect(useInteractiveTourStore.getState().stepIndex).toBe(1);
        useInteractiveTourStore.getState().prevStep();
        expect(useInteractiveTourStore.getState().stepIndex).toBe(0);
        useInteractiveTourStore.getState().stopTour();
        expect(useInteractiveTourStore.getState().activeTour).toBeNull();
    });
});

describe("DirectorV2RenderPanel in-stage cinema render states", () => {
    test("renders idle style presets, live progress states, done video player, and error recovery", () => {
        const idleHtml = renderToStaticMarkup(
            <DirectorV2RenderPanel
                shotCount={2}
                totalDurationSec={8}
                lightingMood="night"
                exportSequence
                exporting={false}
                readOnly={false}
                imageOptions={[{ nodeId: "img-1", title: "风格图" }]}
                previsModel="wand-vega-previs-1.0-flash"
                renderState={{ stage: "idle" }}
                onChangePrevisModel={() => {}}
                onToggleExportSequence={() => {}}
                onStartInStageRender={() => {}}
                onResetInStageRender={() => {}}
                onRevealCanvasDrafts={() => {}}
                onExportLocalDrafts={() => {}}
                onCreateCloudPrevisDraft={() => {}}
            />,
        );
        expect(idleHtml).toContain("原地一键出成片");
        expect(idleHtml).toContain("电影实拍");
        expect(idleHtml).toContain("雨夜霓虹");
        expect(idleHtml).toContain('data-testid="director-cinema-cost-hint"');
        expect(idleHtml).toContain("约 ¥5–¥16");
        expect(idleHtml).toContain("立即原地出成片");
        expect(idleHtml).toContain("仅导出免费白模到画布（¥0）");

        const doneHtml = renderToStaticMarkup(
            <DirectorV2RenderPanel
                shotCount={2}
                totalDurationSec={8}
                lightingMood="night"
                exportSequence
                exporting={false}
                readOnly={false}
                imageOptions={[]}
                previsModel="wand-vega-previs-1.0-flash"
                renderState={{
                    stage: "done",
                    heroImageUrl: "https://example.com/hero.png",
                    finalVideoUrl: "https://example.com/final.mp4",
                }}
                onChangePrevisModel={() => {}}
                onToggleExportSequence={() => {}}
                onStartInStageRender={() => {}}
                onResetInStageRender={() => {}}
                onRevealCanvasDrafts={() => {}}
                onExportLocalDrafts={() => {}}
            />,
        );
        expect(doneHtml).toContain("https://example.com/final.mp4");
        expect(doneHtml).toContain("下载成片");
        expect(doneHtml).toContain("展开到画布细调");
    });
});
