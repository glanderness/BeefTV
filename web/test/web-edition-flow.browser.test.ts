import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();

type ScenarioMode = "unauthenticated" | "free" | "pro";
let scenario: ScenarioMode = "pro";
let disabledRouteHits: string[] = [];
let legacyModelConfigHits = 0;

function isWebDisabledRoute(path: string): boolean {
    return (
        path.startsWith("/api/local-mounts") ||
        path.startsWith("/api/plugins/eagle") ||
        path === "/api/workspace/network-proxy" ||
        path.startsWith("/api/workspace/settings") ||
        path.startsWith("/api/workspace/web-search-config") ||
        path.startsWith("/api/cloud-sync") ||
        path.startsWith("/api/assistant/personalization") ||
        path.startsWith("/api/assistant/settings") ||
        path === "/api/workspace/model-config" ||
        path === "/api/ai/custom" ||
        path === "/api/ai/models" ||
        path === "/api/beeftv/connection/start" ||
        path === "/api/beeftv/connection/cancel" ||
        path === "/api/beeftv/connection/disconnect" ||
        path.startsWith("/api/diagnostics/") ||
        path === "/api/depth-captures" ||
        path.startsWith("/api/storage/cleanup") ||
        path === "/api/resources/storage-usage" ||
        path === "/api/agent-clients" ||
        path.startsWith("/api/agent-clients/")
    );
}

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/web-edition-harness.tsx"],
        target: "browser",
        define: {
            __APP_VERSION__: JSON.stringify(version),
            "import.meta.env.VITE_APP_VERSION": JSON.stringify(version),
            "import.meta.env.VITE_BUILD_COMMIT": '"test"',
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "web-edition-stubs",
            setup(builder) {
                builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-stub" }));
                builder.onLoad({ filter: /.*/, namespace: "test-stub" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
                builder.onResolve({ filter: /^@\/components\/brand\/brand-logo$/ }, () => ({ path: "brand-logo", namespace: "brand-stub" }));
                builder.onLoad({ filter: /.*/, namespace: "brand-stub" }, () => ({
                    contents: "export function BrandLogo({ fallback }) { return fallback || null; } export function BrandLogoFrame({ fallback }) { return fallback || null; }",
                    loader: "tsx",
                }));
                builder.onResolve({ filter: /^@\/lib\/workspace-route-modules$/ }, () => ({ path: "route-preload", namespace: "preload-stub" }));
                builder.onLoad({ filter: /.*/, namespace: "preload-stub" }, () => ({ contents: "export function preloadWorkspaceRoute() {}", loader: "js" }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = (await build.outputs.find((output) => output.path.endsWith(".css"))?.text()) || "";

    const ok = (data: unknown) => Response.json({ code: 0, data });

    server = Bun.serve({
        port: 0,
        fetch(req) {
            const url = new URL(req.url);
            const path = url.pathname;
            if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            if (path === "/" || path === "/index.html") {
                return new Response(
                    '<!doctype html><html><head><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>',
                    { headers: { "Content-Type": "text/html; charset=utf-8" } },
                );
            }

            if (path === "/api/workspace/model-config") {
                legacyModelConfigHits += 1;
            }
            if (isWebDisabledRoute(path)) {
                disabledRouteHits.push(`${req.method} ${path}`);
                return Response.json(
                    { code: 403, reason: "web_mode_disabled", msg: "该本地主机能力在网页版中不可用" },
                    { status: 403 },
                );
            }

            if (path === "/api/workspace/bootstrap") {
                if (scenario === "unauthenticated") {
                    return ok({
                        contractVersion: 1,
                        profile: "web",
                        authenticated: false,
                        storageMode: "cloud",
                        capabilities: { localAssets: false, providerCalls: true },
                    });
                }
                const isPro = scenario === "pro";
                return ok({
                    contractVersion: 1,
                    profile: "web",
                    authenticated: true,
                    storageMode: "cloud",
                    capabilities: { localAssets: false, providerCalls: true },
                    user: {
                        id: "user-web-1",
                        username: "creator",
                        displayName: isPro ? "Pro 创作者" : "Free 体验用户",
                        email: "creator@beeftv.cn",
                        role: "user",
                        status: "active",
                    },
                    workspace: { id: "ws-cloud-1", name: "个人云空间" },
                    membership: {
                        planCode: isPro ? "pro" : "free",
                        planName: isPro ? "Pro 个人版" : "Free 免费版",
                        planStatus: isPro ? "active" : "free",
                        webAccessEnabled: isPro,
                        monthlyExportMinutes: isPro ? 30 : 0,
                    },
                    spaces: [
                        {
                            space_type: "personal",
                            team_id: "",
                            name: "个人空间",
                            role: "owner",
                            plan_code: isPro ? "pro" : "free",
                            plan_name: isPro ? "Pro 个人版" : "Free 免费版",
                            plan_status: isPro ? "active" : "free",
                            web_access_enabled: isPro,
                            monthly_cloud_export_minutes: isPro ? 30 : 0,
                            quota_bytes: 50 * 1024 * 1024 * 1024,
                            used_bytes: 1024 * 1024,
                            monthly_download_limit_bytes: 100 * 1024 * 1024 * 1024,
                            monthly_download_used_bytes: 0,
                            canvas_count: 1,
                            can_write: true,
                            can_purge_trash: true,
                        },
                    ],
                    activeTeamId: "",
                });
            }

            if (path === "/api/web/model-config") {
                return ok({
                    config: {
                        version: 1,
                        channels: [],
                        selectedModel: "",
                        imageModel: "",
                        videoModel: "",
                        audioModel: "",
                        assistantModel: "",
                        mediaReviewModel: "",
                    },
                    revision: 1,
                    health: "ready",
                    source: "beeftv-web",
                });
            }

            if (path === "/api/web/preferences") {
                return ok({
                    exists: true,
                    revision: 1,
                    contentHash: "h1",
                    preferences: { schemaVersion: 1, workspace: { theme: "dark" } },
                });
            }

            if (path === "/api/web/media/quota") {
                return ok({
                    quota: {
                        eligible: true,
                        plan_code: "pro",
                        plan_name: "Pro 个人版",
                        plan_status: "active",
                        space_type: "personal",
                        usage_month: "2026-12",
                        included_minutes_limit: 30,
                        included_minutes_used: 4.5,
                        included_minutes_remaining: 25.5,
                        overage_minutes_used: 0,
                        pricing: {
                            compose_standard_cny_per_min: 0.6,
                            compose_top_speed_cny_per_min: 1.5,
                            edit_cny_per_min: 0.15,
                            transcribe_cny_per_min: 0.08,
                        },
                    },
                });
            }

            if (path === "/api/beeftv/connection") {
                return ok({
                    state: "connected",
                    hasCredential: true,
                    balance: "available",
                    balanceCny: "88.00",
                    account: { id: "btv-1", display_name: "Pro 创作者", email: "creator@beeftv.cn" },
                });
            }

            if (path === "/api/beeftv/connection/topup/info") {
                return ok({
                    currency: "CNY",
                    enableOnlineTopup: true,
                    payMethods: [{ type: "wxpay", name: "微信支付" }],
                    minTopup: 20,
                    maxTopup: 100000,
                    amountOptions: [50, 100],
                    bonusEnabled: false,
                    enableCardTopup: false,
                    balanceCny: "88.00",
                });
            }

            if (path === "/api/canvas-projects") return ok({ projects: [] });
            if (path === "/api/canvas-folders") return ok({ folders: [] });
            if (path === "/api/feature-availability") {
                return ok({
                    shortDramaEnabled: true,
                    taskCenterEnabled: true,
                    customChannelsEnabled: false,
                    frontendModelsEnabled: false,
                    pluginCenterEnabled: false,
                    systemPluginsVisibleToUsers: false,
                    timelineTranscriptionEnabled: true,
                    cloudMediaEnabled: true,
                });
            }
            if (path === "/api/skills") return ok({ skills: [] });
            if (path === "/api/plugins") return ok({ plugins: [] });

            return ok({});
        },
    });

    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(
        (p): p is string => Boolean(p && existsSync(p)),
    );
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

beforeEach(() => {
    scenario = "pro";
    disabledRouteHits = [];
    legacyModelConfigHits = 0;
});

test("unauthenticated Web bootstrap renders WebAuthGate login CTA with zero 403 requests", async () => {
    scenario = "unauthenticated";
    const page = await browser.newPage();
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-auth-gate-login"]').waitFor();
    await page.getByText("使用 BeefTV 账号登录网页版").waitFor();
    await page.getByRole("button", { name: "使用 BeefTV 账号登录" }).waitFor();
    expect(await page.locator('[data-testid="web-workspace-ready"]').count()).toBe(0);
    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
});

test("Free Web user renders upgrade gate pointing to console/membership with zero 403 requests", async () => {
    scenario = "free";
    const page = await browser.newPage();
    await page.addInitScript(() => {
        (window as unknown as { __openedUrls: string[] }).__openedUrls = [];
        window.open = ((url?: string | URL) => {
            (window as unknown as { __openedUrls: string[] }).__openedUrls.push(String(url || ""));
            return null;
        }) as typeof window.open;
    });
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-auth-gate-upgrade"]').waitFor();
    await page.getByText("升级 Pro 或 Studio 后即可使用网页版").waitFor();
    await page.getByRole("button", { name: "前往 BeefTV 升级会员" }).click();
    const openedUrls = await page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls);
    expect(openedUrls).toContain("https://beeftv.cn/console/membership");
    expect(await page.locator('[data-testid="web-workspace-ready"]').count()).toBe(0);
    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
});

test("Pro Web user hydrates cleanly, hides desktop-only settings/rows, shows quota card, and triggers zero 403 requests", async () => {
    scenario = "pro";
    const page = await browser.newPage();
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-workspace-ready"]').waitFor();

    // Open Account Settings Modal via button -> Account pane shows WebMediaQuotaCard & hides desktop tabs
    await page.getByRole("button", { name: "打开设置中心" }).click();
    await page.locator('[data-testid="web-media-quota-card"]').waitFor();
    const quotaText = await page.locator('[data-testid="web-media-quota-card"]').textContent();
    expect(quotaText).toContain("剩余 25.5 / 30 分钟");
    const nav = page.locator('nav[aria-label="设置分类"]');
    expect(await nav.getByRole("button", { name: "模型与渠道" }).count()).toBe(0);
    expect(await nav.getByRole("button", { name: "提示词偏好" }).count()).toBe(0);
    expect(await nav.getByRole("button", { name: "存储与缓存" }).count()).toBe(0);
    expect(await nav.getByRole("button", { name: "外部工具 (MCP)" }).count()).toBe(0);
    expect(await nav.getByRole("button", { name: "问题诊断" }).count()).toBe(0);

    // Switch to General tab -> desktop-only proxy, updater & local Whisper rows must be absent
    await nav.getByRole("button", { name: "通用设置" }).click();
    await page.getByText("任务完成提示音").waitFor();
    expect(await page.getByText("网络代理").count()).toBe(0);
    expect(await page.getByText("自动下载更新").count()).toBe(0);
    expect(await page.getByText("本地 Whisper 字幕服务").count()).toBe(0);

    // Close modal and open sidebar account popover -> shows remaining monthly minutes & logout
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /BeefTV 账户：Pro 创作者/ }).click();
    await page.getByText("本月云端处理额度剩余 25.5 / 30 分钟").waitFor();
    await page.getByRole("menuitem", { name: "退出登录" }).waitFor();

    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
});
