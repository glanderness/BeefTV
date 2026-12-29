import { guideMarkdown } from "./helpers/guide-markdown";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
let turns: Record<string, any>[], active: Record<string, any> | null;
let stream: ReadableStreamDefaultController<Uint8Array> | null;
let holdHistory = false, historyReads: Array<() => void>;
let chats = 0, supplements = 0, taskSubmissions = 0;
const turn = (id: string, invalidated = false) => ({ turnId: id, userText: `请求${id}`, selectedNodeIds: [], reply: `方案${id}`, toolCalls: [], change: null,
    proposals: [{ proposalId: id, kind: "image", nodeIds: [id], model: "图片模型" }], proposalsInvalidated: invalidated, error: null, cancelled: false, createdAt: "2026-10-18" });
beforeEach(() => {
    // Both valid historical cards survive until the server says otherwise. Do not use last-turn heuristics.
    turns = [turn("old"), turn("current")]; active = null; stream = null;
    holdHistory = false; historyReads = []; chats = supplements = taskSubmissions = 0;
});
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/assistant-proposal-invalidation-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
        "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [guideMarkdown, { name: "test-source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(output => output.path.endsWith(".css"))?.text() || "";
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({ port: 0, async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (path.endsWith("/assistant/ui-session")) return ok({ token: "synthetic", expiresAt: new Date(Date.now() + 1800000).toISOString() });
        if (path.endsWith("/assistant/status")) return ok({ available: true });
        if (path.endsWith("/assistant/sessions")) return ok({ currentSessionId: "s1", sessions: [] });
        if (path.endsWith("/assistant/history")) {
            if (holdHistory) await new Promise<void>(resolve => { historyReads.push(resolve); });
            return ok({ sessionId: "s1", turns, active });
        }
        if (path.endsWith("/assistant/turns") && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            chats++;
            turns = turns.map(item => ({ ...item, proposalsInvalidated: true }));
            return ok({ admitted: true, sessionId: "s1", turnId: "fresh", requestId: body.requestId, status: "running" });
        }
        if (path.includes("/assistant/turns/") && path.endsWith("/stream")) {
            return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), { headers: { "content-type": "application/x-ndjson" } });
        }
        if (path.endsWith("/assistant/steer")) { supplements++; return ok({ accepted: true }); }
        if (path.includes("/tasks") && req.method === "POST") { taskSubmissions++; return new Response(null, { status: 500 }); }
        if (path.startsWith("/api/")) return ok({});
        return new Response('<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script></html>', { headers: { "content-type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("historical proposal cards stay read-only archived and reflect server invalidation after a new turn", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const archivedText = page.getByText("旧版生成方案已归档，不再提供确认按钮；如需生成请在对话中重新发起。", { exact: true });
        await archivedText.nth(1).waitFor();
        expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "先不用", exact: true }).count()).toBe(0);
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("改成新的方案");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.getByRole("button", { name: "停止", exact: true }).waitFor();
        for (let i = 0; i < 100 && !stream; i++) await new Promise(resolve => setTimeout(resolve, 10));
        expect(stream).not.toBeNull();
        holdHistory = true;
        const fresh = turn("fresh"); turns.push(fresh);
        stream.enqueue(new TextEncoder().encode(JSON.stringify({ type: "turn_end", ...fresh, sessionId: "s1" }) + "\n")); stream.close(); stream = null;
        await page.getByText("方案fresh", { exact: true }).waitFor();
        for (let i = 0; i < 100 && !historyReads.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
        expect(historyReads.length).toBe(1);
        await page.evaluate(() => { void (window as any).proposalFixture.refresh(); });
        for (let i = 0; i < 100 && historyReads.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
        historyReads.shift()!();
        holdHistory = false; historyReads.shift()!();
        await page.getByText("已失效，请让助手重新提出生成方案。", { exact: true }).nth(1).waitFor();
        expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "先不用", exact: true }).count()).toBe(0);
        expect(chats).toBe(1); expect(taskSubmissions).toBe(0);
        await page.reload();
        await page.getByText("已失效，请让助手重新提出生成方案。", { exact: true }).nth(1).waitFor();
        expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(0);
    } finally { holdHistory = false; historyReads.forEach(resolve => resolve()); try { stream?.close(); } catch {} await page.close(); }
}, 20000);

test("a steer supplement keeps historical archived cards non-invalidated and read-only after refresh", async () => {
    active = { turnId: "active", userText: "继续制作", selectedNodeIds: [], status: "running", createdAt: "2026-10-18" };
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        await page.getByRole("button", { name: "停止", exact: true }).waitFor();
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("补充：保留暖色");
        await page.getByRole("button", { name: /^补\s*充$/ }).click();
        await page.getByText("助手已收到补充要求。", { exact: true }).waitFor();
        active = null; turns.push({ ...turn("active"), userText: "继续制作", proposals: [], supplements: ["补充：保留暖色"] });
        await page.evaluate(() => (window as any).proposalFixture.refresh());
        await page.getByRole("button", { name: "停止", exact: true }).waitFor({ state: "hidden" });
        expect(await page.getByText("旧版生成方案已归档，不再提供确认按钮；如需生成请在对话中重新发起。", { exact: true }).count()).toBe(2);
        expect(await page.getByText("已失效，请让助手重新提出生成方案。", { exact: true }).count()).toBe(0);
        expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(0);
        expect(supplements).toBe(1); expect(chats).toBe(0); expect(taskSubmissions).toBe(0);
    } finally { await page.close(); }
}, 20000);
