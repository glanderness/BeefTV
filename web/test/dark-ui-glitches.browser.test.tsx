import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";

import { compileAppStyles, readStyleSheet } from "./helpers/app-styles";

let browser: Browser;
let page: Page;
let appStyles: string;

beforeAll(async () => {
    const marketplaceCss = readStyleSheet("../src/pages/skills/marketplace.css");
    appStyles = await compileAppStyles([marketplaceCss]);
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ headless: true, executablePath });
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
}, 30_000);

afterAll(async () => {
    await browser?.close();
}, 30_000);

test("project create card top border stays below sticky header when hovered", async () => {
    await page.setContent(`<!doctype html>
        <html class="dark"><head><style>${appStyles}</style></head>
        <body>
            <div class="app-user-workspace app-product-workspace">
                <main class="app-section-page studio-collection-page lib-tv-project-page">
                    <div class="app-section-page-content">
                        <header class="app-section-page-header app-page-header">
                            <h1 class="app-page-header-title">全部项目</h1>
                        </header>
                        <div class="collection-content">
                            <div class="mt-4 grid grid-cols-1 gap-4 canvas-collection-grid">
                                <button type="button" class="libtv-create-project-card"><strong>新建画布</strong></button>
                            </div>
                        </div>
                    </div>
                </main>
            </div>
        </body></html>`);

    const card = page.locator(".libtv-create-project-card");
    const header = page.locator(".app-section-page-header");
    await card.hover();
    await page.waitForTimeout(200);

    const headerBox = (await header.boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height + 2);
    expect(Math.abs(cardBox.width * 9 / 16 - cardBox.height)).toBeLessThan(1);
    try {
        for (const [width, columns] of [[770, 3], [390, 2], [320, 1]]) {
            await page.setViewportSize({ width, height: 710 });
            const grid = page.locator(".canvas-collection-grid");
            expect(await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(columns);
        }
    } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
    }
});

test("skill guide modal header aligns with body padding and never clips against the top edge", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/skill-guide-modal-harness.tsx"],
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
        plugins: [{
            name: "skill-guide-fixture",
            setup(builder) {
                builder.onResolve({ filter: /\?raw$/ }, (args) => ({
                    path: resolve(dirname(args.importer), args.path.replace(/\?raw$/, "")),
                    namespace: "raw-text",
                }));
                builder.onLoad({ filter: /.*/, namespace: "raw-text" }, (args) => ({
                    contents: `export default ${JSON.stringify(readFileSync(args.path, "utf8"))}`,
                    loader: "js",
                }));
                builder.onResolve({ filter: /^@\// }, (args) => ({
                    path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir),
                }));
                builder.onLoad({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, () => ({
                    contents: "export default ''",
                    loader: "js",
                }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0]!.text();
    const server = Bun.serve({
        port: 0,
        fetch: (request) => new URL(request.url).pathname === "/harness.js"
            ? new Response(script, { headers: { "Content-Type": "application/javascript" } })
            : new Response(`<!doctype html><html class="dark"><head><meta charset="utf-8"><style>${appStyles}</style></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    });
    const errors: string[] = [];
    const onPageError = (error: Error) => errors.push(error.message);
    page.on("pageerror", onPageError);
    try {
        await page.goto(server.url.toString());
        await page.waitForTimeout(500);
        if (errors.length) throw new Error(`page errors: ${errors.join("; ")}`);
        const title = page.locator(".skill-release-dialog [data-slot='modal-title']");
        await title.waitFor({ timeout: 5_000 });
        await page.waitForFunction(() => {
            const dialog = document.querySelector(".skill-release-dialog");
            if (!dialog) return false;
            const modal = dialog.closest("[data-slot='modal']") ?? dialog;
            const running = modal.getAnimations({ subtree: true }).some((animation) => animation.playState === "running");
            return !running && getComputedStyle(modal).transform === "none";
        }, undefined, { timeout: 5_000 });

        const { containerBox, titleBox, closeBox, markdownBox } = await page.evaluate(() => {
            const rect = (selector: string) => {
                const el = document.querySelector(selector);
                if (!el) throw new Error(`missing element: ${selector}`);
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, width: r.width, height: r.height };
            };
            return {
                containerBox: rect(".skill-release-dialog [data-slot='modal-container']"),
                titleBox: rect(".skill-release-dialog [data-slot='modal-title']"),
                closeBox: rect(".skill-release-dialog [data-slot='modal-close']"),
                markdownBox: rect(".skill-release-dialog .skill-release-markdown"),
            };
        });

        expect(titleBox.y - containerBox.y).toBeGreaterThanOrEqual(20);
        expect(titleBox.x - containerBox.x).toBeGreaterThanOrEqual(24);
        expect(Math.abs(titleBox.x - markdownBox.x)).toBeLessThanOrEqual(2);
        expect(titleBox.x + titleBox.width).toBeLessThan(closeBox.x);
    } finally {
        page.off("pageerror", onPageError);
        server.stop(true);
    }
});

test("skill detail exit still emits its completion event with motion reduced", async () => {
    const skillViewCss = readStyleSheet("../src/pages/skills/skill-view.css");
    try {
        for (const mode of ["system", "workspace"] as const) {
            await page.emulateMedia({ reducedMotion: mode === "system" ? "reduce" : "no-preference" });
            await page.setContent(`<!doctype html><html class="${mode === "workspace" ? "no-motion" : ""}">
                <style>${skillViewCss}</style><body></body></html>`);
            const completed = await page.evaluate(() => new Promise<boolean>((resolve) => {
                const dialog = document.createElement("div");
                dialog.className = "ant-modal sk-dialog skill-view-leave-active";
                const timer = window.setTimeout(() => resolve(false), 700);
                dialog.addEventListener("animationend", () => {
                    window.clearTimeout(timer);
                    resolve(true);
                }, { once: true });
                document.body.append(dialog);
            }));
            expect(completed).toBe(true);
        }
    } finally {
        await page.emulateMedia({ reducedMotion: null });
    }
});
