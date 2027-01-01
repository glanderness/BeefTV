import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { compileAppStyles } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

function sampleSvgBuffer() {
    return Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320">
            <defs>
                <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stop-color="#1b2a49"/>
                    <stop offset="100%" stop-color="#412456"/>
                </linearGradient>
            </defs>
            <rect width="480" height="320" fill="url(#bg)"/>
            <circle cx="240" cy="126" r="56" fill="#f3d4b8"/>
            <path d="M150 284 C162 204 318 204 330 284 Z" fill="#2a3b5c"/>
            <circle cx="222" cy="118" r="5" fill="#18202f"/>
            <circle cx="258" cy="118" r="5" fill="#18202f"/>
            <path d="M224 146 Q240 160 256 146" fill="none" stroke="#8b5e3c" stroke-width="4" stroke-linecap="round"/>
        </svg>`,
        "utf8",
    );
}

async function maybeShot(page: Page, name: string) {
    const dir = process.env.UI_QA_SCREENSHOT_DIR;
    if (!dir) return;
    await page.waitForTimeout(250);
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: resolve(dir, `${name}.png`) });
}

beforeAll(async () => {
    const entry = resolve(import.meta.dir, "fixtures/ux-canvas-quick-actions-harness.tsx");
    const build = await Bun.build({
        entrypoints: [entry],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [
            {
                name: "alias-resolve",
                setup(builder) {
                    builder.onResolve({ filter: /^@\// }, (args) => ({
                        path: Bun.resolveSync(resolve(import.meta.dir, "../src", args.path.slice(2)), import.meta.dir),
                    }));
                },
            },
        ],
    });
    if (!build.success) throw new Error(build.logs.map((item) => item.message).join("\n"));
    const jsAsset = build.outputs.find((item) => item.path.endsWith(".js")) ?? build.outputs[0];
    const script = await jsAsset.text();
    const cssOutputs = await Promise.all(
        build.outputs.filter((item) => item.path.endsWith(".css")).map((item) => item.text()),
    );
    const appCss = await compileAppStyles(cssOutputs);
    const svg = sampleSvgBuffer();

    server = Bun.serve({
        port: 0,
        fetch(request) {
            const url = new URL(request.url);
            if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (url.pathname === "/harness.css") return new Response(appCss, { headers: { "Content-Type": "text/css" } });
            if (url.pathname.includes("res-video-1")) return new Response(new Uint8Array(0), { status: 204 });
            if (url.pathname.includes("/asset/preview-") || url.pathname.includes("/api/resources/")) {
                return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
            }
            return new Response(
                `<!doctype html><meta charset="UTF-8"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>`,
                { headers: { "Content-Type": "text/html" } },
            );
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(
        (candidate): candidate is string => Boolean(candidate && existsSync(candidate)),
    );
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test("image toolbar removes regenerate and retains editing, quality enhancement, and assistant actions", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(`${server.url}?theme=dark&node=image`);
        const askButton = page.getByRole("button", { name: "问助手" });
        await askButton.waitFor({ timeout: 8000 });
        await page.getByRole("button", { name: "基础编辑" }).waitFor();
        expect(await page.getByRole("button", { name: "重新生成", exact: true }).count()).toBe(0);
        await page.getByRole("button", { name: "画质提升", exact: true }).click();
        await page.getByRole("button", { name: "图片工具" }).waitFor();
        expect(await page.getByRole("button", { name: "图片调整" }).count()).toBe(0);
        const toolbar = page.getByRole("toolbar", { name: "节点快捷工具" });
        const imageLabels = await toolbar.getByRole("button").evaluateAll(buttons => buttons.map(button => button.ariaLabel));
        expect(imageLabels).toEqual(["问助手", "画质提升", "基础编辑", "图片工具", "预览", "下载", "更多"]);
        const settings = page.getByRole("button", { name: "更多", exact: true });
        expect(await settings.count()).toBe(1);

        await askButton.click();
        await page.getByRole("menuitem", { name: "图生视频", exact: true }).waitFor();
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(["自由改图", "图生视频", "换人换画风", "多角度分镜"]);
        await maybeShot(page, "slice2-canvas-image-toolbar-dark");

        // Verify keyboard navigation (ArrowDown -> menuitem, Escape -> closes & restores trigger focus)
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "问助手");
        await askButton.press("ArrowDown");
        await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
        await page.keyboard.press("Escape");
        expect(await askButton.getAttribute("aria-expanded")).toBe("false");
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("问助手");

        await askButton.click();
        await page.getByRole("menuitem", { name: "图生视频", exact: true }).click();
        const events = await page.evaluate(() => (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents);
        expect(events.some((e) => e.type === "askAssistant" && String(e.prompt).includes("@[node:img-qa-1]") && e.autoSend === false)).toBe(true);
        expect(events.some((e) => e.type === "superResolve" && e.nodeId === "img-qa-1")).toBe(true);

        // 基础编辑 contains 局部重绘 + 裁切/标注/调色
        await page.getByRole("button", { name: "基础编辑" }).click();
        await page.getByRole("menuitem", { name: "局部重绘" }).waitFor();
        await page.getByRole("menuitem", { name: "裁切" }).waitFor();
        await page.getByRole("menuitem", { name: "调色" }).waitFor();
        expect(await page.getByRole("menu").getByText(/^(构图与尺寸|基础编辑)$/).count()).toBe(0);

        // 图片工具 contains 画面调整 (表情调整) + 进阶工具 (智能抠图) without 裁切/标注
        await page.getByRole("button", { name: "图片工具" }).click();
        await page.getByRole("menuitem", { name: "表情调整" }).waitFor();
        await page.getByRole("menuitem", { name: "智能抠图" }).waitFor();
        await page.getByRole("menuitem", { name: "存为角色卡" }).click();
        expect(await page.evaluate(() => (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents
            .some(event => event.type === "saveAsCharacter" && event.nodeId === "img-qa-1"))).toBe(true);
        await page.getByRole("button", { name: "图片工具" }).click();
        await page.getByRole("menuitem", { name: "智能抠图" }).waitFor();
        expect(await page.getByRole("menuitem", { name: /导演片场|替换图片|锁定尺寸和位置|宽高比/ }).count()).toBe(0);
        await settings.click();
        await page.getByRole("menuitem", { name: "节点信息", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents
            .some(event => event.type === "nodeInfo" && event.nodeId === "img-qa-1"))).toBe(true);
        await settings.click();
        await page.getByRole("menuitem", { name: "节点信息" }).waitFor();
        await page.getByRole("menuitem", { name: "替换图片" }).waitFor();
        await page.getByRole("menuitem", { name: "锁定尺寸和位置" }).waitFor();
        await page.getByRole("menuitem", { name: "解除宽高比锁定" }).click();
        expect(await settings.getAttribute("aria-expanded")).toBe("false");

        await page.goto(`${server.url}?theme=light&node=image`);
        await page.getByRole("button", { name: "问助手" }).click();
        await page.getByRole("menuitem", { name: "图生视频", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "重新生成", exact: true }).count()).toBe(0);
        await maybeShot(page, "slice2-canvas-image-toolbar-light");
    } finally {
        await page.close();
    }
}, 45_000);

test("grid split presets and custom panel align with the bottom of the split row", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(`${server.url}?theme=dark&node=image`);
        await page.getByRole("button", { name: "图片工具" }).click();
        const row = page.getByRole("menuitem", { name: "宫格切分" });
        const picker = page.getByRole("dialog", { name: "宫格切分" });
        await row.click();
        for (const custom of [false, true]) {
            if (custom) await picker.getByRole("button", { name: "自定义" }).click();
            await picker.waitFor();
            const item = await row.boundingBox();
            const panel = await picker.boundingBox();
            if (!item || !panel) throw new Error("Missing split menu bounds");
            expect(panel.x).toBeGreaterThanOrEqual(item.x + item.width);
            expect(Math.abs(panel.y + panel.height - item.y - item.height)).toBeLessThan(1);
        }
        await picker.getByRole("button", { name: "3 × 3", exact: true }).click();
        await picker.waitFor({ state: "hidden" });
    } finally {
        await page.close();
    }
}, 20_000);

test("narrow image toolbars keep basic edits and settings accessible outside the tools menu", async () => {
    const page = await browser.newPage({ viewport: { width: 650, height: 900 } });
    try {
        await page.goto(`${server.url}?theme=light&node=image`);
        const toolbar = page.getByRole("toolbar", { name: "节点快捷工具" });
        for (const width of [650, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            const settings = toolbar.getByRole("button", { name: "更多" });
            await settings.click();
            await page.getByRole("menuitem", { name: "节点信息" }).waitFor();
            await page.getByRole("menuitem", { name: "替换图片" }).waitFor();
            expect(await toolbar.getByRole("button").evaluateAll(buttons => buttons.every(button => {
                const rect = button.getBoundingClientRect();
                return rect.left >= 0 && rect.right <= window.innerWidth;
            }))).toBe(true);
            await toolbar.getByRole("button", { name: "基础编辑" }).click();
            await page.getByRole("menuitem", { name: "局部重绘" }).waitFor();
            await toolbar.getByRole("button", { name: width < 640 ? "工具" : "图片工具", exact: true }).click();
            await page.getByRole("menuitem", { name: "智能抠图" }).waitFor();
            const tools = page.getByRole("menu").filter({ hasText: "智能抠图" });
            expect(await tools.getByRole("menuitem", { name: /局部重绘|裁切|替换图片|导演片场|质感调整|全景图|调整尺寸/ }).count()).toBe(0);
            await page.getByRole("menuitem", { name: "局部重绘" }).waitFor({ state: "hidden" });
            await page.keyboard.press("Escape");
        }
    } finally {
        await page.close();
    }
}, 30_000);

test("video toolbar uses concise labels, merges post-production into processing, and folds info into right-pinned more menu", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(`${server.url}?theme=dark&node=video`);
        await page.getByRole("button", { name: "问助手" }).waitFor({ timeout: 8000 });
        await page.getByRole("button", { name: "处理" }).waitFor();
        const toolbar = page.getByRole("toolbar", { name: "节点快捷工具" });
        const labels = await toolbar.getByRole("button").evaluateAll(buttons => buttons.map(button => button.ariaLabel));
        expect(labels).toEqual(["问助手", "截帧", "二创", "处理", "预览", "下载", "更多"]);
        expect(await toolbar.getByRole("button", { name: "视频后期" }).count()).toBe(0);
        expect(await toolbar.getByRole("button", { name: "生成信息" }).count()).toBe(0);
        await toolbar.getByRole("button", { name: "截帧" }).click();
        await page.getByRole("menuitem", { name: "截取当前帧" }).waitFor();
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(["截取当前帧", "截取首帧", "截取尾帧"]);
        await page.getByRole("button", { name: "问助手" }).click();
        await page.getByRole("menuitem", { name: "截取当前帧" }).waitFor({ state: "hidden", timeout: 2000 });
        await page.getByRole("menuitem", { name: "自由修改" }).waitFor();
        expect(await page.getByRole("menuitem").allTextContents()).toEqual(["自由修改", "替换元素", "转换画风", "剪辑配音"]);
        await page.getByRole("button", { name: "处理" }).click();
        await page.getByRole("menuitem", { name: "视频裁剪", exact: true }).waitFor();
        const processing = page.getByRole("menu").filter({ hasText: "视频裁剪" });
        expect(await processing.innerText()).not.toMatch(/截取|剪掉多余时长|按镜头自动切分|裁切画面比例|拆出独立音频|人声与配乐分轨/);
        expect(await processing.getByRole("menuitem", { name: "人声分离", exact: true }).count()).toBe(1);
        expect(await processing.getByRole("menuitem", { name: "字幕", exact: true }).count()).toBe(1);
        expect(await processing.getByRole("menuitem", { name: "剪辑", exact: true }).count()).toBe(1);
        expect(await processing.getByRole("menuitem", { name: "替换视频", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "画质提升", exact: true }).count()).toBe(0);
        expect(await processing.innerText()).toMatch(/本地处理[\s\S]*后期剪辑[\s\S]*字幕[\s\S]*剪辑[\s\S]*云端处理[\s\S]*画质提升[\s\S]*视频配音/);
        await processing.getByRole("menuitem", { name: "画质提升", exact: true }).click();
        await page.getByRole("button", { name: "更多" }).click();
        await page.getByRole("menuitem", { name: "节点信息", exact: true }).waitFor();
        await page.getByRole("menuitem", { name: "替换视频" }).waitFor();
        expect(await page.getByRole("menuitem", { name: "生成信息", exact: true }).count()).toBe(0);
        await page.getByRole("menuitem", { name: "节点信息", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents
            .some(event => event.type === "nodeInfo" && event.nodeId === "vid-qa-1"))).toBe(true);
        await page.getByRole("button", { name: "更多" }).click();
        await page.getByRole("menuitem", { name: "节点信息", exact: true }).waitFor();
        await maybeShot(page, "slice2-canvas-video-toolbar-dark");
    } finally {
        await page.close();
    }
}, 45_000);

test("video and image toolbars keep download and utility controls unclipped across widths, widen-back, and locales", async () => {
    const cases = [
        { query: "theme=dark&node=video", locale: "zh", downloadLabel: "下载", settingsLabel: "更多", primaryTextLabel: "处理" },
        { query: "theme=dark&node=video&draft=1", locale: "zh", downloadLabel: "下载", settingsLabel: "更多", primaryTextLabel: "处理" },
        { query: "theme=dark&node=video", locale: "en", downloadLabel: "Download", settingsLabel: "More", primaryTextLabel: "Process" },
        { query: "theme=dark&node=video&draft=1", locale: "en", downloadLabel: "Download", settingsLabel: "More", primaryTextLabel: "Process" },
        { query: "theme=dark&node=image", locale: "zh", downloadLabel: "下载", settingsLabel: "更多", primaryTextLabel: "图片工具" },
        { query: "theme=dark&node=image", locale: "en", downloadLabel: "Download", settingsLabel: "More", primaryTextLabel: "Image Tools" },
    ] as const;
    for (const item of cases) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        try {
            await page.addInitScript((loc) => { localStorage.setItem("beeftv.locale", loc); }, item.locale);
            await page.goto(`${server.url}?${item.query}`);
            const toolbar = page.locator("[role=toolbar]");
            await toolbar.waitFor({ timeout: 8000 });
            for (const width of [1200, 810, 796, 700, 650, 520, 400, 320, 520, 810, 1200]) {
                await page.setViewportSize({ width, height: 900 });
                await page.waitForTimeout(40);
                const layout = await page.evaluate(({ downloadLabel, settingsLabel, primaryTextLabel }) => {
                    const tb = document.querySelector("[role=toolbar]") as HTMLElement;
                    const tbRect = tb.getBoundingClientRect();
                    const leftGroup = tb.firstElementChild as HTMLElement;
                    const buttons = [...tb.querySelectorAll("button")].map((button) => {
                        const rect = button.getBoundingClientRect();
                        return {
                            label: button.getAttribute("aria-label") || "",
                            text: button.textContent?.trim() || "",
                            left: rect.left,
                            right: rect.right,
                            width: rect.width,
                        };
                    });
                    const clipped = buttons.filter((button) =>
                        button.left < tbRect.left - 1
                        || button.right > tbRect.right + 1
                        || button.left < -1
                        || button.right > window.innerWidth + 1,
                    );
                    const download = buttons.find((button) => button.label === downloadLabel);
                    const settings = buttons.find((button) => button.label === settingsLabel);
                    const primary = buttons.find((button) => button.label === primaryTextLabel);
                    return {
                        tbOverflow: tb.scrollWidth - tb.clientWidth,
                        leftOverflow: leftGroup.scrollWidth - leftGroup.clientWidth,
                        clipped,
                        hasDownload: Boolean(download && download.width >= 20),
                        hasSettings: Boolean(settings && settings.width >= 20),
                        primaryRestoredText: Boolean(primary && primary.text.length > 0),
                    };
                }, item);
                expect(layout.hasDownload).toBe(true);
                expect(layout.hasSettings).toBe(true);
                expect(layout.clipped).toEqual([]);
                expect(layout.tbOverflow).toBeLessThanOrEqual(1);
                expect(layout.leftOverflow).toBeLessThanOrEqual(1);
                if (width === 1200) expect(layout.primaryRestoredText).toBe(true);
                if (width === 810) {
                    await toolbar.getByRole("button", { name: item.downloadLabel, exact: true }).click();
                    const clicked = await page.evaluate(() =>
                        (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents.some((e) => e.type === "download"),
                    );
                    expect(clicked).toBe(true);
                }
            }
        } finally {
            await page.close();
        }
    }

    // Short viewport verifies scrollable Process menu shows scroll cue until scrolled to bottom.
    const shortPage = await browser.newPage({ viewport: { width: 810, height: 650 } });
    try {
        await shortPage.addInitScript(() => { localStorage.setItem("beeftv.locale", "zh"); });
        await shortPage.goto(`${server.url}?theme=dark&node=video`);
        await shortPage.getByRole("button", { name: "处理" }).click();
        const hint = shortPage.getByTestId("toolbar-menu-scroll-hint");
        await hint.waitFor({ state: "visible", timeout: 3000 });
        await shortPage.locator(".canvas-node-toolbar-menu-stack").evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await hint.waitFor({ state: "hidden", timeout: 3000 });
    } finally {
        await shortPage.close();
    }
}, 60_000);
