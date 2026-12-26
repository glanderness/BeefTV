import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { compileAppStyles } from "./helpers/app-styles";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let calls: string[] = [];
let fail = false;
let gate: Promise<void> | undefined;
let release: (() => void) | undefined;
let received: (() => void) | undefined;

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-delete-confirmation-harness.tsx"], target: "browser",
        define: { "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "isolated-workspace", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            builder.onLoad({ filter: /workspace-project-repository\.ts$/ }, () => ({ loader: "ts", contents: `export async function restoreDeletedCanvasProjects() { throw new Error("unexpected restore"); } export async function deleteWorkspaceCanvasProjects(ids) { for (const id of ids) { const response = await fetch('/delete/' + id, {method:'DELETE'}); if (!response.ok) throw new Error('删除失败，请重试'); } }` }));
            builder.onLoad({ filter: /canvas-project-card\.tsx$/ }, () => ({ loader: "tsx", contents: "export const ProjectPreview = () => null;" }));
            builder.onLoad({ filter: /use-asset-store\.ts$/ }, () => ({ loader: "ts", contents: `export const useAssetStore = select => select({cleanupImages: async () => {}});` }));
            builder.onLoad({ filter: /workspace-mode\.ts$/ }, () => ({ loader: "ts", contents: `export const isLocalWorkspaceMode = () => true;` }));
        } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await compileAppStyles([await build.outputs.find(output => output.path.endsWith(".css"))!.text()]);
    server = Bun.serve({ port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "application/javascript" } });
        if (request.method === "DELETE") {
            calls.push(path);
            received?.();
            if (gate) await gate;
            return new Response("", { status: fail ? 500 : 200 });
        }
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><body class="app-product-overlays"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { release?.(); await browser?.close(); server?.stop(true); });
beforeEach(() => { calls = []; fail = false; gate = undefined; release = undefined; });

for (const action of ["删除单个", "批量删除"]) test(`${action}: opening and cancelling never deletes`, async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: action, exact: true }).click();
        await page.getByRole("dialog").waitFor();
        expect(calls).toEqual([]);
        await page.getByRole("button", { name: "取消", exact: true }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
        expect(calls).toEqual([]);
    } finally { await page.close(); }
}, 30000);

test("confirmation reads current targets and rejects repeated clicks while pending", async () => {
    const page = await browser.newPage();
    gate = new Promise(resolve => { release = resolve; });
    const requestReceived = new Promise<void>(resolve => { received = resolve; });
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "批量删除", exact: true }).click();
        await page.evaluate(() => (window as any).__deletion.select(["c2"]));
        await page.getByRole("button", { name: "删除", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
        await requestReceived;
        expect(calls).toEqual(["/delete/c2"]);
        expect(await page.getByRole("button", { name: "取消", exact: true }).isDisabled()).toBe(true);
        release!();
        await page.getByRole("dialog").waitFor({ state: "detached" });
    } finally { received = undefined; release?.(); await page.close(); }
}, 30000);

test("failure stays visible and retry succeeds", async () => {
    const page = await browser.newPage();
    try {
        fail = true;
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "删除单个", exact: true }).click();
        await page.getByRole("button", { name: "删除", exact: true }).click();
        await page.getByRole("alert").waitFor();
        expect(calls).toEqual(["/delete/c1"]);
        fail = false;
        await page.getByRole("button", { name: "删除", exact: true }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
        expect(calls).toEqual(["/delete/c1", "/delete/c1"]);
    } finally { await page.close(); }
}, 30000);

test("name and imperative dialogs share typography, keyboard handling and narrow-window layout", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 560 } });
    page.setDefaultTimeout(3500);
    try {
        await page.goto(server.url.toString());
        await page.getByText("改名").click();
        const field = page.getByLabel("项目名称");
        await field.waitFor();
        expect(await field.evaluate((el: HTMLInputElement) => el.selectionEnd)).toBe(2);
        await field.fill("  ");
        await field.press("Enter");
        expect(await page.getByText("保存").isDisabled()).toBe(true);
        const heading = page.locator("[data-slot='modal-title']");
        expect(await heading.evaluate(el => getComputedStyle(el).fontSize)).toBe("16px");
        await field.fill("新项目");
        await field.press("Enter");
        await page.getByText("打开确认").click();
        const confirm = page.locator('[data-slot="confirm-title"]');
        await confirm.waitFor();
        expect(await confirm.evaluate(el => getComputedStyle(el).fontSize)).toBe("16px");
        expect(await page.locator('[data-slot="confirm-actions"] [data-slot="button"][data-danger="true"]').innerText()).toBe("清空");
        const confirmDialog = page.getByRole("dialog", { name: "清空记录？" });
        expect(await confirmDialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await confirmDialog.getByText("取消").click();
        expect(calls).toEqual([]);
    } finally { await page.close(); }
}, 15000);

test("Escape dismisses only the nested permanent-delete prompt and preserves selection", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(3500);
    try {
        await page.goto(server.url.toString());
        await page.getByText("打开回收站").click();
        await page.getByLabel("全选回收站项目").check();
        await page.getByText("彻底删除", { exact: true }).click();
        const confirmation = page.getByRole("dialog", { name: "确认彻底删除？" });
        await confirmation.waitFor();
        await page.keyboard.press("Escape");
        await confirmation.waitFor({ state: "hidden" });
        expect(await page.getByLabel("全选回收站项目").isChecked()).toBe(true);
        await page.getByText("彻底删除", { exact: true }).click();
        await page.getByText("确认删除", { exact: true }).click();
        await page.getByText("回收站是空的").waitFor();
    } finally { await page.close(); }
}, 15000);

test("Escape returns focus to the name dialog trigger after the fade", async () => {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(3500);
    try {
        await page.goto(new URL("?motion", server.url).toString());
        const trigger = page.getByRole("button", { name: "改名", exact: true });
        await trigger.focus();
        await trigger.press("Enter");
        const dialog = page.getByRole("dialog", { name: "命名项目" });
        await dialog.waitFor();
        await dialog.getByLabel("项目名称").press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => document.activeElement?.textContent === "改名");
    } finally { await page.close(); }
}, 15000);
