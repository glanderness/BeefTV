import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

test("画布边缘自动平移、失焦后空格抓手、与分组框父子完整性", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-drag-focus-frame-harness.tsx"],
        target: "browser",
        define: {
            "process.env.NODE_ENV": '"production"',
            "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production"}',
        },
        plugins: [
            {
                name: "aliases",
                setup(builder) {
                    builder.onResolve({ filter: /^@\// }, (args) => ({
                        path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir),
                    }));
                },
            },
        ],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();

    const server = Bun.serve({
        port: 0,
        fetch: (request) =>
            new URL(request.url).pathname === "/harness.js"
                ? new Response(script, { headers: { "Content-Type": "text/javascript" } })
                : new Response(
                      `<style>html,body,#root{margin:0;width:1200px;height:700px}[data-canvas-viewport]{position:relative;width:100%;height:100%;overflow:hidden}.canvas-world-layer,.canvas-world-raster-layer{position:absolute;transform-origin:0 0}</style><div id=root></div><script type="module" src="/harness.js"></script>`,
                      { headers: { "Content-Type": "text/html" } },
                  ),
    });

    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
    const browser = await chromium.launch({ executablePath, headless: true });

    try {
        const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
        await page.goto(server.url.toString());
        await page.locator("#agent-textarea").waitFor({ timeout: 5000 });

        // 1. 拖动节点停在右侧边缘触发视口自动平移，且节点世界坐标随平移继续前进
        await page.evaluate(() => {
            (window as any).__fixture.reset([
                { id: "n1", type: "video", title: "n1", position: { x: 400, y: 200 }, width: 200, height: 120, metadata: {} },
            ]);
        });
        await page.mouse.move(500, 260);
        await page.mouse.down();
        await page.mouse.move(955, 260, { steps: 10 });
        await page.waitForTimeout(350);
        await page.mouse.up();
        const edgeState = await page.evaluate(() => (window as any).__fixture.getState());
        expect(edgeState.viewport.x).toBeLessThan(-20);
        expect(edgeState.nodes[0].x).toBeGreaterThan(850);

        // 2. 在 textarea / contentEditable 中输入后点击画布空白（框选与抓手模式均生效），立即失焦且空格触发抓手
        for (const boxSelectEnabled of [true, false]) {
            await page.evaluate((enabled) => {
                (window as any).__fixture.setBoxSelectEnabled(enabled);
                (window as any).__fixture.reset([]);
            }, boxSelectEnabled);

            await page.click("#agent-textarea");
            await page.mouse.click(120, 120);
            await page.keyboard.down("Space");
            await page.waitForTimeout(40);
            const ta = await page.evaluate(() => ({
                state: (window as any).__fixture.getState(),
                value: (document.getElementById("agent-textarea") as HTMLTextAreaElement).value,
            }));
            await page.keyboard.up("Space");
            expect(ta.state.activeElementId).not.toBe("agent-textarea");
            expect(ta.state.spacePressedAttr).toBe("true");
            expect(ta.value).toBe("你好");

            await page.click("#agent-contenteditable");
            await page.mouse.click(120, 120);
            await page.keyboard.down("Space");
            await page.waitForTimeout(40);
            const ce = await page.evaluate(() => ({
                state: (window as any).__fixture.getState(),
                text: document.getElementById("agent-contenteditable")?.textContent,
            }));
            await page.keyboard.up("Space");
            expect(ce.state.activeElementId).not.toBe("agent-contenteditable");
            expect(ce.state.spacePressedAttr).toBe("true");
            expect(ce.text).toBe("你好");
        }

        // 3. 拖出分组内最后一个子节点：清空 parentId 并自动清理空分组壳，通知 detachedInfo
        await page.evaluate(() => {
            (window as any).__fixture.reset([
                { id: "frame-1", type: "frame", title: "3 · 视频样品", position: { x: 200, y: 120 }, width: 400, height: 300, metadata: { frame: { collapsed: false, expandedWidth: 400, expandedHeight: 300 } } },
                { id: "child-1", type: "video", title: "3 · 样品", parentId: "frame-1", position: { x: 236, y: 192 }, width: 328, height: 192, metadata: {} },
            ]);
        });
        await page.mouse.move(400, 288);
        await page.mouse.down();
        await page.mouse.move(195, 288, { steps: 10 });
        await page.mouse.up();
        const detachState = await page.evaluate(() => (window as any).__fixture.getState());
        expect(detachState.nodes.find((n: any) => n.id === "frame-1")).toBeUndefined();
        expect(detachState.nodes.find((n: any) => n.id === "child-1")?.parentId).toBeNull();
        expect(detachState.detachedInfo).toEqual({ count: 1, removedEmptyCount: 1 });

        // 4. 分组内含锁定子节点时，阻止拖走分组框本身
        await page.evaluate(() => {
            (window as any).__fixture.reset([
                { id: "frame-1", type: "frame", title: "分组", position: { x: 200, y: 120 }, width: 400, height: 300, metadata: { frame: { collapsed: false, expandedWidth: 400, expandedHeight: 300 } } },
                { id: "child-locked", type: "image", title: "锁定子节点", parentId: "frame-1", position: { x: 410, y: 192 }, width: 160, height: 100, metadata: { locked: true } },
            ]);
        });
        await page.locator('[data-node-id="frame-1"]').waitFor({ timeout: 3000 });
        await page.mouse.move(220, 150);
        await page.mouse.down();
        await page.mouse.move(340, 220, { steps: 8 });
        await page.mouse.up();
        await page.waitForFunction(() => Boolean((window as any).__fixture.getState().blockedReason), { timeout: 3000 });
        const lockedDragState = await page.evaluate(() => (window as any).__fixture.getState());
        expect(lockedDragState.nodes.find((n: any) => n.id === "frame-1")?.x).toBe(200);
        expect(lockedDragState.nodes.find((n: any) => n.id === "child-locked")?.x).toBe(410);
        expect(lockedDragState.blockedReason).toBeTruthy();

        // 5. 锁定分组不接受外来节点拖入，但保留原有未锁定子节点；Space 不劫持非文本 checkbox
        const extra = await page.evaluate(() => ({
            lockedDrop: (window as any).__fixture.checkLockedFrameDrop(),
            refit: (window as any).__fixture.checkRefitParentFrames(),
        }));
        expect(extra.lockedDrop).toEqual({ targetId: null, attachedParentId: null, ownTargetId: "frame-locked" });
        expect(extra.refit.right).toBeGreaterThanOrEqual(824);
        expect(extra.refit.bottom).toBeGreaterThanOrEqual(574);

        await page.focus("#non-text-checkbox");
        await page.keyboard.down("Space");
        await page.waitForTimeout(40);
        const checkboxState = await page.evaluate(() => (window as any).__fixture.getState());
        await page.keyboard.up("Space");
        expect(checkboxState.spacePressedAttr).toBeNull();

        // 6. 多选含锁定子节点的分组 + 其未锁定子节点 + 外部节点时，拖外部节点不会把未锁定子节点拽出分组
        await page.evaluate(() => {
            (window as any).__fixture.reset([
                { id: "frame-1", type: "frame", title: "分组", position: { x: 100, y: 120 }, width: 400, height: 300, metadata: { frame: { collapsed: false, expandedWidth: 400, expandedHeight: 300 } } },
                { id: "child-locked", type: "image", title: "锁定", parentId: "frame-1", position: { x: 130, y: 190 }, width: 120, height: 90, metadata: { locked: true } },
                { id: "child-free", type: "image", title: "未锁定", parentId: "frame-1", position: { x: 280, y: 190 }, width: 120, height: 90, metadata: {} },
                { id: "free-a", type: "image", title: "外部节点", position: { x: 600, y: 190 }, width: 120, height: 90, metadata: {} },
            ]);
            (window as any).__fixture.setSelectedIds(["frame-1", "child-free", "free-a"]);
        });
        await page.mouse.move(660, 235);
        await page.mouse.down();
        await page.mouse.move(760, 235, { steps: 6 });
        await page.mouse.up();
        const multiState = await page.evaluate(() => (window as any).__fixture.getState());
        expect(multiState.nodes.find((n: any) => n.id === "frame-1")?.x).toBe(100);
        expect(multiState.nodes.find((n: any) => n.id === "child-free")?.x).toBe(280);
        expect(multiState.nodes.find((n: any) => n.id === "child-free")?.parentId).toBe("frame-1");
        expect(multiState.nodes.find((n: any) => n.id === "free-a")?.x).toBe(700);
    } finally {
        await browser.close();
        server.stop(true);
    }
});
