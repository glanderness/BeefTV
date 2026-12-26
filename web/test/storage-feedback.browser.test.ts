import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { compileAppStyles } from "./helpers/app-styles";
for (const width of [1440, 390]) for (const dark of [false, true]) test(`reference transport and storage check ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.goto(server.url + "?transport&auto" + (dark ? "&dark" : ""));
        await page.getByRole("combobox", { name: "图片传输方式" }).click();
        await page.getByText("直接传素材", { exact: true }).click();
        await page.getByRole("combobox", { name: "视频传输方式" }).click();
        await page.locator("[data-slot='select-dropdown'][data-open='true']:visible").getByText("手动填写 HTTPS 链接", { exact: true }).click();
        await page.getByRole("button", { name: "配置云端素材库" }).click();
        await page.getByRole("button", { name: "保存并测试上传" }).click();
        await page.getByText("存储测试通过", { exact: true }).waitFor();
        await page.getByText("上传、公开读取和测试文件清理均已通过", { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
        await page.screenshot({ path: import.meta.dir + `/../../output/reference-transport-${width}-${dark}.png`, fullPage: true });
        await page.getByRole("textbox", { name: "S3 端点" }).fill("https://changed.example.com");
        expect(await page.getByText("存储测试通过", { exact: true }).count()).toBe(0);
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 30000);

test("failed storage check keeps an actionable HTTP status", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url + "?transport&auto&test-error");
        await page.getByRole("button", { name: "配置云端素材库" }).click();
        await page.getByRole("button", { name: "保存并测试上传" }).click();
        await page.getByText("存储测试未通过", { exact: true }).waitFor();
        await page.getByText(/HTTP 403/).waitFor();
        expect(await page.getByText("存储测试通过", { exact: true }).count()).toBe(0);
    } finally { await page.close(); }
}, 30000);

test("system drive suggestion opens migration drawer pre-filled with recommended directory", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
        await page.goto(server.url + "?system-drive-suggest");
        await page.getByText("系统盘空间建议", { exact: true }).waitFor();
        await page.getByText(/D:\\BeefTVData/).waitFor();
        await page.getByText(/256\.0 GB/).waitFor();
        await page.getByText(/当前约占 1\.0 GB/).waitFor();
        await page.getByRole("button", { name: "迁至 D 盘" }).click();
        await page.getByText("更改工作区目录", { exact: true }).waitFor();
        await page.getByText(/已为你填好推荐目录/).waitFor();
        const input = page.locator("#storage-target");
        expect(await input.inputValue()).toBe("D:\\BeefTVData");

        await page.goto(server.url.href);
        await page.getByRole("region", { name: "本地存储", exact: true }).waitFor();
        expect(await page.getByText("系统盘空间建议", { exact: true }).count()).toBe(0);
    } finally { await page.close(); }
}, 30000);

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
for (const width of [1440, 390]) for (const dark of [false, true]) test(`storage password matches ordinary field height ${width} dark=${dark}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
        await page.goto(server.url + (dark ? "?dark" : ""));
        await page.getByRole("region", { name: "本地存储", exact: true }).waitFor();
        await page.getByRole("button", { name: "配置云端素材库" }).click();
        const secret = page.locator('input[aria-label="Secret Access Key"]');
        await secret.waitFor({ state: "visible" });
        const geometry = () => secret.evaluate(input => {
            const wrapper = input.closest('[data-slot="input"]')!;
            const ordinary = document.querySelector('input[aria-label="存储桶公网地址"]')!;
            return {
                password: wrapper.getBoundingClientRect().height,
                ordinary: ordinary.getBoundingClientRect().height,
                innerBackground: getComputedStyle(input).backgroundColor,
            };
        });
        let bounds = await geometry();
        expect(bounds.ordinary).toBe(38);
        expect(bounds.password).toBe(bounds.ordinary);
        expect(bounds.innerBackground).toBe("rgba(0, 0, 0, 0)");
        await secret.fill("fixture-secret");
        await secret.focus();
        bounds = await geometry();
        expect(bounds.password).toBe(bounds.ordinary);
        // CI 的无头浏览器里眼睛图标可能量不出尺寸；这里只验证切换明文后的高度，直接触发点击。
        await page.locator('[data-slot="password-toggle"]').dispatchEvent("click");
        expect(await secret.getAttribute("type")).toBe("text");
        bounds = await geometry();
        expect(bounds.password).toBe(bounds.ordinary);
        expect(bounds.innerBackground).toBe("rgba(0, 0, 0, 0)");
    } finally {
        await page.close();
    }
}, 30000);
beforeAll(async () => {
    const stubs: Record<string, string> = {
        "@/services/model-config-repository": "export const flushModelConfig=async()=>{}; export const hydrateModelConfig=async()=>({config:{channels:[]},health:'ready'}); export const withoutModelConfigAutosave=(fn)=>fn(); export const getModelConfigPersistenceState=()=>({dirty:false,status:'ready'});",
        "@/services/local-workspace-sync": "export const saveRemoteUserDataNow=async()=>{};",
        "@/lib/canvas/canvas-project-generation": "export const isAudioFile=(file)=>file.type.startsWith('audio/');",
    };
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/storage-feedback-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [
            {
                name: "aliases",
                setup(builder) {
                    builder.onResolve({ filter: /^@\// }, (args) => (args.path in stubs ? { path: args.path, namespace: "stub" } : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
                    builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: stubs[args.path], loader: "tsx", resolveDir: import.meta.dir }));
                },
            },
        ],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await compileAppStyles(await Promise.all(build.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text())));
    let fixtureCanvasDocumentMB = 64;
    let rejectNextCanvasLimitPatch = false;
    server = Bun.serve({
        port: 0,
        fetch: async (req) => {
            const url = new URL(req.url);
            const path = url.pathname;
            if (path === "/app.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (path === "/style.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            if (path === "/api/resources/storage-usage") {
                if (req.method === "GET") {
                    return Response.json({ code: 0, msg: "ok", data: { usage: { usedBytes: 0, totalBytes: 1024 ** 3 }, canvasDocumentMB: fixtureCanvasDocumentMB } });
                }
                if (req.method === "PATCH") {
                    if (rejectNextCanvasLimitPatch) {
                        rejectNextCanvasLimitPatch = false;
                        return Response.json({ code: 500, msg: "容量配置写入失败" }, { status: 500 });
                    }
                    const body = (await req.json()) as { canvasDocumentMB?: number };
                    fixtureCanvasDocumentMB = Number(body.canvasDocumentMB ?? 64);
                    return Response.json({ code: 0, msg: "ok", data: { canvasDocumentMB: fixtureCanvasDocumentMB } });
                }
            }
            if (url.searchParams.has("reject-canvas-limit")) {
                rejectNextCanvasLimitPatch = true;
                fixtureCanvasDocumentMB = 64;
            }
            return new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script type="module" src="/app.js"></script>', {
                headers: { "Content-Type": "text/html" },
            });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => {
    await browser?.close();
    server?.stop(true);
}, 30000);
test("migration restart advice stays visible while technical details are collapsed", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url + "?migration-error");
        await page.getByRole("button", { name: "更改目录" }).click();
        await page.getByRole("button", { name: "选择文件夹", exact: true }).click();
        await page.getByRole("button", { name: "迁移旧数据并使用新目录" }).click();
        await page.getByText("迁移未完成，原数据已保留，但工作区未能重新打开。请重启 BeefTV", { exact: true }).waitFor();
        expect(await page.getByText(/fixture failure/).isVisible()).toBe(false);
        await page.getByText("错误详情", { exact: true }).click();
        expect(await page.getByText(/fixture failure/).isVisible()).toBe(true);
    } finally {
        await page.close();
    }
}, 30000);
test("failed cleanup closes stale confirmation and retains honest retry state", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url + "?cleanup-error");
        expect(await page.getByText(/原目录可能已部分清理/).count()).toBe(0);
        await page.screenshot({ path: import.meta.dir + "/../../output/storage-before-cleanup.png" });
        await page.getByRole("button", { name: "清理原目录，释放磁盘空间" }).click();
        await page.getByRole("button", { name: "确认并清理", exact: true }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.getByText("临时文件仍在使用中，请重启 BeefTV 后再次清理。当前存储目录不受影响", { exact: true }).waitFor();
        expect(await page.getByText(/原数据仍保留在/).count()).toBe(0);
        await page.getByText(/请保留当前存储目录/).waitFor();
        await page.screenshot({ path: import.meta.dir + "/../../output/storage-cleanup-interrupted.png" });
        await page.getByRole("button", { name: "清理原目录，释放磁盘空间" }).click();
        await page.getByText(/可释放约 0.0 GB/).waitFor();
    } finally {
        await page.close();
    }
}, 30000);
for (const width of [1440, 390])
    for (const dark of [false, true])
        test(`storage and URL entry ${width}px dark=${dark}`, async () => {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            try {
                await page.goto(server.url + (dark ? "?dark" : ""));
                await page.getByRole("button", { name: "更改目录" }).click();
                await page.getByRole("button", { name: "选择文件夹", exact: true }).click();
                expect(await page.getByRole("textbox", { name: "新存储目录" }).inputValue()).toBe("D:\\BeefTV");
                await page.getByRole("button", { name: "迁移旧数据并使用新目录" }).click();
                await page.getByText("D:\\BeefTV", { exact: true }).waitFor();
                await page.getByRole("button", { name: "清理原目录，释放磁盘空间" }).click();
                await page.getByRole("button", { name: "确认并清理", exact: true }).click();
                await page.getByRole("button", { name: "清理原目录，释放磁盘空间" }).waitFor({ state: "detached" });
                await page.getByRole("button", { name: "添加测试素材" }).click();
                const linkTrigger = page.getByRole("button", { name: "通过链接添加" });
                expect(await linkTrigger.getAttribute("aria-expanded")).toBe("false");
                await linkTrigger.click();
                const input = page.getByRole("textbox", { name: "在线素材地址" });
                await input.fill("http://cdn.example.com/image.png");
                expect(await page.getByRole("button", { name: "添加链接", exact: true }).isDisabled()).toBe(true);
                await input.fill("https://cdn.example.com/image.png");
                const bounds = await page.getByRole("dialog").boundingBox();
                expect(bounds!.x).toBeGreaterThanOrEqual(0);
                expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
                await page.screenshot({ path: import.meta.dir + `/../../output/storage-url-${width}-${dark}.png` });
                await page.getByRole("button", { name: "添加链接", exact: true }).click();
                await page.getByText("image:https://cdn.example.com/image.png", { exact: true }).waitFor();
                await page.getByRole("region", { name: "本地存储", exact: true }).waitFor();
                await page.getByRole("button", { name: "配置云端素材库" }).click();
                await page.getByRole("textbox", { name: "S3 端点", exact: true }).fill("https://s3.example.com");
                await page.getByRole("textbox", { name: "Secret Access Key", exact: true }).fill("fixture-secret");
                await page.getByRole("button", { name: "保存云端素材库配置" }).click();
                await page.getByPlaceholder("已保存，留空保持").waitFor();
                expect(await page.getByRole("textbox", { name: "Secret Access Key", exact: true }).inputValue()).toBe("");
                expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
                expect(errors).toEqual([]);
            } finally {
                await page.close();
            }
        }, 30000);
test("the compact upload dialog retains selected files across a link error and retry", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url + "?import-error");
        await page.getByRole("button", { name: "添加测试素材" }).click();
        const dialog = page.getByRole("dialog", { name: "添加素材" });
        const input = dialog.locator('input[type="file"]');
        await input.setInputFiles({ name: "镜头.txt", mimeType: "text/plain", buffer: Buffer.from("镜头说明") });
        const droppedFiles = await page.evaluateHandle(() => {
            const transfer = new DataTransfer();
            transfer.items.add(new File(["# 待移除"], "删掉.md", { type: "text/markdown" }));
            transfer.items.add(new File(["不支持"], "其他.xyz", { type: "application/octet-stream" }));
            return transfer;
        });
        await dialog.locator('[data-slot="upload-dragger"]').dispatchEvent("drop", { dataTransfer: droppedFiles });
        await dialog.getByRole("alert").getByText(/不支持「其他.xyz」/).waitFor();
        await dialog.getByRole("button", { name: "添加到画布（2）", exact: true }).waitFor();
        await dialog.getByRole("button", { name: "移除 删掉.md", exact: true }).click();
        const disclosure = dialog.getByRole("button", { name: "通过链接添加" });
        await disclosure.press("Enter");
        const url = dialog.getByRole("textbox", { name: "在线素材地址" });
        await url.fill("https://cdn.example.com/reference.mp4");
        await dialog.getByRole("combobox", { name: "素材类型" }).click();
        await page.locator("[data-slot='select-dropdown'][data-open='true']:visible").getByText("视频", { exact: true }).click();
        await url.press("Enter");
        await dialog.getByText("素材链接暂时不可用，请重试。", { exact: true }).waitFor();
        expect(await url.inputValue()).toBe("https://cdn.example.com/reference.mp4");
        await url.press("Enter");
        await dialog.getByText("链接已添加，已选文件可继续添加。", { exact: true }).waitFor();
        await page.getByText("video:https://cdn.example.com/reference.mp4", { exact: true }).waitFor({ state: "attached" });
        await dialog.getByRole("button", { name: "添加到画布（1）", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByText("文件：镜头.txt", { exact: true }).waitFor();
    } finally {
        await page.close();
    }
}, 30000);

test("enabled own storage supplies links and public-read failures allow manual HTTPS retry", async () => {
    for (const reject of [false, true]) {
        const page = await browser.newPage();
        try {
            await page.goto(server.url + "?auto" + (reject ? "&reject" : ""));
            await page.getByRole("button", { name: "生成测试", exact: true }).click();
            if (reject) {
                await page.getByText("对象存储上传未完成", { exact: true }).waitFor();
                expect(await page.getByRole("button", { name: "使用链接并生成" }).isDisabled()).toBe(true);
                await page.getByRole("textbox", { name: "参考图片", exact: true }).fill("https://cdn.example.com/manual-image");
                await page.getByRole("button", { name: "使用链接并生成" }).click();
            }
            await page.getByText(reject ? "https://cdn.example.com/manual-image" : "https://cdn.example.com/owned-image", { exact: true }).waitFor();
            expect(await page.getByRole("dialog").count()).toBe(0);
        } finally {
            await page.close();
        }
    }
}, 30000);
test("custom single-canvas capacity limit can be customized or set to unlimited", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(String(server.url) + "?reject-canvas-limit");
        await page.getByRole("region", { name: "本地存储", exact: true }).waitFor();
        await page.getByRole("button", { name: "编辑单画布容量上限" }).click();
        const input = page.getByRole("textbox", { name: "单画布容量上限（MB）" });
        await input.waitFor({ state: "visible" });
        expect(await input.inputValue()).toBe("64");
        await input.fill("128");
        await page.getByRole("button", { name: "保存容量设置", exact: true }).click();
        await page.getByRole("region", { name: "本地存储", exact: true }).getByRole("alert").filter({ hasText: "容量配置写入失败" }).waitFor();
        await page.getByText(/当前生效上限：64 MB/).waitFor();
        await input.fill("256");
        await page.getByRole("button", { name: "保存容量设置", exact: true }).click();
        await page.getByText("256 MB", { exact: true }).waitFor();
        await page.getByRole("button", { name: "编辑单画布容量上限" }).click();
        await page.getByRole("button", { name: "不限制", exact: true }).click();
        await page.getByRole("button", { name: "编辑单画布容量上限" }).click();
        await page.getByText(/当前生效上限：不限制/).waitFor();
        expect(await input.inputValue()).toBe("0");
    } finally {
        await page.close();
    }
}, 30000);
for (const width of [1440, 390])
    for (const dark of [false, true])
        test(`auto-download directory controls and unavailable state ${width}px dark=${dark}`, async () => {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            try {
                await page.goto(String(server.url) + (dark ? "?dark" : ""));
                await page.getByText("C:\\Users\\Creator\\Downloads\\BeefTV", { exact: true }).waitFor();
                await page.getByText("默认下载目录 · 按项目名自动建文件夹", { exact: true }).waitFor();
                const storage = page.getByRole("region", { name: "本地存储", exact: true });
                expect(await storage.getByRole("heading", { name: "本地存储", exact: true }).count()).toBe(0);
                const list = storage.locator(".storage-list");
                expect(await page.locator(".storage-settings-sections .storage-list").count()).toBe(1);
                const settings = ["存储清理", "自动下载生成结果", "自动下载目录", "单画布容量上限"];
                const names = await list.locator(":scope > .storage-row > .storage-name").allTextContents();
                expect(names.filter(name => settings.includes(name))).toEqual(settings);
                expect(await page.getByRole("button", { name: "恢复默认自动下载目录", exact: true }).count()).toBe(0);
                await page.getByRole("button", { name: "更改自动下载目录", exact: true }).click();
                await page.getByText("E:\\BeefTVExports", { exact: true }).waitFor();
                await page.getByText("自定义目录 · 按项目名自动建文件夹", { exact: true }).waitFor();
                await page.getByRole("button", { name: "恢复默认自动下载目录", exact: true }).waitFor();
                expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
                await page.screenshot({ path: import.meta.dir + `/../../output/storage-autodownload-${width}-${dark}.png`, fullPage: true });
                await page.getByRole("button", { name: "恢复默认自动下载目录", exact: true }).click();
                await page.getByText("C:\\Users\\Creator\\Downloads\\BeefTV", { exact: true }).waitFor();
                expect(await page.getByRole("button", { name: "恢复默认自动下载目录", exact: true }).count()).toBe(0);
                await page.goto(String(server.url) + "?autodownload-missing" + (dark ? "&dark" : ""));
                const unavailable = page.getByRole("alert").filter({ hasText: "目录不可用" });
                await unavailable.waitFor();
                expect(await page.getByRole("button", { name: "打开自动下载目录", exact: true }).isDisabled()).toBe(true);
                await page.getByRole("button", { name: "重新选择自动下载目录", exact: true }).press("Enter");
                await page.getByText("E:\\BeefTVExports", { exact: true }).waitFor();
                await unavailable.waitFor({ state: "detached" });
                expect(await page.getByRole("button", { name: "打开自动下载目录", exact: true }).isEnabled()).toBe(true);
                expect(errors).toEqual([]);
            } finally {
                await page.close();
            }
        }, 30000);

for (const width of [1280, 390])
    for (const dark of [false, true])
        test(`reference object storage clear entries work from drawer and row ${width}px dark=${dark}`, async () => {
            const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            const shotDir = process.env.BEEFTV_TEST_SHOT_DIR;
            try {
                await page.goto(String(server.url) + (dark ? "?dark" : ""));
                await page.getByText("未启用", { exact: true }).waitFor();
                expect(await page.getByRole("button", { name: "删除云端素材库配置", exact: true }).count()).toBe(0);

                const drawer = page.locator(".storage-drawer");
                // Open empty drawer: no delete button yet.
                await page.getByRole("button", { name: "配置云端素材库", exact: true }).click();
                expect(await drawer.getByRole("button", { name: "删除云端素材库配置", exact: true }).count()).toBe(0);

                // Save config while switch is OFF.
                await page.getByRole("textbox", { name: "S3 端点", exact: true }).fill("https://s3.example.com");
                await page.getByRole("textbox", { name: "存储桶名称", exact: true }).fill("my-bucket");
                await page.getByRole("textbox", { name: "Access Key ID", exact: true }).fill("ak-fixture");
                await page.getByRole("textbox", { name: "Secret Access Key", exact: true }).fill("sk-fixture");
                await page.getByRole("button", { name: "保存云端素材库配置", exact: true }).click();
                await page.getByPlaceholder("已保存，留空保持").waitFor();
                await drawer.getByRole("button", { name: "删除云端素材库配置", exact: true }).waitFor();
                if (shotDir && width === 1280) {
                    await page.screenshot({ path: `${shotDir}/ref-storage-drawer-${dark ? "dark" : "light"}.png` });
                }

                // Close drawer: row shows 已保存 · 未启用 and row delete button.
                await page.locator(".storage-drawer [data-slot='drawer-close']").click();
                await drawer.waitFor({ state: "hidden" });
                await page.getByText("已保存 · 未启用", { exact: true }).waitFor();
                await page.getByRole("button", { name: "删除云端素材库配置", exact: true }).waitFor();
                if (shotDir && width === 1280) {
                    await page.screenshot({ path: `${shotDir}/ref-storage-row-${dark ? "dark" : "light"}.png`, fullPage: true });
                }

                // Reopen drawer -> cancel confirm keeps config -> confirm deletes config.
                await page.getByRole("button", { name: "配置云端素材库", exact: true }).click();
                await drawer.getByRole("button", { name: "删除云端素材库配置", exact: true }).click();
                const confirmDialog = page.locator('[data-slot="confirm-dialog"]');
                await confirmDialog.waitFor();
                await page.getByText("不会删除云端存储桶中已上传的文件", { exact: false }).waitFor();
                const okHitInsideConfirm = await page.evaluate(() => {
                    const modalBox = document.querySelector('[data-slot="confirm-dialog"]');
                    const okBtn = Array.from(document.querySelectorAll('[data-slot="confirm-dialog"] button')).find((b) => b.textContent?.includes("确认删除"));
                    if (!modalBox || !okBtn) return false;
                    const rect = okBtn.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) return false;
                    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                    return Boolean(hit && modalBox.contains(hit));
                });
                expect(okHitInsideConfirm).toBe(true);
                if (shotDir && width === 1280 && !dark) {
                    await page.screenshot({ path: `${shotDir}/ref-storage-confirm-light.png` });
                }
                await confirmDialog.getByRole("button", { name: "取消", exact: true }).click();
                await page.getByPlaceholder("已保存，留空保持").waitFor();
                await drawer.getByRole("button", { name: "删除云端素材库配置", exact: true }).click();
                await page.getByRole("button", { name: "确认删除", exact: true }).click();
                await drawer.waitFor({ state: "hidden" });
                await page.getByText("未启用", { exact: true }).waitFor();
                expect(await page.getByRole("button", { name: "删除云端素材库配置", exact: true }).count()).toBe(0);

                // Reopen drawer verifies fields and secret are completely cleared.
                await page.getByRole("button", { name: "配置云端素材库", exact: true }).click();
                expect(await page.getByRole("textbox", { name: "S3 端点", exact: true }).inputValue()).toBe("");
                expect(await page.getByRole("textbox", { name: "存储桶名称", exact: true }).inputValue()).toBe("");
                await page.getByPlaceholder("请输入访问密钥").waitFor();

                // Enable + save, close, then delete directly from the settings row.
                await page.getByRole("switch", { name: "生成时上传参考素材", exact: true }).click();
                await page.getByRole("textbox", { name: "S3 端点", exact: true }).fill("https://s3.example.com");
                await page.getByRole("textbox", { name: "存储桶名称", exact: true }).fill("my-bucket");
                await page.getByRole("textbox", { name: "Access Key ID", exact: true }).fill("ak-fixture-2");
                await page.getByRole("textbox", { name: "Secret Access Key", exact: true }).fill("sk-fixture-2");
                await page.getByRole("button", { name: "保存云端素材库配置", exact: true }).click();
                await page.getByPlaceholder("已保存，留空保持").waitFor();
                await page.locator(".storage-drawer [data-slot='drawer-close']").click();
                await page.getByText("my-bucket", { exact: true }).waitFor();
                await page.getByRole("button", { name: "删除云端素材库配置", exact: true }).click();
                await page.getByRole("button", { name: "确认删除", exact: true }).click();
                await page.getByText("未启用", { exact: true }).waitFor();
                expect(await page.getByRole("button", { name: "删除云端素材库配置", exact: true }).count()).toBe(0);

                expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
                expect(errors).toEqual([]);
            } finally {
                await page.close();
            }
        }, 30000);
