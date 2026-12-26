import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import { compileAppStyles, readStyleSheet } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

function noBackdropBlur(page: Page, selector: string) {
    return page.locator(selector).first().evaluate((el) => {
        const s = getComputedStyle(el) as CSSStyleDeclaration & { webkitBackdropFilter?: string };
        return {
            backdropFilter: s.backdropFilter || "none",
            webkitBackdropFilter: s.webkitBackdropFilter || "none",
        };
    });
}

beforeAll(async () => {
    const appCss = await compileAppStyles([
        readStyleSheet("../src/styles/assets-reference-baseline.css"),
    ]);
    const stubs: Record<string, string> = {
        "@/components/layout/beeftv-connection-provider": `
            export function useOptionalBeefTVConnection() {
                return {
                    connection: { state: "disconnected" },
                    connect: () => {
                        window.__beeftvConnectClicks = (window.__beeftvConnectClicks || 0) + 1;
                    },
                };
            }
        `,
    };
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/ux-motion-and-craft-harness.tsx"],
        target: "browser",
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "import.meta.env": "{}",
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [
            {
                name: "ux-motion-craft-stubs",
                setup(builder) {
                    builder.onResolve({ filter: /^\/fonts\// }, (args) => ({
                        path: args.path,
                        external: true,
                    }));
                    builder.onResolve({ filter: /\.mdx\?raw$/ }, (args) => ({
                        path: args.path,
                        namespace: "ux-raw",
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "ux-raw" }, () => ({
                        contents: 'export default "";',
                        loader: "ts",
                    }));
                    builder.onResolve({ filter: /^@\/components\/layout\/beeftv-connection-provider$/ }, (args) => ({
                        path: args.path,
                        namespace: "ux-stub",
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "ux-stub" }, (args) => ({
                        contents: stubs[args.path],
                        loader: "ts",
                        resolveDir: import.meta.dir,
                    }));
                },
            },
        ],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find((output) => output.path.endsWith(".css"))?.text() || "";

    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === "/app.css") return new Response(appCss, { headers: { "Content-Type": "text/css; charset=utf-8" } });
            if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8" } });
            if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
            return new Response(
                '<!doctype html><html class="dark"><meta name="viewport" content="width=device-width,initial-scale=1">'
                + '<link rel="stylesheet" href="/app.css">'
                + '<link rel="stylesheet" href="/harness.css">'
                + '<body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>',
                { headers: { "Content-Type": "text/html; charset=utf-8" } },
            );
        },
    });
    browser = await chromium.launch();
}, 60000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test("command palette animates smoothly on open and exit, avoids mask blur, disambiguates duplicate canvases, and respects reduced motion", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.addInitScript(() => {
            const seen: string[] = [];
            (window as unknown as { __animNames: string[] }).__animNames = seen;
            document.addEventListener("animationstart", (event) => {
                seen.push(event.animationName);
            });
        });
        await page.goto(`${server.url}?section=motion&theme=dark`);
        await page.getByRole("button", { name: "打开命令面板" }).click();

        const dialog = page.getByRole("dialog", { name: "快速切换项目与设置" });
        await dialog.waitFor({ state: "visible" });
        expect(await dialog.getAttribute("data-state")).toBe("open");
        expect(await noBackdropBlur(page, ".workspace-palette-backdrop")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });

        const panelStyle = await page.locator(".workspace-palette-panel").evaluate((el) => {
            const s = getComputedStyle(el);
            return { animationName: s.animationName, timing: s.animationTimingFunction };
        });
        expect(panelStyle.animationName).toBe("workspace-palette-card-in");
        expect(panelStyle.timing).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
        await page.waitForFunction(
            () => (window as unknown as { __animNames: string[] }).__animNames.includes("workspace-palette-card-in"),
            undefined,
            { timeout: 2000 },
        );
        expect(await page.evaluate(() => (window as unknown as { __animNames: string[] }).__animNames))
            .toContain("workspace-palette-card-in");

        const text = await dialog.innerText();
        expect(text).toContain("短片 A · 3 个节点");
        expect(text).toContain("画布 · 0 个节点");
        expect(text).toContain("设置 · MCP");

        await page.keyboard.press("Escape");
        await page.locator('.workspace-palette-backdrop[data-state="closing"]').waitFor({ state: "attached", timeout: 1000 });
        expect(await dialog.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
        await dialog.waitFor({ state: "detached", timeout: 1500 });

        await page.evaluate(() => document.documentElement.classList.add("no-motion"));
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.getByRole("button", { name: "打开命令面板" }).click();
        await dialog.waitFor({ state: "visible" });
        expect(await page.locator(".workspace-palette-panel").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached", timeout: 1000 });

        // Verify light-mode palette uses an opaque surface (never transparent bleed-through) and a dark scrim.
        await page.evaluate(() => document.documentElement.classList.remove("dark"));
        await page.getByRole("button", { name: "打开命令面板" }).click();
        await dialog.waitFor({ state: "visible" });
        const lightPalette = await page.evaluate(() => {
            const bd = document.querySelector(".workspace-palette-backdrop")!;
            const panel = document.querySelector(".workspace-palette-panel")!;
            return {
                backdropBg: getComputedStyle(bd).backgroundColor,
                panelBg: getComputedStyle(panel).backgroundColor,
            };
        });
        expect(lightPalette.panelBg).toBe("rgb(255, 255, 255)");
        expect(lightPalette.backdropBg).not.toContain("0.55");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached", timeout: 1000 });

        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);

test("AppModal uses Chinese close label, spring fade without mask blur, nested Select Escape priority, and topmost global Escape stack", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.addInitScript(() => {
            const seen: string[] = [];
            (window as unknown as { __animNames: string[] }).__animNames = seen;
            document.addEventListener("animationstart", (event) => {
                seen.push(event.animationName);
            });
        });
        await page.goto(`${server.url}?section=motion&theme=dark`);
        await page.getByRole("button", { name: "打开弹窗" }).click();

        const primaryDialog = page.getByRole("dialog", { name: "主弹窗" });
        await primaryDialog.waitFor({ state: "visible" });
        expect(await primaryDialog.locator("[data-slot='modal-close']").getAttribute("aria-label")).toBe("关闭");

        expect(await noBackdropBlur(page, "[data-slot='modal-mask']")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });
        expect(await noBackdropBlur(page, "[data-slot='modal-container']")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });

        await page.evaluate(() => document.body.classList.add("app-spatial-overlays"));
        expect(await noBackdropBlur(page, "[data-slot='modal-mask']")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });

        await page.waitForFunction(
            () => (window as unknown as { __animNames: string[] }).__animNames.includes("app-dialog-fade"),
            undefined,
            { timeout: 2000 },
        );
        expect(await page.evaluate(() => (window as unknown as { __animNames: string[] }).__animNames))
            .toContain("app-dialog-fade");

        // Open nested AntD Select dropdown; Escape must close dropdown first without closing the modal.
        await primaryDialog.locator("[data-slot='select']").click();
        const dropdown = page.locator("[data-slot='select-dropdown'][data-open='true']");
        await dropdown.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await dropdown.waitFor({ state: "hidden" });
        expect(await primaryDialog.isVisible()).toBe(true);

        // Open second stacked modal; Escape closes only the topmost modal.
        await primaryDialog.getByRole("button", { name: "打开二层弹窗" }).click();
        const nestedDialog = page.getByRole("dialog", { name: "二层弹窗" });
        await nestedDialog.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await nestedDialog.waitFor({ state: "hidden" });
        expect(await primaryDialog.isVisible()).toBe(true);

        // Simulate focus escaping outside modal; global Escape listener still closes topmost modal.
        await page.getByTestId("outside-focus").evaluate((el) => (el as HTMLElement).focus());
        await page.keyboard.press("Escape");
        await primaryDialog.waitFor({ state: "hidden" });

        // Regression guard: opening Command Palette over an AppModal and pressing Escape must close ONLY the palette.
        await page.getByRole("button", { name: "打开弹窗" }).click();
        await primaryDialog.waitFor({ state: "visible" });
        await page.getByRole("button", { name: "打开命令面板" }).evaluate((el) => (el as HTMLElement).click());
        const palette = page.getByRole("dialog", { name: "快速切换项目与设置" });
        await palette.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await palette.waitFor({ state: "detached", timeout: 1500 });
        expect(await primaryDialog.isVisible()).toBe(true);

        // Opening Drawer over an AppModal and pressing Escape must close ONLY the drawer.
        await page.getByRole("button", { name: "打开抽屉" }).evaluate((el) => (el as HTMLElement).click());
        const drawer = page.locator("[data-slot='drawer-panel']").first();
        await drawer.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        expect(await primaryDialog.isVisible()).toBe(true);

        // Regression guard: opening an AppModal nested inside an AppDrawer (zIndex 1200 > 1100)
        // must route Escape to the AppModal FIRST without closing the Drawer underneath.
        await page.keyboard.press("Escape");
        await primaryDialog.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "打开抽屉" }).click();
        await drawer.waitFor({ state: "visible" });
        await drawer.getByRole("button", { name: "抽屉内打开弹窗" }).click();
        const drawerModal = page.getByRole("dialog", { name: "抽屉上层弹窗" });
        await drawerModal.waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await drawerModal.waitFor({ state: "hidden" });
        expect(await drawer.isVisible()).toBe(true);
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });

        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);

test("Drawer glides with 260ms spring without blur, workspace content fade avoids harsh dim-flash, sidebar isolates layout, and reduced motion disables animations", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.goto(`${server.url}?section=motion&theme=dark`);

        const sidebarStyle = await page.locator(".app-workspace-sidebar").evaluate((el) => {
            const s = getComputedStyle(el);
            return { contain: s.contain, transitionDuration: s.transitionDuration };
        });
        expect(sidebarStyle.contain).toContain("layout");
        expect(sidebarStyle.contain).toContain("style");
        expect(sidebarStyle.transitionDuration.split(",")[0].trim()).toBe("0.24s");

        await page.getByRole("button", { name: "触发内容渐变" }).click();
        const fadeSpec = await page.evaluate(() => (window as unknown as {
            __lastFadeSpec?: { opacity?: string | number; transform?: string; duration?: number; easing?: string } | null;
        }).__lastFadeSpec);
        expect(fadeSpec).toBeTruthy();
        expect(fadeSpec!.duration).toBe(220);
        expect(fadeSpec!.easing).toBe("ease-out");
        expect(Number(fadeSpec!.opacity)).toBeGreaterThanOrEqual(0.7);
        expect(String(fadeSpec!.transform)).toMatch(/translate3d|matrix/);

        await page.getByRole("button", { name: "打开抽屉" }).click();
        const drawer = page.locator("[data-slot='drawer-panel']").first();
        await drawer.waitFor({ state: "visible" });
        const drawerStyle = await drawer.evaluate((el) => {
            const s = getComputedStyle(el);
            return { duration: s.transitionDuration, timing: s.transitionTimingFunction };
        });
        expect(drawerStyle.duration.split(",")[0].trim()).toBe("0.26s");
        expect(drawerStyle.timing).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
        expect(await noBackdropBlur(page, "[data-slot='drawer-mask']")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });
        expect(await noBackdropBlur(page, "[data-slot='drawer-section']")).toEqual({
            backdropFilter: "none",
            webkitBackdropFilter: "none",
        });

        await page.evaluate(() => document.documentElement.classList.add("no-motion"));
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await drawer.evaluate((el) => getComputedStyle(el).transitionDuration.split(",")[0].trim())).toBe("0s");
        expect(await page.locator(".app-workspace-route-stage").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");

        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "触发内容渐变" }).click();
        const reducedFade = await page.evaluate(() => (window as unknown as { __lastFadeSpec?: unknown }).__lastFadeSpec);
        expect(reducedFade).toBeNull();

        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);

test("timeline fitMode label stays single-line across narrow/standard widths and toggles contain/cover in both themes", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        for (const mode of ["dark", "light"] as const) {
            await page.goto(`${server.url}?section=timeline&theme=${mode}`);
            for (const widthLabel of ["窄栏 260px", "标准 380px"]) {
                await page.getByRole("button", { name: widthLabel }).click();
                const metrics = await page.locator(".timeline-fit-mode > span").first().evaluate((el) => {
                    const s = getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    const container = el.closest(".timeline-properties")!;
                    return {
                        whiteSpace: s.whiteSpace,
                        lineCount: el.getClientRects().length,
                        height: rect.height,
                        overflow: container.scrollWidth > container.clientWidth + 1,
                    };
                });
                expect(metrics.whiteSpace).toBe("nowrap");
                expect(metrics.lineCount).toBe(1);
                expect(metrics.height).toBeLessThanOrEqual(26);
                expect(metrics.overflow).toBe(false);
            }

            await page.getByText("铺满（裁切）").click();
            expect(await page.getByTestId("fit-patch").textContent()).toBe('{"fitMode":"cover"}');
            await page.getByText("适应（留黑边）").click();
            expect(await page.getByTestId("fit-patch").textContent()).toBe("{}");
        }
        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);

test("skills market renders creator-facing 1-line summaries, deduplicates hot cards, and animates compact cards subtly", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.goto(`${server.url}?section=market&theme=dark`);

        const directory = page.locator(".sk-directory");
        expect(await directory.locator("h2").first().innerText()).toBe("更多技能");
        expect(await directory.locator(".sk-card.sk-compact").count()).toBe(2);
        const directoryText = await directory.innerText();
        expect(directoryText).not.toContain("全流程短片制作");
        expect(directoryText).toContain("时间线剪辑交付");
        expect(directoryText).toContain("竖屏预览助手");

        const featuredDesc = page.locator(".sk-feature .sk-desc").first();
        expect(await featuredDesc.innerText()).toBe("从创意或剧本出发，完成分镜、角色定妆、音视频生成和剪辑交付。");
        expect(await featuredDesc.innerText()).not.toContain("当用户希望");
        const descHeight = await featuredDesc.evaluate((el) => el.getBoundingClientRect().height);
        expect(descHeight).toBeGreaterThan(0);
        expect(descHeight).toBeLessThanOrEqual(24);

        const compactTransition = await directory.locator(".sk-card.sk-compact").first()
            .evaluate((el) => getComputedStyle(el).transitionProperty);
        expect(compactTransition).toContain("transform");

        await page.getByRole("textbox", { name: "搜索技能" }).fill("短片");
        expect(await directory.locator("h2").first().innerText()).toBe("全部技能");
        expect(await directory.innerText()).toContain("全流程短片制作");

        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);

test("home login CTA, project library 4-col single-line date, and assets 1-line filenames hold across dark/light themes without overflow", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        for (const mode of ["dark", "light"] as const) {
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.goto(`${server.url}?section=layouts&theme=${mode}`);

            const notice = page.locator(".studio-composer-notice");
            expect(await notice.innerText()).toContain("登录后即可直接使用官方算力开始创作");
            await notice.getByRole("button", { name: "立即登录 BeefTV" }).click();
            await notice.getByRole("button", { name: "或配置自定义 API" }).click();
            const clicks = await page.evaluate(() => ({
                connect: (window as unknown as { __beeftvConnectClicks?: number }).__beeftvConnectClicks ?? 0,
                settings: (window as unknown as { __modelSettingsClicks?: number }).__modelSettingsClicks ?? 0,
            }));
            expect(clicks).toEqual({ connect: 1, settings: 1 });

            const gridCols1440 = await page.locator(".lib-tv-project-page .canvas-collection-grid")
                .evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
            expect(gridCols1440).toBe(4);

            const dateChecks = await page.locator(".libtv-library-card-date").evaluateAll((els) =>
                els.map((el) => ({
                    whiteSpace: getComputedStyle(el).whiteSpace,
                    height: el.getBoundingClientRect().height,
                })),
            );
            expect(dateChecks.length).toBe(5);
            for (const item of dateChecks) {
                expect(item.whiteSpace).toBe("nowrap");
                expect(item.height).toBeLessThanOrEqual(22);
            }

            const assetTitleStyle = await page.locator(".assets-personal-grid:not(.show-names) .asset-collection-body h2")
                .first().evaluate((el) => {
                    const s = getComputedStyle(el) as CSSStyleDeclaration & { webkitLineClamp?: string };
                    return {
                        display: s.display,
                        height: el.getBoundingClientRect().height,
                        lineClamp: s.webkitLineClamp || s.getPropertyValue("-webkit-line-clamp"),
                    };
                });
            expect(assetTitleStyle.display).not.toBe("none");
            expect(assetTitleStyle.height).toBeGreaterThan(0);
            expect(assetTitleStyle.lineClamp).toBe("1");

            const assetDateDisplay = await page.locator(".assets-personal-grid:not(.show-names) .asset-collection-date")
                .first().evaluate((el) => getComputedStyle(el).display);
            expect(assetDateDisplay).toBe("none");

            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

            await page.setViewportSize({ width: 1280, height: 800 });
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

            await page.setViewportSize({ width: 1600, height: 900 });
            const gridCols1600 = await page.locator(".lib-tv-project-page .canvas-collection-grid")
                .evaluate((el) => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
            expect(gridCols1600).toBe(5);
        }
        expect(errors).toEqual([]);
    } finally {
        await page.close();
    }
}, 30000);
