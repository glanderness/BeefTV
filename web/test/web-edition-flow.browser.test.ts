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
        path.startsWith("/api/workspace/model-config/") ||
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
        external: ["/fonts/*"],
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
        async fetch(req) {
            const url = new URL(req.url);
            const path = url.pathname;
            if (path === "/logo.svg" || path === "/beef-logo.png" || path === "/favicon.svg" || path.startsWith("/showcase/") || path.startsWith("/fonts/")) {
                return new Response(Bun.file(import.meta.dir + "/../public" + path));
            }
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
                        channels: [
                            {
                                id: "beeftv",
                                name: "BeefTV 官方算力",
                                baseUrl: "https://beeftv.cn",
                                apiKey: "",
                                credentialRef: "beeftv",
                                hasApiKey: true,
                                enabled: true,
                                pinned: true,
                                models: ["seedream-5", "seedance-2", "deepseek-chat"],
                                modelProfiles: [
                                    { model: "seedream-5", capability: "image", displayName: "Seedream 5.0" },
                                    { model: "seedance-2", capability: "video", displayName: "Seedance 2.0" },
                                    { model: "deepseek-chat", capability: "text", displayName: "DeepSeek Chat" },
                                ],
                            },
                        ],
                        selectedModel: "",
                        imageModel: "beeftv::seedream-5",
                        videoModel: "beeftv::seedance-2",
                        audioModel: "",
                        textModel: "beeftv::deepseek-chat",
                        assistantModel: "",
                        mediaReviewModel: "",
                    },
                    revision: 1,
                    health: "ready",
                    source: "beeftv-web",
                });
            }

            if (path === "/api/web-auth/methods") {
                return ok({
                    passwordEnabled: true,
                    wechatEnabled: true,
                    wechatQrcode: "/showcase/director3d-titan-45s.webp",
                    phoneSmsEnabled: false,
                });
            }

            if (path === "/api/beeftv/showcase") {
                return ok({ source: "offline", cases: [] });
            }

            if (path === "/api/web-auth/direct-login" && req.method === "POST") {
                const payload = await req.json() as { method?: string; username?: string; password?: string };
                if (payload.method === "password" && payload.username === "sunny" && payload.password === "pass123") {
                    scenario = "pro";
                    return ok({
                        authenticated: true,
                        session: { planCode: "pro", planName: "Pro 个人版", planStatus: "active", webAccessEnabled: true },
                    });
                }
                return json({ code: 401, reason: "invalid_credentials", msg: "账号或密码错误" }, 401);
            }

            if (path === "/api/web/preferences") {
                return ok({
                    exists: true,
                    revision: 1,
                    contentHash: "h1",
                    preferences: {
                        schemaVersion: 1,
                        workspace: { theme: "dark" },
                        assistant: { instructions: "16:9 电影感", prompts: [{ name: "shot", description: "分镜模板", content: "生成 $1 分镜" }] },
                    },
                });
            }

            if (path === "/api/cloud-space/status") {
                return ok({
                    status: {
                        connected: true,
                        space_type: "personal",
                        quota_bytes: 50 * 1024 ** 3,
                        used_bytes: 4 * 1024 ** 3,
                        monthly_download_limit_bytes: 100 * 1024 ** 3,
                        monthly_download_used_bytes: 2 * 1024 ** 3,
                    },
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

test("unauthenticated Web bootstrap renders unified Create Home showcase wall without topbar overlap, supports theater preview & direct-login tabs, and re-hydrates cleanly with zero 403s", async () => {
    scenario = "unauthenticated";
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-auth-guest-preview"]').waitFor();
    const brand = page.getByTestId("web-auth-guest-preview").getByAltText("BeefTV", { exact: true });
    await brand.evaluate((image: HTMLImageElement) => image.decode());
    expect(await brand.getAttribute("src")).toBe("/logo.svg");
    expect(await page.locator('[data-testid="web-workspace-ready"]').count()).toBe(0);

    // Language toggle and Sign in button must sit side-by-side without overlapping
    const langBtn = page.getByRole("button", { name: "Switch to English" });
    const loginBtn = page.getByRole("button", { name: "登录", exact: true });
    await langBtn.waitFor();
    await loginBtn.waitFor();
    const [langRect, loginRect] = await Promise.all([langBtn.boundingBox(), loginBtn.boundingBox()]);
    expect(langRect).not.toBeNull();
    expect(loginRect).not.toBeNull();
    expect(langRect!.x + langRect!.width).toBeLessThanOrEqual(loginRect!.x + 1);

    // Real unified showcase wall renders current showcase templates and opens Theater Modal
    const showcaseWall = page.locator(".launchpad-showcase-wall");
    await showcaseWall.waitFor();

    // Switch to English and verify localized showcase wall + Edit in Composer without forced login
    await langBtn.click();
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    await showcaseWall.locator(".launchpad-showcase-card").first().click();
    await page.locator('[data-testid="showcase-theater-modal"]').waitFor();
    await page.getByRole("button", { name: "Rainy neon alley cafe-racer standoff" }).click();
    await page.getByRole("button", { name: "Edit in Composer" }).click();
    // Edit in Composer fills the localized prompt and closes modal without immediately popping login
    expect(await page.locator('[data-testid="web-auth-gate-login"]').count()).toBe(0);
    const guestDraftValue = await page.getByLabel("Describe what you want to create").inputValue();
    expect(guestDraftValue).toContain("Rainy neon alley cafe-racer standoff");

    // Switch back to Chinese and open Sign in modal (persists guest draft in sessionStorage)
    await page.getByRole("button", { name: "Switch to Chinese" }).click();
    await loginBtn.click();
    await page.locator('[data-testid="web-auth-gate-login"]').waitFor();
    const savedDraft = await page.evaluate(() => window.sessionStorage.getItem("beeftv.web.pendingGuestDraft"));
    expect(savedDraft).toContain("Rainy neon alley cafe-racer standoff");
    await page.getByRole("tab", { name: "手机验证码" }).click();
    await page.getByText("手机号验证码通道即将开放").waitFor();
    await page.getByRole("tab", { name: "微信扫码" }).click();
    await page.getByAltText("BeefTV 微信登录二维码").waitFor();

    // Switch back to 账号密码 and sign in directly into Pro workspace
    await page.getByRole("tab", { name: "账号密码" }).click();
    await page.locator('input[name="username"]').fill("sunny");
    await page.locator('input[name="password"]').fill("pass123");
    await page.getByRole("button", { name: "登录", exact: true }).last().click();
    await page.locator('[data-testid="web-workspace-ready"]').waitFor();

    // Option A fallback preview keeps high-contrast language toggle in light mode
    scenario = "unauthenticated";
    await page.evaluate(() => {
        document.documentElement.classList.remove("dark");
        window.localStorage.setItem("beeftv-theme", "light");
    });
    await page.goto(`${server.url.toString()}?auth_preview=a`);
    await page.locator('[data-testid="web-auth-gate-login"]').waitFor();
    const optionALangColor = await page.locator(".web-auth-panel .web-guest-topbar-link").first().evaluate(
        (el) => getComputedStyle(el).color,
    );
    expect(optionALangColor).toContain("255, 255, 255");

    // Mobile 390px viewport keeps topbar single-row and exposes theme & desktop download controls
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-auth-guest-preview"]').waitFor();
    const mobileTopbarHeight = await page.locator(".web-guest-topbar").evaluate((el) => el.getBoundingClientRect().height);
    expect(mobileTopbarHeight).toBeLessThan(64);
    await page.locator(".web-guest-mobile-theme-btn").waitFor();
    await page.locator(".web-guest-mobile-footer a.web-guest-desktop-pill").waitFor();

    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
}, 15000);

test("Free Web user renders Cursor-style locked workspace with floating upgrade banner and click-to-upgrade modal with zero 403 requests", async () => {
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
    await page.locator('[data-testid="web-locked-workspace"]').waitFor();
    await page.getByRole("region", { name: "网页版会员升级提示" }).waitFor();
    await page.getByRole("button", { name: "输入框已锁定，点击升级解锁网页版" }).click();
    await page.locator('[data-testid="web-upgrade-modal"]').waitFor();
    await page.getByText("Pro 个人版").waitFor();
    await page.getByText("Studio 团队版").waitFor();
    await page.getByRole("button", { name: "前往 BeefTV 升级会员" }).click();
    const openedUrls = await page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls);
    expect(openedUrls).toContain("https://beeftv.cn/console/membership");
    expect(await page.locator('[data-testid="web-workspace-ready"]').count()).toBe(0);
    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
}, 15000);

test("Pro Web user hydrates cleanly, shows 6-tab Web-parity settings modal, quota bar, and triggers zero 403 requests", async () => {
    scenario = "pro";
    const page = await browser.newPage();
    await page.goto(server.url.toString());
    await page.locator('[data-testid="web-workspace-ready"]').waitFor();

    // Open Account Settings Modal via button -> Account pane shows WebMediaQuotaCard & Web-parity 6-item nav
    await page.getByRole("button", { name: "打开设置中心" }).click();
    await page.locator('[data-testid="web-media-quota-card"]').waitFor();
    const quotaText = await page.locator('[data-testid="web-media-quota-card"]').textContent();
    expect(quotaText).toContain("已用 4.5 / 30 分钟");
    expect(quotaText).toContain("本月剩余 25.5 分钟");
    const nav = page.locator('nav[aria-label="设置分类"]');
    await nav.getByRole("button", { name: "通用设置" }).waitFor();
    await nav.getByRole("button", { name: "账号与额度" }).waitFor();
    await nav.getByRole("button", { name: "默认模型" }).waitFor();
    await nav.getByRole("button", { name: "提示词偏好" }).waitFor();
    await nav.getByRole("button", { name: "云空间" }).waitFor();
    await nav.getByRole("button", { name: "反馈与诊断" }).waitFor();
    expect(await nav.getByRole("button", { name: "模型与渠道" }).count()).toBe(0);
    expect(await nav.getByRole("button", { name: "MCP" }).count()).toBe(0);

    // Switch to Default Models -> option dropdown must NOT render redundant BeefTV channel badge
    await nav.getByRole("button", { name: "默认模型" }).click();
    await page.getByRole("combobox", { name: "默认生图模型" }).click();
    await page.locator(".model-default-select-popup-image").getByText("Seedream 5.0").waitFor();
    expect(await page.locator(".model-default-select-popup-image .model-default-select-channel").count()).toBe(0);
    await page.keyboard.press("Escape");

    // Switch to Prompt Preferences -> loads via /api/web/preferences (0 calls to local /api/assistant/personalization)
    await nav.getByRole("button", { name: "提示词偏好" }).click();
    await page.getByText("/shot").waitFor();

    await nav.getByRole("button", { name: "云空间" }).click();
    await page.getByRole("region", { name: "云空间存储与下载配额" }).waitFor();
    await page.getByRole("region", { name: "云端回收站" }).waitFor();
    expect(await page.getByRole("button", { name: "清理浏览器缓存" }).count()).toBe(0);
    await nav.getByRole("button", { name: "反馈与诊断" }).click();
    await page.getByRole("region", { name: "问题反馈" }).waitFor();
    await page.getByText("高级：浏览器自检与离线报告").click();
    await page.getByRole("button", { name: "重新检查" }).click();

    // Switch to General tab -> desktop-only proxy, updater & local Whisper rows must be absent
    await nav.getByRole("button", { name: "通用设置" }).click();
    await page.getByText("任务完成提示音").waitFor();
    expect(await page.getByText("网络代理").count()).toBe(0);
    expect(await page.getByText("自动下载更新").count()).toBe(0);
    expect(await page.getByText("本地 Whisper 字幕服务").count()).toBe(0);

    // Close modal -> test Web single-provider flat model pickers (creation + canvas)
    await page.keyboard.press("Escape");
    await page.locator('[data-testid="web-harness-canvas-picker"] button').click();
    await page.getByRole("dialog", { name: "选择图片模型" }).getByText("Seedream 5.0").waitFor();
    expect(await page.getByRole("dialog", { name: "选择图片模型" }).getByText("默认供应商").count()).toBe(0);
    await page.keyboard.press("Escape");

    await page.locator('[data-testid="web-harness-creation-picker"] button').click();
    await page.getByRole("listbox", { name: "创建生图模型" }).getByText("Seedream 5.0").waitFor();
    expect(await page.locator('[aria-label="选择模型品牌"]').count()).toBe(0);
    await page.keyboard.press("Escape");

    // Open sidebar account popover -> shows remaining monthly minutes, desktop download & logout
    await page.getByRole("button", { name: /BeefTV 账户：Pro 创作者/ }).click();
    await page.getByText("本月云端处理额度剩余 25.5 / 30 分钟").waitFor();
    await page.getByRole("link", { name: /下载桌面端/ }).waitFor();
    await page.getByRole("button", { name: "退出登录" }).waitFor();

    expect(legacyModelConfigHits).toBe(0);
    expect(disabledRouteHits).toEqual([]);
    await page.close();
}, 15000);
