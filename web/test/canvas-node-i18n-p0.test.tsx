import { afterEach, describe, expect, test } from "bun:test";
import { useLocaleStore } from "@/i18n";
import { formatInlineCostEstimate, resolveInlineCostDisplay } from "@/lib/generation-cost-estimate";
import { formatGenerationElapsed } from "@/lib/generation-task-display";
import { resolveVideoToolbarSections } from "@/components/canvas/canvas-video-toolbar-tools";
import { buildNodeAgentQuickActions } from "@/components/canvas/canvas-node-agent-actions";
import { videoSizeLabel } from "@/components/video-settings-panel";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function setLocale(locale: "en" | "zh-CN") {
    useLocaleStore.getState().setPreference(locale);
}

afterEach(() => {
    setLocale("zh-CN");
});

describe("canvas node P0 English localization", () => {
    test("normalizes cost estimate strings without double Est. prefix", () => {
        setLocale("en");
        const est = formatInlineCostEstimate({ label: "预计 $0.5", amount: 0.5, currency: "USD" } as any);
        expect(est?.label).toBe("Est. $0.5");
        const unavail = formatInlineCostEstimate({ label: "暂未显示报价", unavailable: true } as any);
        expect(unavail?.label).toBe("Estimate unavailable");
        const refreshing = resolveInlineCostDisplay({
            estimate: { label: "预计 $0.8", amount: 0.8, currency: "USD" } as any,
            previousEstimate: { label: "预计 $0.5", amount: 0.5, currency: "USD" } as any,
            costRefreshing: true,
        });
        expect(refreshing?.tooltip).toBe("Updating, previous: Est. $0.5");
    });

    test("localizes elapsed duration, video settings size, toolbar sections, and quick actions", () => {
        setLocale("en");
        expect(formatGenerationElapsed(65_000)).toBe("1m 5s");
        expect(formatGenerationElapsed(3_660_000)).toBe("1h 1m");
        expect(videoSizeLabel("adaptive")).toBe("Adaptive");
        const sections = resolveVideoToolbarSections({
            containerWidth: 1200,
            registryToolbarTools: [
                { id: "extractFrames", label: "Extract", icon: null, onClick: () => {}, group: "video", order: 1 } as any,
                { id: "cropVideo", label: "Crop", icon: null, onClick: () => {}, group: "video", order: 2 } as any,
                { id: "ai-upscale", label: "Upscale", icon: null, onClick: () => {}, group: "video", order: 3 } as any,
            ],
            onExtractVideoFrames: () => {},
        });
        expect(sections.inlineKeyframeTools.map((tool) => tool.label)).toEqual([
            "Capture Current Frame",
            "Capture First Frame",
            "Capture Last Frame",
        ]);
        for (const tool of sections.videoProcessingTools) {
            expect(/[\u4e00-\u9fff]/.test(tool.section || "")).toBe(false);
        }
        const node: CanvasNodeData = {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "Shot 1",
            position: { x: 0, y: 0 },
            width: 400,
            height: 225,
            metadata: {},
        };
        const labels = buildNodeAgentQuickActions(node).map((item) => item.label);
        expect(labels.length).toBeGreaterThan(0);
        for (const label of labels) {
            expect(/[\u4e00-\u9fff]/.test(label)).toBe(false);
        }
    });

    test("preserves zh-CN defaults unchanged and restores on en -> zh-CN switch", () => {
        setLocale("en");
        expect(formatInlineCostEstimate({ label: "暂未显示报价", text: "暂时没拉到价格，仍可直接提交（按官方当前价格扣费）；想先确认价格可稍后再试", unavailable: true } as any)?.label).toBe("Estimate unavailable");
        setLocale("zh-CN");
        expect(formatGenerationElapsed(65_000)).toBe("1分5秒");
        expect(videoSizeLabel("adaptive")).toBe("自适应");
        const est = formatInlineCostEstimate({ label: "预计 $0.5", amount: 0.5, currency: "USD" } as any);
        expect(est?.label).toBe("预计 $0.5");
        const unavail = formatInlineCostEstimate({ label: "暂未显示报价", text: "暂时没拉到价格，仍可直接提交（按官方当前价格扣费）；想先确认价格可稍后再试", unavailable: true } as any);
        expect(unavail?.label).toBe("暂未显示报价");
    });
});
