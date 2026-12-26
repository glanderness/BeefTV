import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";
import { existsSync } from "node:fs";
import { compileAppGlobalsStyles } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-storyboard-layout-harness.tsx"], target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "source-alias", setup(builder) {
        builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        builder.onLoad({ filter: /src\/components\/model-logo\.tsx$/ }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
    const emittedCss = (await Promise.all(build.outputs.filter(o => o.path.endsWith(".css")).map(o => o.text()))).join("\n");
    const appCss = await compileAppGlobalsStyles();
    const css = appCss + "\n" + emittedCss;
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ headless: true, executablePath });
}, 30_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("mounting an assistant storyboard does not write its default height; editing still resizes", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 992 } });
    try {
        await page.goto(server.url + "?node");
        const input = page.getByRole("textbox", { name: "分镜剧情与项目设定" });
        await input.waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect(await page.getByTestId("height-writes").textContent()).toBe("0");
        await input.fill(Array.from({ length: 12 }, (_, i) => `第${i + 1}段：夜雨里的一家咖啡馆。`).join("\n"));
        await page.waitForFunction(() => Number(document.querySelector('[data-testid="height-writes"]')?.textContent) > 0);
    } finally { await page.close(); }
}, 15000);

for (const mode of ["light", "dark"]) {
    test(`storyboard fixed cells hide scrolling content in ${mode} mode`, async () => {
        const page = await browser.newPage({ viewport: { width: 1440, height: 992 } });
        try {
            await page.goto(server.url + "?" + mode);
            await page.getByRole("dialog").waitFor();
            await page.locator('[data-slot="table-tbody"] tr[data-slot="table-row"]').first().waitFor();
            const checkOpaque = async () => {
                const colors = await page.locator('[data-slot="table-head"] th[data-fixed], [data-slot="table-row"] td[data-fixed]').evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
                expect(colors.length).toBeGreaterThan(4);
                for (const color of colors) expect(color).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
            };
            await checkOpaque();
            await page.locator('[data-slot="table-tbody"] tr[data-slot="table-row"]').first().getByRole("checkbox").check();
            await page.locator('[data-slot="table-tbody"] tr[data-slot="table-row"]').nth(1).hover();
            await checkOpaque();
            await page.locator('[data-slot="table-body"]').evaluate((body) => { body.scrollLeft = body.scrollWidth; });
            await checkOpaque();
            const layout = await page.locator('[data-slot="table-tbody"] tr[data-slot="table-row"]').first().evaluate((row) => {
                const cells = [...row.querySelectorAll("td")];
                const actions = cells.at(-1)!.getBoundingClientRect();
                const assets = cells.at(-2)!.getBoundingClientRect();
                const input = row.querySelector('[data-slot="input-number"]')!;
                const duration = input.closest("td")!.getBoundingClientRect();
                const field = input.getBoundingClientRect();
                return { assetsRight: assets.right, actionsLeft: actions.left, fieldWidth: field.width, durationWidth: duration.width };
            });
            expect(layout.assetsRight).toBeLessThanOrEqual(layout.actionsLeft + 1);
            expect(layout.fieldWidth).toBeLessThan(layout.durationWidth);
        } finally { await page.close(); }
    }, 15_000);
}
