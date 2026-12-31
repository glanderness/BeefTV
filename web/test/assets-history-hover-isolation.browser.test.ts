import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { parseAssetRecord } from "../src/lib/asset-record";
import { compileAppStyles } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/assets-history-hover-harness.tsx"],
        target: "browser",
        external: ["/fonts/*"],
        loader: { ".mdx": "text" },
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "source",
            setup(builder) {
                builder.onResolve({ filter: /\.mdx\?raw$/ }, args => ({
                    path: Bun.resolveSync(args.path.slice(0, -4), args.resolveDir),
                }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = await compileAppStyles([await build.outputs.find((output) => output.path.endsWith(".css"))!.text()]);
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const url = new URL(request.url);
            if (url.pathname === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            if (url.pathname.startsWith("/api/")) return Response.json({ code: 0, data: {}, msg: "ok" });
            return new Response(`<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`, { headers: { "Content-Type": "text/html" } });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    server?.stop(true);
    await browser?.close();
}, 30_000);

async function openHarness(viewport = { width: 1280, height: 900 }, search = ""): Promise<Page> {
    const page = await browser.newPage({ viewport });
    await page.goto(new URL(search, server.url).toString());
    await page.locator("#assets-history-scope .generation-history-card").waitFor();
    return page;
}

test("canvas picker HistoryTaskCard keeps role-based cursor without inheriting assets-page hover lift, border, or unscoped pointer override", async () => {
    const page = await openHarness();
    try {
        const shellPaddingTop = await page.evaluate(() => getComputedStyle(document.querySelector("#assets-history-scope .app-workspace-shell")!).paddingTop);
        expect(shellPaddingTop).toBe("0px");

        await page.hover("#css-cursor-probe");
        await page.waitForTimeout(240);
        const probeHover = await page.evaluate(() => {
            const style = getComputedStyle(document.querySelector("#css-cursor-probe")!);
            return { cursor: style.cursor, transform: style.transform, transitionProperty: style.transitionProperty };
        });
        expect(probeHover).toEqual({ cursor: "auto", transform: "none", transitionProperty: "all" });

        const pickerCard = '#canvas-picker-scope article.generation-history-card[aria-disabled="false"]';
        const pickerRestingBorder = await page.evaluate((sel) => getComputedStyle(document.querySelector(sel)!).borderTopColor, pickerCard);
        await page.hover(pickerCard);
        await page.waitForTimeout(240);
        const pickerHover = await page.evaluate((sel) => {
            const style = getComputedStyle(document.querySelector(sel)!);
            return { cursor: style.cursor, borderTopColor: style.borderTopColor, transform: style.transform, transitionProperty: style.transitionProperty };
        }, pickerCard);
        expect(pickerHover).toEqual({ cursor: "pointer", borderTopColor: pickerRestingBorder, transform: "none", transitionProperty: "all" });

        await page.focus(pickerCard);
        await page.waitForTimeout(240);
        const pickerFocus = await page.evaluate((sel) => {
            const style = getComputedStyle(document.querySelector(sel)!);
            return { cursor: style.cursor, borderTopColor: style.borderTopColor, transform: style.transform };
        }, pickerCard);
        expect(pickerFocus).toEqual({ cursor: "pointer", borderTopColor: pickerRestingBorder, transform: "none" });

        const selectingPickerCard = '#canvas-picker-scope article.generation-history-card[aria-disabled="true"]';
        await page.hover(selectingPickerCard);
        await page.waitForTimeout(240);
        const selectingHover = await page.evaluate((sel) => {
            const style = getComputedStyle(document.querySelector(sel)!);
            return { cursor: style.cursor, transform: style.transform };
        }, selectingPickerCard);
        expect(selectingHover).toEqual({ cursor: "not-allowed", transform: "none" });

        await page.hover("#assets-history-scope .generation-history-card");
        await page.waitForTimeout(240);
        const assetsHover = await page.evaluate(() => {
            const style = getComputedStyle(document.querySelector("#assets-history-scope .generation-history-card")!);
            return {
                cursor: style.cursor,
                transform: style.transform,
                transitionProperty: style.transitionProperty,
                borderTopColor: style.borderTopColor,
            };
        });
        expect(assetsHover).toEqual({
            cursor: "pointer",
            transform: "matrix(1, 0, 0, 1, 0, -1)",
            transitionProperty: "border-color, transform",
            borderTopColor: "rgb(116, 116, 116)",
        });
    } finally {
        await page.close();
    }
}, 30_000);

test("real AssetsPage filter button and content padding rely on semantic classes before and after DOM prepend", async () => {
    const desktop = await openHarness({ width: 1280, height: 900 });
    try {
        const desktopMetrics = await desktop.evaluate(() => {
            const button = document.querySelector('#assets-personal-scope button[aria-label="筛选资产"]') as HTMLButtonElement;
            const hasStableClass = button.classList.contains("assets-filter-toggle-button");
            const beforeMutate = getComputedStyle(button);
            const widthBefore = beforeMutate.width;
            const marginLeftBefore = beforeMutate.marginLeft;
            button.setAttribute("aria-label", "Filter assets");
            const afterMutate = getComputedStyle(button);

            const assetsPage = document.querySelector("#assets-personal-scope .assets-library-page") as HTMLElement;
            const content = assetsPage.querySelector(":scope > .app-section-page-content") as HTMLElement;
            const untouchedStyle = getComputedStyle(content);
            const untouched = { paddingLeft: untouchedStyle.paddingLeft, paddingRight: untouchedStyle.paddingRight };

            const banner = document.createElement("div");
            banner.textContent = "banner";
            assetsPage.prepend(banner);
            const afterPrependStyle = getComputedStyle(content);
            const bannerStyle = getComputedStyle(banner);
            const rail = assetsPage.querySelector(".assets-library-source-rail");
            const switcher = assetsPage.querySelector(".assets-source-switcher");
            return {
                hasStableClass,
                widthBefore,
                marginLeftBefore,
                widthAfter: afterMutate.width,
                marginLeftAfter: afterMutate.marginLeft,
                untouched,
                afterPrepend: { paddingLeft: afterPrependStyle.paddingLeft, paddingRight: afterPrependStyle.paddingRight },
                bannerPadding: {
                    top: bannerStyle.paddingTop,
                    right: bannerStyle.paddingRight,
                    bottom: bannerStyle.paddingBottom,
                    left: bannerStyle.paddingLeft,
                },
                bannerMatchesFullPageWidth: Math.round(banner.getBoundingClientRect().width) === assetsPage.clientWidth,
                contentMatchesFullPageWidth: Math.round(content.getBoundingClientRect().width) === assetsPage.clientWidth,
                railRemoved: rail === null,
                switcherPresent: Boolean(switcher),
            };
        });
        expect(desktopMetrics).toEqual({
            hasStableClass: true,
            widthBefore: "38px",
            marginLeftBefore: "-2px",
            widthAfter: "38px",
            marginLeftAfter: "-2px",
            untouched: { paddingLeft: "40px", paddingRight: "40px" },
            afterPrepend: { paddingLeft: "40px", paddingRight: "40px" },
            bannerPadding: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
            bannerMatchesFullPageWidth: true,
            contentMatchesFullPageWidth: true,
            railRemoved: true,
            switcherPresent: true,
        });
    } finally {
        await desktop.close();
    }

    const mobile = await openHarness({ width: 390, height: 844 });
    try {
        const mobileMetrics = await mobile.evaluate(() => {
            const assetsPage = document.querySelector("#assets-personal-scope .assets-library-page") as HTMLElement;
            const content = assetsPage.querySelector(":scope > .app-section-page-content") as HTMLElement;
            const untouchedStyle = getComputedStyle(content);
            const untouched = { paddingLeft: untouchedStyle.paddingLeft, paddingRight: untouchedStyle.paddingRight };

            const banner = document.createElement("div");
            banner.textContent = "banner";
            assetsPage.prepend(banner);
            const afterPrependStyle = getComputedStyle(content);
            const bannerStyle = getComputedStyle(banner);
            return {
                untouched,
                afterPrepend: { paddingLeft: afterPrependStyle.paddingLeft, paddingRight: afterPrependStyle.paddingRight },
                bannerPadding: {
                    top: bannerStyle.paddingTop,
                    right: bannerStyle.paddingRight,
                    bottom: bannerStyle.paddingBottom,
                    left: bannerStyle.paddingLeft,
                },
                bannerMatchesFullPageWidth: Math.round(banner.getBoundingClientRect().width) === assetsPage.clientWidth,
            };
        });
        expect(mobileMetrics).toEqual({
            untouched: { paddingLeft: "20px", paddingRight: "20px" },
            afterPrepend: { paddingLeft: "20px", paddingRight: "20px" },
            bannerPadding: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
            bannerMatchesFullPageWidth: true,
        });
    } finally {
        await mobile.close();
    }

    const wide = await openHarness({ width: 1600, height: 900 });
    try {
        const wideMetrics = await wide.evaluate(() => {
            const assetsPage = document.querySelector("#assets-personal-scope .assets-library-page") as HTMLElement;
            const content = assetsPage.querySelector(":scope > .app-section-page-content") as HTMLElement;

            const banner = document.createElement("div");
            banner.textContent = "wide-banner";
            banner.style.color = "rgb(12, 34, 56)";
            content.style.color = "rgb(12, 34, 56)";
            assetsPage.prepend(banner);

            const bannerLightColor = getComputedStyle(banner).color;
            const contentLightColor = getComputedStyle(content).color;
            const bannerWidth = Math.round(banner.getBoundingClientRect().width);
            const assetsPageWidth = assetsPage.clientWidth;

            document.documentElement.classList.add("dark");
            const bannerDarkColor = getComputedStyle(banner).color;
            const contentDarkColor = getComputedStyle(content).color;
            document.documentElement.classList.remove("dark");

            const shell = document.querySelector("#assets-personal-scope .app-workspace-shell") as HTMLElement;
            const studioMain = document.createElement("main");
            studioMain.className = "app-section-page studio-collection-page lib-tv-project-page";
            const studioBanner = document.createElement("div");
            studioBanner.textContent = "studio-banner";
            const studioContent = document.createElement("div");
            studioContent.className = "app-section-page-content";
            studioContent.textContent = "studio-content";
            studioMain.append(studioBanner, studioContent);
            shell.appendChild(studioMain);

            const realBannerStyle = getComputedStyle(studioBanner);
            const realContentStyle = getComputedStyle(studioContent);
            const studioRealMetrics = {
                bannerPaddingTop: realBannerStyle.paddingTop,
                bannerPaddingLeft: realBannerStyle.paddingLeft,
                bannerPaddingBottom: realBannerStyle.paddingBottom,
                bannerMatchesFullWidth: Math.round(studioBanner.getBoundingClientRect().width) === studioMain.clientWidth,
                contentPaddingLeft: realContentStyle.paddingLeft,
                contentPaddingBottom: realContentStyle.paddingBottom,
            };

            studioMain.className = "studio-collection-page";
            const standaloneBannerStyle = getComputedStyle(studioBanner);
            const standaloneContentStyle = getComputedStyle(studioContent);
            const studioStandaloneMetrics = {
                bannerPaddingTop: standaloneBannerStyle.paddingTop,
                bannerMatchesFullWidth: Math.round(studioBanner.getBoundingClientRect().width) === studioMain.clientWidth,
                contentPaddingTop: standaloneContentStyle.paddingTop,
                contentWidth: Math.round(studioContent.getBoundingClientRect().width),
            };
            studioMain.remove();

            return {
                assetsPageWidthIsWide: assetsPageWidth > 1500,
                bannerMatchesFullPageWidth: bannerWidth === assetsPageWidth,
                bannerLightColor,
                contentOverriddenInLight: contentLightColor !== "rgb(12, 34, 56)",
                bannerDarkColor,
                contentOverriddenInDark: contentDarkColor !== "rgb(12, 34, 56)",
                studioRealMetrics,
                studioStandaloneMetrics,
            };
        });
        expect(wideMetrics).toEqual({
            assetsPageWidthIsWide: true,
            bannerMatchesFullPageWidth: true,
            bannerLightColor: "rgb(12, 34, 56)",
            contentOverriddenInLight: true,
            bannerDarkColor: "rgb(12, 34, 56)",
            contentOverriddenInDark: true,
            studioRealMetrics: {
                bannerPaddingTop: "0px",
                bannerPaddingLeft: "0px",
                bannerPaddingBottom: "0px",
                bannerMatchesFullWidth: true,
                contentPaddingLeft: "40px",
                contentPaddingBottom: "40px",
            },
            studioStandaloneMetrics: {
                bannerPaddingTop: "0px",
                bannerMatchesFullWidth: true,
                contentPaddingTop: "24px",
                contentWidth: 1480,
            },
        });
    } finally {
        await wide.close();
    }
}, 30_000);

test("asset menus stay anchored from the first visible frame through final alignment", async () => {
    const page = await openHarness();
    try {
        await page.evaluate(() => document.body.classList.add("app-spatial-overlays"));
        for (const selector of [".assets-source-more-trigger", ".assets-sort-trigger", ".collection-header-create"]) {
            const trigger = page.locator(`#assets-personal-scope ${selector}`);
            await trigger.hover();
            const positions = await trigger.evaluate(async (button) => {
                const anchor = button.getBoundingClientRect();
                const frames: Array<{ x: number; y: number; below: boolean }> = [];
                const start = performance.now();
                let firstVisibleAt = 0;
                (button as HTMLButtonElement).click();
                do {
                    await new Promise(requestAnimationFrame);
                    const popup = document.querySelector<HTMLElement>("[data-slot='dropdown'][data-open='true']");
                    if (!popup || !popup.offsetWidth || Number(getComputedStyle(popup).opacity) === 0) continue;
                    if (!firstVisibleAt) firstVisibleAt = performance.now();
                    const rect = popup.getBoundingClientRect();
                    frames.push({ x: rect.x, y: rect.y, below: rect.top >= anchor.bottom - 1 });
                } while (
                    performance.now() - start < 2500
                    && (!firstVisibleAt || frames.length < 2 || performance.now() - firstVisibleAt < 200)
                );
                return frames;
            });
            const menu = page.getByRole("menu");
            expect(await menu.evaluate(node => {
                const style = getComputedStyle(node);
                return [style.borderRadius, style.padding, style.fontSize];
            })).toEqual(["12px", "6px", "13px"]);
            expect((await menu.getByRole(selector === ".assets-sort-trigger" ? "menuitemradio" : "menuitem").first().boundingBox())?.height).toBe(34);
            expect(positions.length).toBeGreaterThan(1);
            expect(positions.every((frame) => frame.below)).toBe(true);
            for (const axis of ["x", "y"] as const) {
                const values = positions.map((frame) => frame[axis]);
                expect(Math.max(...values) - Math.min(...values)).toBeLessThan(0.5);
            }
            await trigger.click();
            await page.locator("[data-slot='dropdown'][data-open='true']:visible").waitFor({ state: "hidden", timeout: 2000 });
        }
    } finally {
        await page.close();
    }
}, 15_000);

test("asset cards share light selection controls and action tooltips", async () => {
    const page = await openHarness();
    try {
        page.setDefaultTimeout(2000);
        for (const [selector, hints] of [
            ["#assets-personal-scope .asset-library-card", ["去创作", "永久删除", "更多操作"]],
            ["#assets-history-scope .generation-history-card", ["存入资产库", "下载", "永久删除"]],
        ] as const) {
            const card = page.locator(selector).first();
            await card.hover();
            const check = card.getByRole("checkbox");
            const style = () => check.evaluate(el => getComputedStyle(el).backgroundColor);
            expect(await style()).toBe("rgba(255, 255, 255, 0.32)");
            for (const [index, hint] of hints.entries()) {
                await card.getByRole("group").getByRole("button").nth(index).hover();
                await page.getByRole("tooltip").filter({ hasText: hint }).waitFor();
            }
            await check.hover();
            await page.getByRole("tooltip").filter({ hasText: "选择素材" }).waitFor();
            await check.press("Space");
            await check.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
            expect(await check.isChecked()).toBe(true);
            expect(await style()).toBe("rgb(255, 255, 255)");
            await check.press("Space");
            expect(await check.isChecked()).toBe(false);
            expect(await page.getByRole("dialog").count()).toBe(0);
        }
    } finally {
        await page.close();
    }
}, 15_000);

test("history offers time sorting and confirms single deletion beside the card without opening preview", async () => {
    const page = await openHarness();
    try {
        const history = page.locator("#assets-history-scope");
        const sort = history.getByRole("button", { name: /资产排序/ });
        await sort.click();
        await page.getByRole("menuitemradio", { name: "时间正序" }).click();
        expect(await sort.getAttribute("aria-label")).toBe("资产排序，时间正序");
        await page.getByRole("menu").waitFor({ state: "hidden" });
        await history.locator(".generation-history-card").hover();
        await history.getByRole("button", { name: "永久删除 资产历史卡片" }).click();
        const popover = page.locator(".asset-delete-confirm-content");
        expect(await popover.textContent({ timeout: 2500 })).toContain("仍被画布或任务引用");
        await popover.getByRole("button", { name: /取\s*消/ }).click();
        await popover.waitFor({ state: "hidden" });
        expect(await page.getByRole("dialog").count()).toBe(0);
    } finally {
        await page.close();
    }
}, 15_000);

test("personal grid matches history tiles and keeps selection and rename available", async () => {
    const page = await openHarness();
    try {
        const personal = page.locator("#assets-personal-scope");
        const cards = personal.locator(".asset-library-card");
        const first = cards.first();
        expect(await cards.count()).toBe(3);
        expect(await personal.locator(".assets-personal-day").allTextContents()).toEqual(["2026-11-16", "2026-11-15"]);
        const history = await page.locator("#assets-history-scope .generation-history-card").first().boundingBox();
        const tile = await first.boundingBox();
        const cover = await first.locator(".assets-cover").boundingBox();
        expect(tile?.width).toBe(history?.width);
        expect(Math.abs((cover?.height ?? 0) - (history?.height ?? 0))).toBeLessThanOrEqual(2);
        expect((tile?.height ?? 0)).toBeGreaterThan(history?.height ?? 0);
        expect((tile?.height ?? 0) - (history?.height ?? 0)).toBeLessThanOrEqual(36);
        expect((await cards.nth(1).boundingBox())!.x - tile!.x - tile!.width).toBe(12);
        await first.locator(".assets-cover-link").focus();
        await first.locator(".assets-select-check").check();
        expect(await personal.getByRole("toolbar", { name: "批量操作" }).isVisible()).toBe(true);
        await personal.getByRole("button", { name: "取消选择" }).click();
        await first.hover();
        expect(await first.locator("h2").isVisible()).toBe(true);
        expect(await first.locator("h2").textContent()).toBe("树林");
        expect(await first.locator(".asset-collection-date").isVisible()).toBe(false);
        const actions = first.getByRole("group", { name: "素材操作" });
        expect(await actions.getByRole("button").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label"))))
            .toEqual(["去创作 树林", "永久删除 树林", "更多素材操作"]);
        const historyActions = page.locator("#assets-history-scope").getByRole("group", { name: "生成结果操作" });
        expect(await actions.boundingBox().then(box => box?.width)).toBe(await historyActions.boundingBox().then(box => box?.width));
        const remove = actions.getByRole("button", { name: "永久删除 树林" });
        await remove.hover();
        await page.getByRole("tooltip", { name: "永久删除", exact: true }).waitFor();
        await remove.click();
        const confirmation = page.locator(".asset-delete-confirm-content");
        await confirmation.waitFor();
        expect(await confirmation.textContent()).toContain("树林");
        await confirmation.getByRole("button", { name: /取\s*消/ }).click();
        await confirmation.waitFor({ state: "hidden" });
        await first.hover();
        const more = first.getByRole("button", { name: "更多素材操作" });
        await more.hover();
        await page.getByRole("tooltip", { name: "更多操作" }).waitFor();
        expect(await page.getByRole("tooltip").allTextContents()).toEqual(["更多操作"]);
        await more.click();
        await page.getByRole("menuitem", { name: "重命名" }).click();
        const input = first.getByRole("textbox", { name: "素材名称" });
        await input.fill("修改中");
        await input.press("Escape");
        expect(await first.locator("h2").textContent()).toBe("树林");
        expect(await cards.count()).toBe(3);
    } finally {
        await page.close();
    }
}, 15_000);

test("model details follow the theme and wrap long filenames in narrow windows", async () => {
    const page = await openHarness({ width: 375, height: 600 }, "?details");
    try {
        await page.getByRole("button", { name: "查看素材：模型样例" }).click();
        const body = page.locator(".asset-detail-drawer [data-slot='drawer-body']");
        await body.getByRole("button", { name: "下载模型" }).waitFor();
        const background = () => body.evaluate(el => getComputedStyle(el).backgroundColor);
        const light = await background();
        await page.evaluate(() => document.documentElement.classList.add("dark"));
        expect(await background()).not.toBe(light);
        expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        const filename = body.locator(".asset-archive-preview-model span");
        expect(await filename.evaluate(el => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight))).toBe(true);
        await body.getByRole("button", { name: "关闭资产详情" }).click();
        await body.waitFor({ state: "hidden" });
    } finally {
        await page.close();
    }
}, 15_000);

test("text stays readable and generated audio without artwork can be retried in the shared dialog", async () => {
    const page = await openHarness({ width: 1280, height: 740 }, "?details");
    try {
        const dialog = page.locator(".asset-media-dialog");
        await page.getByRole("button", { name: "查看素材：分镜" }).click();
        const reader = dialog.getByRole("region", { name: "文本内容" });
        await reader.waitFor();
        expect(await dialog.locator(".asset-media-info > dl").getByText("纯文本").isVisible()).toBe(true);
        expect(await dialog.getByTitle("文件大小").count()).toBe(0);
        expect(await dialog.getByText("生成提示词").count()).toBe(0);
        await page.evaluate(() => {
            Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { document.body.dataset.copied = text; } } });
        });
        await dialog.getByRole("button", { name: "复制文本" }).click();
        await dialog.getByRole("button", { name: "已复制" }).waitFor();
        expect(await page.locator("body").getAttribute("data-copied")).toBe(await reader.textContent());
        for (const width of [1280, 390]) {
            await page.setViewportSize({ width, height: 740 });
            expect(await reader.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true);
            await reader.press("End");
            await page.waitForFunction(() => document.querySelector(".asset-text-reader")!.scrollTop > 0);
            expect(await dialog.getByRole("button", { name: "去创作" }).evaluate(el => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
        }
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        const card = page.locator("#assets-history-scope .generation-history-card");
        expect(await card.locator(".asset-audio-disc").isVisible()).toBe(true);
        await page.route("**/score.wav", route => route.fulfill({ status: 404 }));
        await Promise.all([page.waitForRequest("**/score.wav", { timeout: 4000 }), card.hover()]);
        expect(await dialog.isVisible()).toBe(false);
        await card.click();
        expect(await card.locator("audio").count()).toBe(0);
        await dialog.locator(".asset-media-info > dl").getByText("WAV").waitFor();
        expect(await dialog.locator(".asset-media-info > dl").getByTitle("文件大小").textContent()).toContain("100 B");
        expect(await dialog.getByTitle("画面比例").count()).toBe(0);
        expect(await dialog.locator("details").getByText("大小", { exact: true }).count()).toBe(0);
        expect(await dialog.getByText("格式", { exact: true }).count()).toBe(1);
        const retry = dialog.getByRole("button", { name: "重试" });
        await retry.waitFor();
        await Promise.all([page.waitForRequest("**/score.wav"), retry.click()]);
        await dialog.getByText("音频加载失败").waitFor();
        expect(await dialog.getByRole("button", { name: "下载音频" }).isVisible()).toBe(true);
    } finally {
        await page.close();
    }
}, 20_000);

test("personal and generated images share a responsive dialog with independent zoom and actions", async () => {
    const page = await openHarness();
    try {
        const dialog = page.locator(".asset-media-dialog");
        for (const [scope, action] of [["personal", "去创作"], ["history", "存入资产库"]]) {
            const trigger = page.locator(scope === "personal" ? ".assets-personal-grid .assets-cover-link" : "#assets-history-scope .generation-history-card").first();
            await trigger.click();
            await dialog.locator(".asset-zoom-image").waitFor();
            expect(await dialog.locator(".asset-media-info > dl").getByText("GIF").isVisible()).toBe(true);
            expect(await dialog.getByTitle("文件大小").textContent()).toContain("42 B");
            expect(await dialog.getByTitle("画面比例").textContent()).toContain("1:1");
            expect(await dialog.getByRole("button", { name: "下载图片" }).isVisible()).toBe(true);
            expect(await dialog.getByRole("button", { name: action }).isVisible()).toBe(true);
            const scale = dialog.getByRole("button", { name: "恢复适应" });
            const viewer = dialog.locator(".asset-zoom-viewer");
            const zoomOut = dialog.getByRole("button", { name: "缩小" });
            expect(await scale.textContent()).toBe("100%");
            expect(await zoomOut.isDisabled()).toBe(true);
            const center = await viewer.evaluate(el => {
                const rect = el.getBoundingClientRect();
                return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
            });
            await viewer.dispatchEvent("wheel", { ...center, deltaY: -100 });
            await viewer.locator("[aria-label='缩小']:enabled").waitFor({ timeout: 2000 });
            const percent = parseInt(await scale.innerText(), 10);
            expect(percent).toBeGreaterThan(100);
            expect(percent).toBeLessThan(110);
            await viewer.dispatchEvent("wheel", { ...center, deltaY: 800 });
            await viewer.locator("[aria-label='缩小']:disabled").waitFor({ timeout: 2000 });
            expect(await scale.textContent()).toBe("100%");
            await dialog.getByRole("button", { name: "放大" }).click();
            expect(await scale.textContent()).toBe("125%");
            await page.mouse.move(center.clientX, center.clientY);
            await page.mouse.down();
            await page.mouse.move(center.clientX + 24, center.clientY + 18, { steps: 4 });
            await page.waitForFunction(() => {
                const image = document.querySelector(".asset-zoom-image")!;
                const matrix = new DOMMatrix(getComputedStyle(image).transform);
                return matrix.e === 24 && matrix.f === 18;
            }, undefined, { timeout: 2000 });
            await page.mouse.up();
            await scale.click();
            expect(await zoomOut.isDisabled()).toBe(true);
            await dialog.getByRole("button", { name: "放大" }).click();
            for (const width of [1280, 390]) {
                await page.setViewportSize({ width, height: 740 });
                const layout = await dialog.evaluate(root => {
                    const stage = root.querySelector(".asset-archive-preview")!.getBoundingClientRect();
                    const panel = root.querySelector(".asset-media-panel")!.getBoundingClientRect();
                    const footer = root.querySelector("footer")!.getBoundingClientRect();
                    return { stacked: panel.top >= stage.bottom - 1, fits: stage.left >= 0 && panel.right <= innerWidth && footer.bottom <= innerHeight };
                });
                expect(layout).toEqual({ stacked: width === 390, fits: true });
            }
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            await page.setViewportSize({ width: 1280, height: 740 });
        }
    } finally {
        await page.close();
    }
}, 20_000);

test("personal assets ignore legacy list preferences and keep every sort in the grid", async () => {
    const page = await openHarness();
    try {
        await page.evaluate(() => localStorage.setItem("infinite-canvas:asset-view-mode:v2", "list"));
        await page.reload();
        const personal = page.locator("#assets-personal-scope");
        const grid = personal.locator(".assets-personal-grid");
        const sort = personal.getByRole("button", { name: /资产排序/ });
        const option = (name: string) => page.getByRole("menuitemradio", { name });
        await grid.waitFor();
        await sort.press("Enter");
        await option("时间倒序").waitFor();
        expect(await page.getByRole("menuitemradio").allTextContents()).toEqual(["时间倒序", "时间正序", "名称排序"]);
        await option("时间正序").click();
        expect(await grid.locator(".assets-personal-day").allTextContents()).toEqual(["2026-11-15", "2026-11-16"]);
        await sort.press("Enter");
        const focused = page.locator('[role="menuitemradio"]:focus');
        await focused.filter({ hasText: "时间正序" }).waitFor({ timeout: 2000 });
        await page.keyboard.press("ArrowDown");
        await focused.filter({ hasText: "名称排序" }).waitFor({ timeout: 2000 });
        await page.keyboard.press("Enter");
        await page.getByRole("menu").waitFor({ state: "hidden", timeout: 2000 });
        expect(await sort.evaluate(button => document.activeElement === button)).toBe(true);
        expect(await grid.locator(".asset-card-meta h2").allTextContents()).toEqual(["山谷", "树林", "海岸"]);
        expect(await grid.locator(".asset-collection-date").first().isVisible()).toBe(true);
        await sort.press("Enter");
        expect(await option("名称排序").getAttribute("aria-checked")).toBe("true");
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "hidden", timeout: 2000 });
        expect(await sort.evaluate(button => document.activeElement === button)).toBe(true);
    } finally {
        await page.close();
    }
}, 15_000);

test("all entity cards align the reference area and the last visible field on each desktop tab", async () => {
    const page = await openHarness();
    try {
        const personal = page.locator("#assets-personal-scope");
        await personal.getByText(/角色与主体/).filter({ visible: true }).first().click();
        await personal.getByRole("button", { name: "新建角色卡" }).click();
        const dialog = page.getByRole("dialog");
        for (const kind of ["角色卡", "场景卡", "道具卡"]) {
            await dialog.getByText(kind, { exact: true }).click();
            const secondTab = kind === "角色卡" ? "音色与设定" : "创作设定";
            for (const name of ["基本信息", secondTab, "资产管理"]) {
                await dialog.getByRole("tab", { name }).click();
                const panel = dialog.getByRole("tabpanel");
                const last = panel.locator(".entity-audio-sources, textarea, .entity-note > span, .entity-field").last();
                const stage = await dialog.locator(".entity-stage").boundingBox();
                const nav = await dialog.getByRole("tablist").boundingBox();
                const field = await last.boundingBox();
                expect(Math.abs(stage!.y - nav!.y - nav!.height)).toBeLessThan(1);
                expect(Math.abs(stage!.y + stage!.height - field!.y - field!.height)).toBeLessThan(1);
            }
            await dialog.getByRole("tab", { name: "基本信息" }).click();
            for (const height of [521, 520, 440]) {
                await page.setViewportSize({ width: 840, height });
                const stage = await dialog.locator(".entity-stage").boundingBox();
                const form = await dialog.locator(".entity-form").boundingBox();
                const footer = await dialog.locator("[data-slot='modal-footer']").boundingBox();
                expect(form!.x).toBeGreaterThan(stage!.x + stage!.width);
                expect(footer!.y + footer!.height).toBeLessThanOrEqual(height);
                expect(await dialog.locator("[data-slot='modal-body'], .entity-form").evaluateAll(
                    elements => elements.every(el => el.scrollHeight <= el.clientHeight)
                )).toBe(true);
            }
            await page.setViewportSize({ width: 1280, height: 900 });
        }
    } finally {
        await page.close();
    }
}, 15_000);

test("personal library opens a compact entity editor and preserves optional fields across card types and locking", async () => {
    const page = await openHarness();
    try {
        page.setDefaultTimeout(3500);
        const personal = page.locator("#assets-personal-scope");
        await personal.getByText(/角色与主体/).filter({ visible: true }).first().click();
        await personal.getByRole("button", { name: "新建角色卡" }).click();
        const dialog = page.getByRole("dialog");
        const field = (name: RegExp) => dialog.getByRole("textbox", { name });
        const tab = (name: string) => dialog.getByRole("tab", { name });
        const create = dialog.getByRole("button", { name: "创建角色卡" });
        await tab("资产管理").click();
        expect(await field(/别名/).isVisible()).toBe(true);
        expect(await tab("资产管理").getAttribute("aria-selected")).toBe("true");
        await create.click();
        await tab("基本信息").and(dialog.locator('[aria-selected="true"]')).waitFor();
        expect(await dialog.getByRole("alert").innerText()).toBe("请填写角色名称");
        await field(/角色名称/).and(dialog.locator(":focus")).waitFor();
        const height = await dialog.evaluate(el => el.clientHeight);
        expect(height).toBeLessThanOrEqual(470);
        expect(await dialog.locator(".entity-form").evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
        await field(/角色名称/).fill("青禾");
        await field(/外观与特征/).fill("记者，常戴银框眼镜");
        expect(await dialog.locator(".entity-form").evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
        expect(await field(/别名/).isVisible()).toBe(false);
        await tab("音色与设定").press("Enter");
        expect(await dialog.getByRole("button", { name: "上传音频" }).isVisible()).toBe(true);
        expect(await dialog.getByRole("combobox", { name: "选择预设音色" }).isVisible()).toBe(true);
        await field(/配音要求/).fill("语速稍慢");
        await tab("资产管理").click();
        await field(/别名/).fill("小禾、阿禾");
        const styles = await dialog.getByRole("tabpanel").evaluate(panel => {
            const input = panel.querySelector('.entity-row input[data-slot="input"], .entity-row [data-slot="input"] input')!;
            const tags = panel.querySelector("[data-slot='select'][data-multiple='true']")!;
            const style = (el: Element, hint: CSSStyleDeclaration) => {
                const box = getComputedStyle(el);
                return [box.height, box.backgroundColor, box.borderColor, box.borderRadius, hint.fontSize, hint.color];
            };
            return [
                style(input, getComputedStyle(input, "::placeholder")),
                style(tags, getComputedStyle(tags.querySelector("[data-slot='select-placeholder']")!)),
            ];
        });
        expect(styles[1]).toEqual(styles[0]);
        await field(/^所属项目$/).fill("夜班");
        const tagInput = dialog.getByRole("combobox", { name: "标签", exact: true });
        const tagItems = dialog.locator("[data-slot='select'][data-multiple='true'] [data-slot='select-tag']");
        await tagInput.fill("主角");
        await tagInput.dispatchEvent("compositionstart");
        await tagInput.press("Enter");
        expect(await tagItems.count()).toBe(0);
        await tagInput.dispatchEvent("compositionend", { data: "主角" });
        await tagInput.press("Enter");
        expect(await tagInput.inputValue()).toBe("");
        expect(await tagItems.allTextContents()).toEqual(["主角"]);
        for (const tag of ["夜班 记者", "主角", "   ", "雨夜"]) {
            await tagInput.fill(tag);
            await tagInput.press("Enter");
        }
        expect(await tagItems.allTextContents()).toEqual(["主角", "夜班 记者", "雨夜"]);
        await tagItems.last().locator("[data-slot='select-tag-remove']").click();
        expect(await tagItems.allTextContents()).toEqual(["主角", "夜班 记者"]);
        await dialog.getByText("场景卡", { exact: true }).click();
        expect(await field(/场景名称/).inputValue()).toBe("");
        await field(/场景名称/).fill("雨夜车站");
        await field(/场景描述/).fill("木屋与林间小路");
        await tab("资产管理").click();
        expect(await field(/^所属项目$/).inputValue()).toBe("");
        expect(await tagItems.count()).toBe(0);
        await dialog.getByText("道具卡", { exact: true }).click();
        expect(await field(/道具名称/).inputValue()).toBe("");
        await field(/道具名称/).fill("旧表");
        expect(await field(/道具描述/).inputValue()).toBe("");
        await field(/道具描述/).fill("黄铜怀表");
        await dialog.getByText("场景卡", { exact: true }).click();
        expect(await field(/场景名称/).inputValue()).toBe("雨夜车站");
        expect(await field(/场景描述/).inputValue()).toBe("木屋与林间小路");
        await dialog.getByText("角色卡", { exact: true }).click();
        expect(await field(/外观与特征/).inputValue()).toBe("记者，常戴银框眼镜");
        await tab("资产管理").click();
        for (const name of ["资产管理", "音色与设定", "基本信息"]) {
            await tab(name).click();
            expect(await dialog.evaluate(el => el.clientHeight)).toBe(height);
            expect(await dialog.locator(".entity-form").evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
        }
        await create.click();
        await dialog.waitFor({ state: "hidden" });
        await personal.getByRole("button", { name: "查看素材：青禾" }).click();
        expect(await field(/角色名称/).isDisabled()).toBe(false);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.setViewportSize({ width: 375, height: 640 });
        expect(await field(/外观与特征/).inputValue()).toBe("记者，常戴银框眼镜");
        await tab("音色与设定").press("Enter");
        expect(await field(/配音要求/).inputValue()).toBe("语速稍慢");
        await tab("资产管理").click();
        expect(await field(/别名/).inputValue()).toBe("小禾、阿禾");
        expect(await dialog.getByRole("tab", { selected: true }).innerText()).toBe("资产管理");
        expect(await field(/^所属项目$/).inputValue()).toBe("夜班");
        expect(await tagItems.allTextContents()).toEqual(["主角", "夜班 记者"]);
        const tagBox = await dialog.locator("[data-slot='select'][data-multiple='true']").boundingBox();
        const footer = await dialog.locator("[data-slot='modal-footer']").boundingBox();
        expect(tagBox && tagBox.y + tagBox.height).toBeLessThanOrEqual(footer!.y);
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        const save = await dialog.getByRole("button", { name: "保存修改" }).boundingBox();
        expect(save && save.y + save.height).toBeLessThanOrEqual(640);
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() => {
            const active = document.querySelector('.entity-tabs [data-slot="tab"][data-active="true"]')?.getBoundingClientRect();
            const line = document.querySelector('.entity-tabs [data-slot="tabs-ink-bar"]')?.getBoundingClientRect();
            return active && line && Math.abs(active.left - line.left) < 1 && Math.abs(active.width - line.width) < 1;
        });
    } finally {
        await page.close();
    }
}, 20_000);

for (const [kind, name, direction, note] of [
    ["场景", "夜间车站", "光影与氛围", "雨夜冷光"],
    ["道具", "黄铜怀表", "使用与状态", "表盖弹开"],
] as const) {
    test(`${kind}卡 keeps the compact editor and saves creative notes independently`, async () => {
        const page = await openHarness();
        try {
            page.setDefaultTimeout(3500);
            const personal = page.locator("#assets-personal-scope");
            await personal.getByText(/角色与主体/).filter({ visible: true }).first().click();
            await personal.locator(".assets-entity-subfilter-pill").filter({ hasText: kind }).click();
            await personal.getByRole("button", { name: `新建${kind}卡` }).click();
            const dialog = page.getByRole("dialog");
            const tab = (name: string) => dialog.getByRole("tab", { name });
            const field = (name: string) => dialog.getByRole("textbox", { name });
            const create = dialog.getByRole("button", { name: `创建${kind}卡` });
            const height = await dialog.evaluate(el => el.clientHeight);
            expect(height).toBeLessThanOrEqual(470);
            expect(await dialog.getByRole("textbox").count()).toBe(2);
            await field(kind + "名称").fill(name);
            await field(kind + "描述").fill("首版参考");
            await tab("创作设定").click();
            expect(await dialog.getByRole("textbox").count()).toBe(2);
            await field(direction).fill(note);
            await field("固定细节").fill("保留数字 1927");
            expect(await dialog.evaluate(el => el.clientHeight)).toBe(height);
            await tab("资产管理").click();
            await field("别名").fill("旧版");
            await create.click();
            await dialog.waitFor({ state: "hidden" });
            await personal.getByRole("button", { name: "查看素材：" + name }).click();
            expect(await field(kind + "描述").inputValue()).toBe("首版参考");
            expect(await field(kind + "名称").isDisabled()).toBe(false);
            await tab("创作设定").click();
            expect(await field(direction).inputValue()).toBe(note);
            expect(await field("固定细节").inputValue()).toBe("保留数字 1927");
            await tab("资产管理").click();
            expect(await field("别名").inputValue()).toBe("旧版");
        } finally {
            await page.close();
        }
    }, 15_000);
}

test("removing a character sample clears the audio picker and allows selecting the same sample again", async () => {
    const page = await openHarness({ width: 1152, height: 720 }, "?details");
    try {
        page.setDefaultTimeout(3500);
        const personal = page.locator("#assets-personal-scope");
        await personal.getByText(/角色与主体/).filter({ visible: true }).first().click();
        await personal.getByRole("button", { name: "新建角色卡" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("tab", { name: "音色与设定" }).click();
        const source = dialog.getByRole("combobox", { name: "从已有音频选择参考样本" });
        for (let attempt = 0; attempt < 2; attempt++) {
            await source.click();
            const dropdown = page.locator("[data-slot='select-dropdown'][data-open='true']:visible");
            await dropdown.getByText("配乐", { exact: true }).click();
            await dialog.getByRole("button", { name: "移除参考音频" }).click();
            await dialog.getByRole("button", { name: "上传音频" }).waitFor();
            expect(await source.inputValue()).toBe("");
            expect(await dialog.innerText()).not.toContain("配乐");
        }
    } finally {
        await page.close();
    }
}, 15_000);

test("category changes fade only the results, including subject filters, and respect reduced motion", async () => {
    const page = await openHarness();
    try {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const switchTab = (selector: string, label: string) => page.locator(selector).filter({ hasText: label }).first().evaluate(async (button) => {
            const scope = button.closest(".assets-library-page")!;
            const header = scope.querySelector(".collection-header")!;
            const before = header.getBoundingClientRect().top;
            (button as HTMLButtonElement).click();
            await new Promise(request => requestAnimationFrame(() => requestAnimationFrame(request)));
            const results = scope.querySelector(".assets-category-results, .generation-history-content, .generation-history-page .assets-collection-content")!;
            return {
                selected: button.getAttribute("aria-pressed"),
                stable: header.getBoundingClientRect().top === before,
                fades: results.getAnimations().filter(({ effect }) =>
                    effect instanceof KeyframeEffect && effect.getKeyframes().some(frame => frame.opacity !== undefined),
                ).length,
            };
        });
        const personal = "#assets-personal-scope .assets-kind-tab";
        const history = "#assets-history-scope .assets-kind-tab";
        const animated = { selected: "true", stable: true, fades: 1 };
        expect(await switchTab(personal, "角色与主体")).toEqual(animated);
        expect(await switchTab("#assets-personal-scope .assets-entity-subfilter-pill", "场景")).toEqual(animated);
        expect(await switchTab(history, "视频")).toEqual(animated);
        expect(await switchTab(history, "图片")).toEqual(animated);
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await switchTab(personal, "视频")).toEqual({ ...animated, fades: 0 });
        expect(await switchTab(history, "音频")).toEqual({ ...animated, fades: 0 });
    } finally {
        await page.close();
    }
}, 30_000);

test("history keeps the previous cards inert until the requested category arrives", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    let release!: () => void;
    const responseGate = new Promise<void>(resolve => { release = resolve; });
    try {
        await page.addInitScript(() => {
            window.__BEEFTV_HARNESS__ = { embedded: true, apiBase: "/beeftv/app/api" };
        });
        const image = parseAssetRecord({
            id: "history-image", kind: "image", coverUrl: "", title: "生成的图片", source: "生成任务",
            tags: [], createdAt: "2026-11-16T00:00:00Z", updatedAt: "2026-11-16T00:00:00Z",
            data: { dataUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", width: 1, height: 1, bytes: 42, mimeType: "image/gif" },
        });
        await page.route("**/api/assets?*", async route => {
            const query = new URL(route.request().url()).searchParams;
            const kind = query.get("kind");
            if (kind) await responseGate;
            const assets = query.has("generated") && (!kind || kind === "image") ? [image] : [];
            await route.fulfill({ json: { code: 0, data: {
                assets, total: assets.length, page: 1, pageSize: 40, hasMore: false,
                generatedTotal: 1, generatedKindCounts: { image: 1 },
            } } });
        });
        await page.goto(server.url.toString());
        const history = page.locator("#assets-history-scope");
        const card = history.locator(".generation-history-card");
        await card.waitFor();
        const select = (name: string) => history.locator(".assets-kind-tab").filter({ hasText: name }).click();
        await select("视频");
        await history.locator("[inert] .generation-history-card").waitFor({ state: "attached" });
        expect(await history.getByText("没有匹配的生成结果").count()).toBe(0);
        await select("图片");
        release();
        await history.locator('[aria-busy="false"] .generation-history-card').waitFor();
        expect(await history.locator(".assets-kind-tab.is-active").innerText()).toContain("图片");
        await select("视频");
        await history.getByText("没有匹配的生成结果").waitFor();
        expect(await card.count()).toBe(0);
    } finally {
        release();
        await page.close();
    }
}, 20_000);

test("history batch toolbar selects all loaded cards, updates across load more, and clears cleanly", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    try {
        await page.addInitScript(() => {
            window.__BEEFTV_HARNESS__ = { embedded: true, apiBase: "/beeftv/app/api" };
        });
        const tinyGif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
        const makeImage = (id: string, title: string, updatedAt: string) => parseAssetRecord({
            id, kind: "image", coverUrl: "", title, source: "生成任务",
            tags: [], createdAt: updatedAt, updatedAt,
            data: { dataUrl: tinyGif, width: 1, height: 1, bytes: 42, mimeType: "image/gif" },
        });
        const page1 = [
            makeImage("h-1", "生成图一", "2026-11-16T03:00:00Z"),
            makeImage("h-2", "生成图二", "2026-11-16T02:00:00Z"),
        ];
        const page2 = [
            makeImage("h-3", "生成图三", "2026-11-16T01:00:00Z"),
        ];
        await page.route("**/api/assets?*", async route => {
            const query = new URL(route.request().url()).searchParams;
            const pageNum = Number(query.get("page") || "1");
            const generated = query.has("generated");
            const assets = generated ? (pageNum === 1 ? page1 : page2) : [];
            const hasMore = generated && pageNum === 1;
            await route.fulfill({ json: { code: 0, data: {
                assets, total: 3, page: pageNum, pageSize: 2, hasMore, canonicalHasMore: hasMore,
                generatedTotal: 3, generatedKindCounts: { image: 3 },
            } } });
        });
        await page.goto(server.url.toString());
        const history = page.locator("#assets-history-scope");
        const cards = history.locator(".generation-history-card");
        await cards.nth(1).waitFor();

        await cards.first().hover();
        await cards.first().getByRole("checkbox").check();
        const toolbar = history.getByRole("toolbar", { name: "生成历史批量操作" });
        await toolbar.waitFor();
        const toolbarText = async () => (await toolbar.innerText()).replace(/\s+/g, " ").trim();
        expect(await toolbarText()).toContain("已选择 1 个素材");

        const selectAllLoaded = toolbar.getByRole("button", { name: "全选已加载", exact: true });
        expect(await selectAllLoaded.isDisabled()).toBe(false);
        expect(await selectAllLoaded.getAttribute("title")).toContain("尚未加载");
        await selectAllLoaded.click();
        expect(await toolbarText()).toContain("已选择 2 个素材");
        expect(await selectAllLoaded.isDisabled()).toBe(true);
        expect(await cards.nth(0).getByRole("checkbox").isChecked()).toBe(true);
        expect(await cards.nth(1).getByRole("checkbox").isChecked()).toBe(true);

        await cards.first().getByRole("checkbox").uncheck();
        expect(await toolbarText()).toContain("已选择 1 个素材");
        expect(await selectAllLoaded.isDisabled()).toBe(false);
        await selectAllLoaded.click();
        expect(await toolbarText()).toContain("已选择 2 个素材");

        await history.getByRole("button", { name: "加载更多" }).click();
        await cards.nth(2).waitFor();
        const selectAll = toolbar.getByRole("button", { name: "全选", exact: true });
        await selectAll.waitFor();
        expect(await selectAll.isDisabled()).toBe(false);
        await selectAll.click();
        expect(await toolbarText()).toContain("已选择 3 个素材");
        expect(await selectAll.isDisabled()).toBe(true);
        expect(await cards.nth(2).getByRole("checkbox").isChecked()).toBe(true);

        await toolbar.getByRole("button", { name: "取消选择" }).click();
        await toolbar.waitFor({ state: "hidden" });
        for (let i = 0; i < 3; i++) {
            expect(await cards.nth(i).getByRole("checkbox").isChecked()).toBe(false);
        }
    } finally {
        await page.close();
    }
}, 20_000);
