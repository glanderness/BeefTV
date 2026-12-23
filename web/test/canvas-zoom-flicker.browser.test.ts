import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";
import { existsSync, readFileSync } from "node:fs";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

const pngColors = ["#e87a4a", "#3d6b99", "#3c8a66", "#b84a6b", "#c99b3b", "#6b54b8", "#3f8c9c"];

function readCss(relPath: string) {
    return readFileSync(`${import.meta.dir}/../src/styles/${relPath}`, "utf8");
}

function stripTailwindLayers(css: string) {
    return css.replace(/@layer\s+utilities\s*\{/, "").replace(/\}\s*$/, "");
}

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-zoom-flicker-harness.tsx"],
        target: "browser",
        define: {
            "process.env.NODE_ENV": '"production"',
            "import.meta.env": '{"DEV":false,"PROD":true,"MODE":"production","VITE_CANVAS_LOCAL_MODE":"true","VITE_CANVAS_BACKEND_URL":"/api"}',
        },
        plugins: [{
            name: "aliases",
            setup(builder) {
                builder.onResolve({ filter: /^\.\.?\/.*(?:canvas-theme|user-scope)$/ }, (args) => ({ path: Bun.resolveSync(args.path, args.resolveDir) }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
                builder.onLoad({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, () => ({ contents: "export default ''", loader: "js" }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();
    const shellCss = readCss("globals/shell/typography-and-workspace-shell.css");
    const inspectorCss = readCss("globals/canvas/canvas-node-inspector.css");
    const mediaCss = readCss("globals/canvas/canvas-node-shell-and-inline.css");
    const checkerMatch = shellCss.match(/\.media-alpha-checker\s*\{[^}]+\}/);
    const checkerCss = checkerMatch ? checkerMatch[0] : ".media-alpha-checker{background:repeating-conic-gradient(#777 0% 25%,#444 0% 50%) 0 0/16px 16px}";

    const html = `<!doctype html><html><head><style>
        html,body,#root{margin:0;width:100vw;height:100vh;overflow:hidden;background:#0f0f0f;font-family:system-ui,sans-serif}
        :root{--node-radius:12px;--motion-state:180ms;--ease-spring:cubic-bezier(0.22,1,0.36,1)}
        .relative{position:relative}.absolute{position:absolute}.block{display:block}.grid{display:grid}.place-items-center{place-items:center}
        .h-full,.size-full{height:100%}.w-full,.size-full{width:100%}.overflow-hidden{overflow:hidden}.select-none{user-select:none}
        .pointer-events-none{pointer-events:none}.object-contain{object-fit:contain}.origin-top-left{transform-origin:0 0}
        ${checkerCss}
        ${stripTailwindLayers(inspectorCss)}
        ${stripTailwindLayers(mediaCss)}
    </style></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`;

    server = Bun.serve({
        port: 0,
        fetch(req) {
            const url = new URL(req.url);
            if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            return new Response(html, { headers: { "Content-Type": "text/html" } });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function setupImageRoutes(page: import("playwright").Page) {
    const buffers: Record<string, Buffer> = {};
    const generated = await page.evaluate((colors) => {
        return colors.map((color, i) => {
            const c = document.createElement("canvas");
            c.width = 640;
            c.height = 420;
            const ctx = c.getContext("2d")!;
            const grad = ctx.createLinearGradient(0, 0, 640, 420);
            grad.addColorStop(0, color);
            grad.addColorStop(1, "#f2d6b3");
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, 640, 420);
            ctx.fillStyle = "rgba(255,255,255,0.85)";
            ctx.font = "bold 48px sans-serif";
            ctx.fillText(`Node ${i + 1}`, 40, 220);
            return c.toDataURL("image/png");
        });
    }, pngColors);
    generated.forEach((dataUrl, i) => {
        buffers[`zoom-flicker-${i + 1}`] = Buffer.from(dataUrl.split(",")[1]!, "base64");
    });
    await page.route("**/api/resources/*/asset/**", (route) => {
        const match = route.request().url().match(/zoom-flicker-\d+/);
        const body = match ? buffers[match[0]] : buffers["zoom-flicker-1"];
        return route.fulfill({
            status: 200,
            contentType: "image/png",
            headers: { "Cache-Control": "public, max-age=3600" },
            body,
        });
    });
}

async function sampleZoomProbe(page: import("playwright").Page, durationMs: number) {
    return page.evaluate((ms) => new Promise<{
        frames: number;
        minOpacity: number;
        animationStarts: number;
        activeAnimations: number;
        loadingPlaceholderFrames: number;
    }>((resolve) => {
        let frames = 0;
        let minOpacity = 1;
        let animationStarts = 0;
        let activeAnimations = 0;
        let loadingPlaceholderFrames = 0;
        const onAnim = (event: Event) => {
            if (event.target instanceof HTMLImageElement) animationStarts += 1;
        };
        document.addEventListener("animationstart", onAnim, true);
        const endAt = performance.now() + ms;
        const tick = () => {
            frames += 1;
            if (document.querySelector('[aria-label="正在加载图片"]')) loadingPlaceholderFrames += 1;
            document.querySelectorAll<HTMLImageElement>("img").forEach((img) => {
                const style = getComputedStyle(img);
                const opacity = Number.parseFloat(style.opacity);
                if (Number.isFinite(opacity)) minOpacity = Math.min(minOpacity, opacity);
                if (img.getAnimations().length > 0) activeAnimations += 1;
            });
            if (performance.now() < endAt) {
                requestAnimationFrame(tick);
            } else {
                document.removeEventListener("animationstart", onAnim, true);
                resolve({ frames, minOpacity, animationStarts, activeAnimations, loadingPlaceholderFrames });
            }
        };
        requestAnimationFrame(tick);
    }), durationMs);
}

test("滑轮单格缩放后图片不会重播淡入动画或闪烁棋盘格", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await setupImageRoutes(page);
        await page.goto(`${server.url}?scale=0.55`);
        await page.waitForFunction(() => (window as any).zoomHarnessReady === true);
        await page.waitForFunction(() => {
            const imgs = Array.from(document.querySelectorAll("img"));
            return imgs.length === 7 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        });
        await page.waitForTimeout(250);

        await page.mouse.move(640, 400);
        const probePromise = sampleZoomProbe(page, 600);
        await page.mouse.wheel(0, -100);
        await page.waitForTimeout(220);
        await page.mouse.wheel(0, -100);
        const probe = await probePromise;

        expect(probe.frames).toBeGreaterThan(5);
        expect(probe.animationStarts).toBe(0);
        expect(probe.activeAnimations).toBe(0);
        expect(probe.minOpacity).toBeGreaterThanOrEqual(0.99);
        expect(probe.loadingPlaceholderFrames).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("从远景概览放大退出 LOD 时不闪空占位图标或透明淡入", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await setupImageRoutes(page);
        await page.goto(`${server.url}?scale=0.38`);
        await page.waitForFunction(() => (window as any).zoomHarnessReady === true);
        await page.waitForFunction(() => (window as any).isLodActive() === true);
        await page.waitForTimeout(200);

        await page.mouse.move(640, 400);
        const probePromise = sampleZoomProbe(page, 650);
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(280);
        const probe = await probePromise;

        expect(await page.evaluate(() => (window as any).isLodActive())).toBe(false);
        expect(probe.loadingPlaceholderFrames).toBe(0);
        expect(probe.animationStarts).toBe(0);
        expect(probe.activeAnimations).toBe(0);
        expect(probe.minOpacity).toBeGreaterThanOrEqual(0.99);
        const imgsLoaded = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll("img"));
            return imgs.length === 7 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        });
        expect(imgsLoaded).toBe(true);
    } finally {
        await page.close();
    }
}, 30000);
