import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { readAppGlobalsSource } from "./helpers/app-styles";

test("视口裁剪持续更新，倍率仅在手势结束提交且保持准确几何", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-viewport-controller-harness.tsx"], target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production"}' },
        plugins: [{ name: "aliases", setup(builder) { builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) })); } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();
    const properties = readAppGlobalsSource().match(/@property --canvas-(?:live-|committed-)[\s\S]*?\n}/g)?.join("\n") || "";
    const server = Bun.serve({ port: 0, fetch: (request) => new URL(request.url).pathname === "/harness.js"
        ? new Response(script, { headers: { "Content-Type": "text/javascript" } })
        : new Response(`<style>${properties} html,body,#root{margin:0;width:800px;height:600px}[data-canvas-viewport]{position:relative;width:100%;height:100%;overflow:hidden}.canvas-world-layer,.canvas-world-raster-layer{position:absolute;transform-origin:0 0}.canvas-world-raster-layer{transform:scale(var(--canvas-committed-scale))}</style><div id=root></div><script type="module" src="/harness.js"></script>`, { headers: { "Content-Type": "text/html" } }) });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path) => path && existsSync(path));
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
        const page = await browser.newPage();
        page.on("pageerror", (error) => console.error(error.message));
        await page.goto(server.url.toString());
        await page.locator("#node").waitFor({ timeout: 5000 });
        const result = await page.evaluate(async () => {
            const probe = () => (window as unknown as { viewportProbe(): any }).viewportProbe();
            const container = document.querySelector("[data-canvas-viewport]")!;
            const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
            const wheel = (deltaX: number, deltaY: number, ctrlKey = false) => container.dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY, ctrlKey, clientX: 350, clientY: 220, bubbles: true, cancelable: true }));
            await wait(80);
            const initial = probe();
            wheel(30, 15);
            await wait(80);
            const pan = probe();
            wheel(0, -3, true);
            await wait(80);
            const smallZoom = probe();
            wheel(0, -240, true);
            await wait(80);
            // 1.37× 只靠世界层 transform 拉伸，不重新提交节点倍率。
            const midZoom = probe();
            wheel(0, -160, true);
            await wait(80);
            const rebase = probe();
            const before = document.querySelector("#node")!.getBoundingClientRect().toJSON();
            await wait(180);
            const ended = probe();
            const after = document.querySelector("#node")!.getBoundingClientRect().toJSON();
            wheel(0, 620, true);
            await wait(80);
            const zoomOutAboveLod = probe();
            await wait(180);
            return { initial, pan, smallZoom, midZoom, rebase, ended, zoomOutAboveLod, before, after };
        });
        expect(result.pan.virtualizationViewport.x).toBe(-30);
        expect(result.pan.viewport.x).toBe(0);
        expect(result.pan.nodeRenders).toBe(result.initial.nodeRenders);
        expect(result.smallZoom.live.k).toBeGreaterThan(1);
        expect(result.smallZoom.viewport.k).toBe(1);
        expect(result.smallZoom.nodeRenders).toBe(result.initial.nodeRenders);
        expect(result.midZoom.live.k).toBeGreaterThan(1.25);
        expect(result.midZoom.viewport.k).toBe(1);
        expect(result.midZoom.nodeRenders).toBe(result.initial.nodeRenders);
        expect(result.rebase.live.k).toBeGreaterThan(1.6);
        expect(result.rebase.viewport.k).toBe(1);
        expect(result.rebase.nodeRenders).toBe(result.initial.nodeRenders);
        // 大幅放大也不提交 DOM 倍率；裁剪与最终提交继续正常工作。
        expect(result.rebase.virtualizationViewport).not.toBeNull();
        expect(result.ended.virtualizationViewport).toBeNull();
        expect(result.ended.viewport).toEqual(result.ended.live);
        // 缩小超出预渲染边距时，视口裁剪在手势中途刷新以补齐新进入视野的卡片，同时不重绘已挂载节点。
        expect(result.zoomOutAboveLod.live.k).toBeLessThan(1);
        expect(result.zoomOutAboveLod.virtualizationViewport?.k).toBeCloseTo(result.zoomOutAboveLod.live.k, 4);
        expect(result.zoomOutAboveLod.nodeRenders).toBe(result.ended.nodeRenders);
        expect(result.after.x).toBeCloseTo(result.before.x, 2);
        expect(result.after.y).toBeCloseTo(result.before.y, 2);
        expect(result.after.width).toBeCloseTo(result.before.width, 2);
        expect(result.ended.actionContextCount).toBe(1);
        // 恢复保存的视口后持续平移：新页面里裁剪基准还是初始化时的 100%，加载画布把视口直接恢复成 200%。
        // 向左平移时，视野在旧的 100% 窗口里，但已挂载的只有 200% 那一小块；必须照常刷新，不能等手势结束。
        await page.reload();
        await page.locator("#node").waitFor({ timeout: 5000 });
        const restored = await page.evaluate(async () => {
            const w = window as unknown as { viewportProbe(): any; restoreViewport(next: { x: number; y: number; k: number }): void };
            const container = document.querySelector("[data-canvas-viewport]")!;
            const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
            await wait(80);
            w.restoreViewport({ x: 0, y: 0, k: 2 });
            await wait(80);
            const refreshes: number[] = [];
            for (let i = 0; i < 6; i++) {
                container.dispatchEvent(new WheelEvent("wheel", { deltaX: 100, deltaY: 0, clientX: 350, clientY: 220, bubbles: true, cancelable: true }));
                await wait(70);
                refreshes.push(w.viewportProbe().virtualizationViewport?.x ?? Number.NaN);
            }
            return { refreshes, live: w.viewportProbe().live, actionContextCount: w.viewportProbe().actionContextCount };
        });
        expect(restored.live).toEqual({ x: -600, y: 0, k: 2 });
        expect(restored.actionContextCount).toBe(1);
        expect(restored.refreshes.some(Number.isFinite)).toBe(true);
        expect(restored.refreshes.at(-1)).toBeLessThanOrEqual(-400);
        const scoped = await page.evaluate(() => (window as any).scopedScaleProbe());
        expect(scoped.first.titleWidth).toBeCloseTo(100, 2);
        expect(scoped.first.inverse.trim()).toBe("20");
        expect(scoped.first.unrelated.trim()).toBe("1");
        expect(scoped.lateInverse.trim()).toBe("20");
        expect(scoped.lodPinnedInverse.trim()).toBe("12.5");
        expect(scoped.lodUnpinnedInverse.trim()).toBe("20");
        expect(scoped.next.titleWidth).toBeCloseTo(100, 2);
        expect(scoped.next.inverse.trim()).toBe("10");
        expect(scoped.next.selectionInverse.trim()).toBe("10");

        // PR 1 camera sovereignty: default follow preserves k=0.11; explicit fit (Agent Follow) zooms in.
        await page.reload();
        await page.locator("#node").waitFor({ timeout: 5000 });
        const sovereignty = await page.evaluate(async () => {
            const w = window as unknown as {
                viewportProbe(): any;
                restoreViewport(next: { x: number; y: number; k: number }): void;
                setNodesForProbe(next: any[]): void;
                followProbe(ids: string[], options?: any): boolean;
            };
            const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
            const nodes = [
                { id: "in-view", type: "image", title: "in-view", position: { x: 100, y: 100 }, width: 640, height: 360 },
                { id: "off-view", type: "image", title: "off-view", position: { x: 10000, y: 100 }, width: 640, height: 360 },
                { id: "oversized", type: "image", title: "oversized", position: { x: 0, y: 0 }, width: 2400, height: 1200 },
            ];
            w.setNodesForProbe(nodes);
            w.restoreViewport({ x: 200, y: 150, k: 0.11 });
            await wait(80);
            let inViewCompleted = false;
            w.followProbe(["in-view"], { durationMs: 120, onComplete: () => { inViewCompleted = true; } });
            await wait(120);
            const afterInView = w.viewportProbe().live;

            w.followProbe(["off-view"], { durationMs: 120 });
            await wait(320);
            const afterOffView = w.viewportProbe().live;

            w.restoreViewport({ x: 0, y: 0, k: 1 });
            await wait(80);
            w.followProbe(["oversized"], { durationMs: 120 });
            await wait(320);
            const afterOversized = w.viewportProbe().live;

            w.restoreViewport({ x: 200, y: 150, k: 0.11 });
            await wait(80);
            w.followProbe(["in-view"], { zoomPolicy: "fit", durationMs: 120 });
            await wait(320);
            const afterAgentFit = w.viewportProbe().live;

            return { inViewCompleted, afterInView, afterOffView, afterOversized, afterAgentFit };
        });
        expect(sovereignty.inViewCompleted).toBe(true);
        expect(sovereignty.afterInView).toEqual({ x: 200, y: 150, k: 0.11 });
        expect(sovereignty.afterOffView.k).toBeCloseTo(0.11, 4);
        expect(sovereignty.afterOffView.x).toBeLessThan(200);
        expect(sovereignty.afterOversized.k).toBeLessThan(0.5);
        expect(sovereignty.afterAgentFit.k).toBeGreaterThan(0.5);
    } finally { await browser.close(); server.stop(true); }
}, 30000);
