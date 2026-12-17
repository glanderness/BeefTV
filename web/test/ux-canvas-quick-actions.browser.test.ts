import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";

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

function loadBuiltTailwindCss() {
    const distStatic = resolve(import.meta.dir, "../dist/static");
    if (!existsSync(distStatic)) return "";
    const cssFiles = readdirSync(distStatic)
        .filter((name) => name.endsWith(".css") && (name.startsWith("web-") || name.startsWith("project-")))
        .sort((left, right) => (left.startsWith("web-") ? -1 : right.startsWith("web-") ? 1 : left.localeCompare(right)));
    return cssFiles.map((name) => readFileSync(resolve(distStatic, name), "utf8")).join("\n");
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
    const cssAsset = build.outputs.find((item) => item.path.endsWith(".css"));
    const extraCss = cssAsset ? await cssAsset.text() : "";
    const distCss = loadBuiltTailwindCss();
    const svg = sampleSvgBuffer();

    server = Bun.serve({
        port: 0,
        fetch(request) {
            const url = new URL(request.url);
            if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (url.pathname === "/harness.css") return new Response(`${distCss}\n${extraCss}`, { headers: { "Content-Type": "text/css" } });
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
        expect(await page.getByRole("button", { name: "图片设置" }).count()).toBe(0);

        await askButton.click();
        await page.getByRole("menuitem", { name: "以此图生成视频" }).waitFor();
        await maybeShot(page, "slice2-canvas-image-toolbar-dark");

        // Verify keyboard navigation (ArrowDown -> menuitem, Escape -> closes & restores trigger focus)
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "问助手");
        await askButton.press("ArrowDown");
        await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
        await page.keyboard.press("Escape");
        expect(await askButton.getAttribute("aria-expanded")).toBe("false");
        expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("问助手");

        await askButton.click();
        await page.getByRole("menuitem", { name: "以此图生成视频" }).click();
        const events = await page.evaluate(() => (window as unknown as { __qaEvents: Array<Record<string, unknown>> }).__qaEvents);
        expect(events.some((e) => e.type === "askAssistant" && String(e.prompt).includes("@[node:img-qa-1]") && e.autoSend === false)).toBe(true);
        expect(events.some((e) => e.type === "superResolve" && e.nodeId === "img-qa-1")).toBe(true);

        // 基础编辑 contains 局部重绘 + 裁切/标注/调色
        await page.getByRole("button", { name: "基础编辑" }).click();
        await page.getByRole("menuitem", { name: "局部重绘" }).waitFor();
        await page.getByRole("menuitem", { name: "裁切" }).waitFor();
        await page.getByRole("menuitem", { name: "调色" }).waitFor();

        // 图片工具 contains 画面调整 (表情调整) + 进阶工具 (智能抠图) without 裁切/标注
        await page.getByRole("button", { name: "图片工具" }).click();
        await page.getByRole("menuitem", { name: "表情调整" }).waitFor();
        await page.getByRole("menuitem", { name: "智能抠图" }).waitFor();

        await page.goto(`${server.url}?theme=light&node=image`);
        await page.getByRole("button", { name: "问助手" }).click();
        await page.getByRole("menuitem", { name: "以此图生成视频" }).waitFor();
        expect(await page.getByRole("button", { name: "重新生成", exact: true }).count()).toBe(0);
        await maybeShot(page, "slice2-canvas-image-toolbar-light");
    } finally {
        await page.close();
    }
}, 45_000);

test("video toolbar groups keyframes, subtitles and editing under video processing", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(`${server.url}?theme=dark&node=video`);
        await page.getByRole("button", { name: "问助手" }).waitFor({ timeout: 8000 });
        await page.getByRole("button", { name: "视频处理" }).waitFor();
        expect(await page.getByRole("button", { name: "关键帧截取" }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "视频后期" }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "视频设置" }).count()).toBe(0);

        await page.getByRole("button", { name: "视频处理" }).click();
        await page.getByRole("menuitem", { name: "截取当前帧", exact: true }).waitFor();
        await page.getByRole("menuitem", { name: "字幕", exact: true }).waitFor();
        await page.getByRole("menuitem", { name: "剪辑", exact: true }).waitFor();
        await maybeShot(page, "slice2-canvas-video-toolbar-dark");

    } finally {
        await page.close();
    }
}, 45_000);
