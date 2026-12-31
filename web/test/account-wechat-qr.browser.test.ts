import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { createModelChannel, defaultConfig } from "@/stores/use-config-store";
import { readAppGlobalsSource } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();

let balanceCny = "28.50";
let bonusTiers: { threshold: number; bonus: number }[] = [];
let checkoutCalls: Array<Record<string, unknown>> = [];
let statusCalls: string[] = [];
let reconcileCalls = 0;
let closeWindowCalls: string[] = [];
let alipayPreviewSubmissions: Array<Record<string, string>> = [];
let orderStatus = "pending";
let orderSettled = false;
let statusWindowError = "";
let topUpInAppWindowSupported = true;
let statusResponseMode: "ok" | "fail-once-503" | "not-found-404" | "invalid-502" = "ok";
let checkoutQrExpiresAt = "";

function futureIso(minutes = 15) {
    return new Date(Date.now() + minutes * 60_000).toISOString();
}

beforeEach(() => {
    balanceCny = "28.50";
    bonusTiers = [];
    checkoutCalls = [];
    statusCalls = [];
    reconcileCalls = 0;
    closeWindowCalls = [];
    alipayPreviewSubmissions = [];
    orderStatus = "pending";
    orderSettled = false;
    statusWindowError = "";
    topUpInAppWindowSupported = true;
    statusResponseMode = "ok";
    checkoutQrExpiresAt = futureIso(15);
});

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/account-sidebar-harness.tsx"],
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
            name: "source",
            setup(builder) {
                const globalsCssPath = Bun.resolveSync("../src/styles/globals.css", import.meta.dir);
                builder.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "test-url" }));
                builder.onLoad({ filter: /.*/, namespace: "test-url" }, () => ({ contents: 'export default "";', loader: "js" }));
                builder.onResolve({ filter: /^@\/.*\?raw$/ }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2, -4), import.meta.dir), namespace: "test-raw" }));
                builder.onLoad({ filter: /.*/, namespace: "test-raw" }, async (args) => ({
                    contents: `export default ${JSON.stringify(args.path === globalsCssPath ? readAppGlobalsSource() : await Bun.file(args.path).text())};`,
                    loader: "js",
                }));
                builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
                builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
                builder.onResolve({ filter: /^@\/lib\/workspace-route-modules$/ }, () => ({ path: "workspace-route-modules", namespace: "test-preload" }));
                builder.onLoad({ filter: /.*/, namespace: "test-preload" }, () => ({ contents: "export function preloadWorkspaceRoute() {}", loader: "js" }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = (await build.outputs.find((output) => output.path.endsWith(".css"))?.text()) || "";
    const ok = (data: unknown) => Response.json({ code: 0, data });
    const savedConfig = {
        ...defaultConfig,
        channels: [createModelChannel({ id: "beeftv", pinned: true, enabled: true, models: ["gpt-6-astra"], modelProfiles: [{ model: "gpt-6-astra", capability: "text", protocol: "chat-completion" }] })],
    };

    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const url = new URL(req.url);
            const path = url.pathname;
            if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            if (path.endsWith("/beeftv/connection/topup/info")) {
                return ok({
                    currency: "CNY",
                    enableOnlineTopup: true,
                    payMethods: [
                        { type: "wxpay", name: "微信支付", minTopup: 20, inlineQr: true },
                        { type: "alipay", name: "支付宝", minTopup: 20, inlineQr: true },
                    ],
                    minTopup: 20,
                    maxTopup: 100000,
                    amountOptions: [50, 100, 200, 500],
                    bonusEnabled: bonusTiers.length > 0,
                    bonusTiers,
                    enableCardTopup: true,
                    card: {
                        paymentCurrency: "USD",
                        creditCurrency: "CNY",
                        minAmount: 5,
                        maxAmount: 10000,
                        usdCnyRate: "7.20",
                    },
                    balanceCny,
                    inAppWindowSupported: topUpInAppWindowSupported,
                });
            }
            if (path === "/api/preview/checkout" && req.method === "POST") {
                const raw = await req.text();
                const params = Object.fromEntries(new URLSearchParams(raw).entries());
                alipayPreviewSubmissions.push(params);
                return new Response(
                    `<!doctype html><html><body style="margin:0;width:184px;height:184px;display:flex;align-items:center;justify-content:center;background:#fff;font-family:sans-serif"><svg width="184" height="184" viewBox="0 0 184 184" xmlns="http://www.w3.org/2000/svg"><rect width="184" height="184" fill="#fff"/><rect x="10" y="10" width="44" height="44" fill="#111"/><rect x="18" y="18" width="28" height="28" fill="#fff"/><rect x="24" y="24" width="16" height="16" fill="#111"/><rect x="130" y="10" width="44" height="44" fill="#111"/><rect x="138" y="18" width="28" height="28" fill="#fff"/><rect x="144" y="24" width="16" height="16" fill="#111"/><rect x="10" y="130" width="44" height="44" fill="#111"/><rect x="18" y="138" width="28" height="28" fill="#fff"/><rect x="24" y="144" width="16" height="16" fill="#111"/><rect x="70" y="70" width="44" height="44" rx="8" fill="#1677ff"/><text x="92" y="100" text-anchor="middle" fill="#fff" font-size="24" font-weight="700">支</text></svg></body></html>`,
                    { headers: { "Content-Type": "text/html; charset=utf-8" } },
                );
            }
            if (path.endsWith("/beeftv/connection/topup/close-window")) {
                const body = (await req.json().catch(() => ({}))) as { tradeNo?: string };
                closeWindowCalls.push(body.tradeNo || "");
                return ok({ closed: Boolean(body.tradeNo) });
            }
            if (path.endsWith("/beeftv/connection/topup/checkout")) {
                const body = (await req.json()) as Record<string, unknown>;
                checkoutCalls.push(body);
                if (body.paymentMethod === "alipay") {
                    return ok({
                        tradeNo: "ALTINLINEQRTEST001",
                        paymentMethod: "alipay",
                        amount: { currency: "CNY", value: `${Number(body.amount || 100).toFixed(2)}` },
                        credit: { currency: "CNY", value: `${Number(body.amount || 100).toFixed(2)}` },
                        qrEmbed: {
                            actionUrl: `${url.origin}/api/preview/checkout`,
                            fields: {
                                app_id: "2021007129684094",
                                method: "alipay.trade.page.pay",
                                sign_type: "RSA2",
                                biz_content: JSON.stringify({ out_trade_no: "ALTINLINEQRTEST001", qr_pay_mode: "4", qrcode_width: "184" }),
                                sign: "mock-alipay-rsa2-sig",
                            },
                        },
                        qrExpiresAt: checkoutQrExpiresAt,
                        checkoutMode: "inline_qr",
                        opened: true,
                    });
                }
                if (body.paymentMethod === "card") {
                    return ok({
                        tradeNo: "CARDINAPPTEST001",
                        paymentMethod: "card",
                        amount: { currency: "USD", value: `${Number(body.amountUsd || 10).toFixed(2)}` },
                        credit: { currency: "CNY", value: `${(Number(body.amountUsd || 10) * 7.2).toFixed(2)}` },
                        checkoutMode: body.forceBrowser ? "browser" : "in_app_window",
                        opened: true,
                    });
                }
                return ok({
                    tradeNo: "WXTINLINEQRTEST001",
                    paymentMethod: "wxpay",
                    amount: { currency: "CNY", value: `${Number(body.amount || 100).toFixed(2)}` },
                    credit: { currency: "CNY", value: `${Number(body.amount || 100).toFixed(2)}` },
                    qrCodeUrl: "weixin://wxpay/bizpayurl?pr=desktopmodalqr01",
                    qrExpiresAt: checkoutQrExpiresAt,
                    checkoutMode: "inline_qr",
                    opened: true,
                });
            }
            if (path.endsWith("/beeftv/connection/topup/status")) {
                const tradeNo = url.searchParams.get("tradeNo") || "";
                statusCalls.push(tradeNo);
                if (statusResponseMode === "not-found-404") {
                    return Response.json({ code: 404, reason: "not_found", msg: "route not found" }, { status: 404 });
                }
                if (statusResponseMode === "invalid-502") {
                    return Response.json({ code: 502, reason: "topup_status_invalid", msg: "missing status" }, { status: 502 });
                }
                if (statusResponseMode === "fail-once-503" && statusCalls.length === 1) {
                    return Response.json({ code: 503, reason: "unavailable", msg: "temporary db error" }, { status: 503 });
                }
                if (orderSettled) balanceCny = "128.50";
                return ok({
                    tradeNo,
                    status: orderStatus,
                    settled: orderSettled,
                    balanceCny,
                    windowError: statusWindowError || undefined,
                    connection: {
                        state: "connected",
                        hasCredential: true,
                        balance: "available",
                        balanceCny,
                        account: { id: "u-1", display_name: "测试账号", email: "tester@example.com" },
                    },
                });
            }
            if (path.endsWith("/beeftv/connection/topup/reconcile")) {
                reconcileCalls += 1;
                if (orderSettled) balanceCny = "128.50";
                return ok({
                    status: orderStatus,
                    credited: false,
                    settled: orderSettled,
                    balanceCny,
                    connection: {
                        state: "connected",
                        hasCredential: true,
                        balance: "available",
                        balanceCny,
                        account: { id: "u-1", display_name: "测试账号", email: "tester@example.com" },
                    },
                });
            }
            if (path.endsWith("/beeftv/connection") || path.endsWith("/beeftv/connection/sync") || path.endsWith("/beeftv/connection/balance")) {
                return ok({
                    state: "connected",
                    hasCredential: true,
                    balance: "available",
                    balanceCny,
                    account: { id: "u-1", display_name: "测试账号", email: "tester@example.com" },
                });
            }
            if (path.endsWith("/workspace/model-config")) return ok({ config: savedConfig, revision: 1 });
            if (path.endsWith("/workspace/network-proxy")) return ok({ mode: "direct", effectiveMode: "direct", restartPending: false });
            if (path.endsWith("/workspace/plugins/builtin")) return ok({ plugins: [] });
            if (path.endsWith("/workspace/plugins")) return ok({ plugins: [] });
            if (path.endsWith("/workspace/models")) return ok({ models: [] });
            if (path.startsWith("/api/")) return ok({});
            return new Response(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`, {
                headers: { "Content-Type": "text/html; charset=utf-8" },
            });
        },
    });
    const chromePaths = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/chromium",
        "/usr/bin/google-chrome",
    ];
    const executablePath = chromePaths.find((candidate) => existsSync(candidate));
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
}, 60000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function openWeChatRecharge() {
    const context = await browser.newContext({
        viewport: { width: 960, height: 760 },
        timezoneId: "Asia/Shanghai",
    });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(server.url.toString());
    await page.getByRole("button", { name: "BeefTV 账户：测试账号", exact: true }).click();
    await page.getByRole("dialog", { name: "切换工作空间与扣费池" }).getByRole("button", { name: "充值与余额设置" }).click();
    const modal = page.locator(".account-settings-modal");
    await modal.waitFor();
    await page.waitForFunction(() => {
        const dialog = document.querySelector(".account-settings-modal");
        if (!dialog) return false;
        for (let node: Element | null = dialog; node; node = node.parentElement) {
            if (node.classList.contains("ant-zoom-appear") || node.classList.contains("ant-zoom-enter")
                || node.classList.contains("ant-fade-appear") || node.classList.contains("ant-fade-enter")) {
                return false;
            }
            if (node.getAnimations().some((animation) => animation.playState === "running")) return false;
            const transform = getComputedStyle(node).transform;
            if (transform !== "none" && !new DOMMatrix(transform).isIdentity) return false;
        }
        return true;
    });
    await modal.getByRole("button", { name: "微信支付" }).click();
    const checkoutDialog = modal.locator(".account-recharge .account-inline-payment");
    return { context, page, modal, checkoutDialog };
}

async function openWeChatQRModal() {
    const view = await openWeChatRecharge();
    await view.modal.getByRole("button", { name: /^充\s*值$/ }).click();
    await view.checkoutDialog.waitFor();
    return view;
}

test("custom recharge edits the amount in place and submits the entered amount only on recharge", async () => {
    const { context, modal, checkoutDialog } = await openWeChatRecharge();
    try {
        const amounts = modal.getByRole("group", { name: "充值金额" });
        const custom = amounts.getByRole("button", { name: "自定义", exact: true });
        const input = amounts.getByRole("textbox", { name: "自定义充值金额" });
        const recharge = modal.getByRole("button", { name: /^充\s*值$/ });

        await custom.click();
        expect(await input.evaluate((element) => document.activeElement === element)).toBe(true);
        expect(await recharge.isDisabled()).toBe(true);
        await input.fill("158");
        expect(await recharge.isEnabled()).toBe(true);
        for (const invalid of ["19", "100001", "158.5", "1e3"]) {
            await input.fill(invalid);
            expect(await recharge.isDisabled()).toBe(true);
        }
        await input.fill("158");

        await modal.getByRole("button", { name: "国际银行卡" }).click();
        await custom.press("Enter");
        await input.fill("12.34");
        expect(await recharge.isEnabled()).toBe(true);
        await input.fill("12.345");
        expect(await recharge.isDisabled()).toBe(true);

        await modal.getByRole("button", { name: "微信支付" }).click();
        expect(await input.inputValue()).toBe("158");
        expect(checkoutCalls).toHaveLength(0);
        await recharge.click();
        await checkoutDialog.getByRole("img", { name: "微信支付二维码" }).waitFor();
        expect(checkoutCalls).toEqual([{ paymentMethod: "wxpay", amount: 158 }]);
    } finally {
        await context.close();
    }
}, 15000);

test("QR creation waits for a click, recovers from failure and never creates a second order on resume", async () => {
    const { context, page, modal, checkoutDialog } = await openWeChatRecharge();
    try {
        const recharge = modal.getByRole("button", { name: /^充\s*值$/ });
        await page.route("**/beeftv/connection/topup/checkout", async (route) => {
            await route.fulfill({ status: 503, json: { code: 503, msg: "暂时无法创建充值订单" } });
        }, { times: 1 });
        expect(checkoutCalls).toHaveLength(0);
        await recharge.click();
        await page.getByText("暂时无法创建充值订单").waitFor({ timeout: 5000 });
        await checkoutDialog.waitFor({ state: "hidden" });
        await recharge.click();
        const code = checkoutDialog.getByRole("img", { name: "微信支付二维码" });
        await code.waitFor();
        await page.keyboard.press("Escape");
        await checkoutDialog.waitFor({ state: "hidden" });
        await modal.getByRole("button", { name: "¥ 200" }).click();
        expect(await recharge.isEnabled()).toBe(true);
        await modal.getByRole("button", { name: "¥ 100" }).click();
        await modal.getByRole("button", { name: "继续支付" }).click();
        await code.waitFor();
        expect(checkoutCalls).toEqual([{ paymentMethod: "wxpay", amount: 100 }]);
    } finally {
        await context.close();
    }
}, 20000);

test("closing an in-flight QR keeps it hidden and allows a different amount without a second confirmation", async () => {
    const { context, page, modal, checkoutDialog } = await openWeChatRecharge();
    try {
        const blocked = Promise.withResolvers<void>();
        await page.route("**/beeftv/connection/topup/checkout", async (route) => {
            await blocked.promise;
            await route.continue();
        }, { times: 1 });
        const recharge = modal.getByRole("button", { name: /^充\s*值$/ });
        await recharge.click();
        await checkoutDialog.getByText("正在获取付款码…").waitFor();
        await checkoutDialog.getByRole("button", { name: "关闭二维码" }).click();
        blocked.resolve();
        await modal.getByRole("button", { name: "继续支付" }).waitFor();
        expect(await checkoutDialog.count()).toBe(0);
        await modal.getByRole("button", { name: "¥ 200" }).click();
        expect(checkoutCalls).toHaveLength(1);
        await recharge.click();
        await checkoutDialog.getByRole("img", { name: "微信支付二维码" }).waitFor();
        await checkoutDialog.getByText("¥ 200.00", { exact: true }).waitFor();
        expect(checkoutCalls).toEqual([{ paymentMethod: "wxpay", amount: 100 }, { paymentMethod: "wxpay", amount: 200 }]);
        expect(closeWindowCalls).toHaveLength(0);
        await modal.getByRole("button", { name: "支付宝" }).click();
        expect(await checkoutDialog.count()).toBe(0);
        await recharge.click();
        await checkoutDialog.locator("iframe.account-checkout-qr-iframe").waitFor();
        expect(checkoutCalls[2]).toEqual({ paymentMethod: "alipay", amount: 200 });
    } finally {
        await context.close();
    }
}, 20000);

test("inline WeChat Pay QR renders below recharge controls, persists across dismiss, and settles via lightweight status poll", async () => {
    const { context, page, modal, checkoutDialog } = await openWeChatQRModal();
    try {
        await checkoutDialog.getByText("微信扫码支付", { exact: true }).waitFor();
        expect(await page.locator(".account-checkout-modal").count()).toBe(0);
        await checkoutDialog.getByRole("img", { name: "微信支付二维码" }).waitFor();
        const closeButton = checkoutDialog.getByRole("button", { name: "关闭二维码" });
        const close = await closeButton.boundingBox();
        const qr = await checkoutDialog.locator(".account-checkout-qr-box").boundingBox();
        const amounts = await modal.getByRole("group", { name: "充值金额" }).boundingBox();
        if (!close || !qr || !amounts) throw new Error("Inline checkout controls missing");
        expect(qr.y).toBeGreaterThan(amounts.y + amounts.height);
        expect(Math.abs(close.x + close.width / 2 - qr.x)).toBeLessThan(6);
        expect(Math.abs(close.y + close.height / 2 - qr.y)).toBeLessThan(6);
        expect(await checkoutDialog.getByText(/确认充值|立即支付|我已完成支付/).count()).toBe(0);
        const countdown = checkoutDialog.getByRole("timer");
        const initialCountdown = await countdown.innerText();
        expect(initialCountdown).toMatch(/^剩余 \d{2}:\d{2}$/);
        await checkoutDialog.getByText(initialCountdown, { exact: true }).waitFor({ state: "hidden", timeout: 3000 });
        const updatedCountdown = await countdown.innerText();
        expect(updatedCountdown).toMatch(/^剩余 \d{2}:\d{2}$/);
        expect(updatedCountdown < initialCountdown).toBe(true);
        expect(await checkoutDialog.getByText(/预计到账|扫码付款后自动到账|订单详情/).count()).toBe(0);

        // QR SVG renders inside white quiet-zone box without browser reopen button.
        expect(await checkoutDialog.getByRole("button", { name: "重新打开支付页" }).count()).toBe(0);
        const qrMetrics = await checkoutDialog.locator(".account-checkout-qr-box").evaluate((box) => {
            const svg = box.querySelector("svg");
            const boxStyle = getComputedStyle(box);
            const svgStyle = svg ? getComputedStyle(svg) : null;
            const container = box.closest(".account-inline-payment") as HTMLElement;
            return {
                hasSvg: Boolean(svg),
                svgWidth: svgStyle?.width,
                svgHeight: svgStyle?.height,
                bg: boxStyle.backgroundColor,
                scrollOverflow: container.scrollWidth > container.clientWidth,
            };
        });
        expect(qrMetrics).toEqual({
            hasSvg: true,
            svgWidth: "184px",
            svgHeight: "184px",
            bg: "rgb(255, 255, 255)",
            scrollOverflow: false,
        });

        // Narrow viewport has zero horizontal overflow.
        await page.setViewportSize({ width: 360, height: 740 });
        const narrowOverflow = await checkoutDialog.evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(narrowOverflow).toBe(false);
        await page.setViewportSize({ width: 960, height: 760 });

        // Dismissing and reopening restores stored QR code without duplicate checkout.
        await checkoutDialog.getByRole("button", { name: "关闭二维码" }).click();
        await checkoutDialog.waitFor({ state: "hidden" });
        expect(await modal.locator(".account-pending-order").count()).toBe(0);
        await modal.getByRole("button", { name: "继续支付" }).click();
        await checkoutDialog.getByRole("img", { name: "微信支付二维码" }).waitFor();
        expect(checkoutCalls).toEqual([{ paymentMethod: "wxpay", amount: 100 }]);

        // Simulate webhook settlement: lightweight status polling auto-closes QR and updates balance without calling reconcile.
        orderStatus = "success";
        orderSettled = true;
        await checkoutDialog.waitFor({ state: "hidden", timeout: 8000 });
        await modal.getByText("¥ 128.50").waitFor();
        expect(statusCalls.length).toBeGreaterThanOrEqual(1);
        expect(statusCalls[0]).toBe("WXTINLINEQRTEST001");
        expect(reconcileCalls).toBe(0);
    } finally {
        await context.close();
    }
}, 30000);

test("transient 503 on status polling stays on lightweight status endpoint without degrading to reconcile", async () => {
    statusResponseMode = "fail-once-503";
    orderStatus = "success";
    orderSettled = true;
    const { context, modal, checkoutDialog } = await openWeChatQRModal();
    try {
        await checkoutDialog.getByText("微信扫码支付", { exact: true }).waitFor();

        // First status poll gets 503 (must NOT call reconcile); second status poll settles cleanly.
        await checkoutDialog.waitFor({ state: "hidden", timeout: 10000 });
        await modal.getByText("¥ 128.50").waitFor();
        expect(statusCalls.length).toBeGreaterThanOrEqual(2);
        expect(reconcileCalls).toBe(0);
    } finally {
        await context.close();
    }
}, 30000);

test("404 on status endpoint gracefully falls back to reconcile on older servers", async () => {
    statusResponseMode = "not-found-404";
    orderStatus = "success";
    orderSettled = true;
    const { context, modal, checkoutDialog } = await openWeChatQRModal();
    try {
        await checkoutDialog.getByText("微信扫码支付", { exact: true }).waitFor();

        await checkoutDialog.waitFor({ state: "hidden", timeout: 8000 });
        await modal.getByText("¥ 128.50").waitFor();
        expect(statusCalls.length).toBe(1);
        expect(reconcileCalls).toBeGreaterThanOrEqual(1);
    } finally {
        await context.close();
    }
}, 30000);

test("fallback reconcile respects 20s cooldown across timer ticks and focus bursts and resumes automatically after cooldown", async () => {
    statusResponseMode = "not-found-404";
    orderStatus = "pending";
    orderSettled = false;
    const { context, page, checkoutDialog } = await openWeChatQRModal();
    try {
        await checkoutDialog.getByText("微信扫码支付", { exact: true }).waitFor();

        // Wait for the initial 3s status poll -> 404 fallback -> first reconcile call.
        const deadline = Date.now() + 8000;
        while (reconcileCalls < 1 && Date.now() < deadline) {
            await page.waitForTimeout(100);
        }
        expect(statusCalls.length).toBe(1);
        expect(reconcileCalls).toBe(1);

        // Rapid window focus events and >5s elapsed (past old 4s interval) must not trigger another automatic reconcile.
        await page.evaluate(() => {
            window.dispatchEvent(new Event("focus"));
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.waitForTimeout(5500);
        await page.evaluate(() => {
            window.dispatchEvent(new Event("focus"));
        });
        await page.waitForTimeout(300);
        expect(statusCalls.length).toBe(1);
        expect(reconcileCalls).toBe(1);

        // Once the cooldown ends, a focus event can reconcile without any user action.
        await page.clock.setFixedTime(new Date(Date.now() + 21_000));
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        const retryDeadline = Date.now() + 5000;
        while (reconcileCalls < 2 && Date.now() < retryDeadline) {
            await page.waitForTimeout(100);
        }
        expect(reconcileCalls).toBe(2);
    } finally {
        await context.close();
    }
}, 45000);

test("settled=true hides QR and updates balance even when status string is expired, and expired QR offers regeneration", async () => {
    orderStatus = "expired";
    orderSettled = true;
    const { context, modal, checkoutDialog } = await openWeChatQRModal();
    try {
        await checkoutDialog.waitFor({ state: "hidden", timeout: 8000 });
        await modal.getByText("¥ 128.50").waitFor();
        expect(reconcileCalls).toBe(0);
    } finally {
        await context.close();
    }

    // Expired QR code renders regeneration button and clicking it creates a fresh order without expired tradeNo.
    orderStatus = "pending";
    orderSettled = false;
    checkoutCalls = [];
    checkoutQrExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const expiredRun = await openWeChatQRModal();
    try {
        const regenButton = expiredRun.checkoutDialog.getByRole("button", { name: "重新生成二维码" });
        await regenButton.waitFor();
        await expiredRun.checkoutDialog.getByText(/微信付款码已过期/).waitFor();
        expect(await expiredRun.checkoutDialog.getByRole("timer").count()).toBe(0);

        checkoutQrExpiresAt = futureIso(15);
        await regenButton.click();
        await regenButton.waitFor({ state: "hidden", timeout: 8000 });
        await expiredRun.checkoutDialog.getByRole("img", { name: "微信支付二维码" }).waitFor();
        expect(await expiredRun.checkoutDialog.getByRole("timer").innerText()).toMatch(/^剩余 \d{2}:\d{2}$/);
        expect(checkoutCalls.length).toBe(2);
        expect(checkoutCalls[1]?.tradeNo).toBeUndefined();
    } finally {
        await expiredRun.context.close();
    }

    // 502 topup_status_invalid falls back to reconcile and settles cleanly.
    statusCalls = [];
    reconcileCalls = 0;
    statusResponseMode = "invalid-502";
    orderStatus = "success";
    orderSettled = true;
    checkoutQrExpiresAt = futureIso(15);
    const invalidRun = await openWeChatQRModal();
    try {
        await invalidRun.checkoutDialog.waitFor({ state: "hidden", timeout: 10000 });
        await invalidRun.modal.getByText("¥ 128.50").waitFor();
        expect(statusCalls.length).toBe(1);
        expect(reconcileCalls).toBeGreaterThanOrEqual(1);
    } finally {
        await invalidRun.context.close();
    }
}, 40000);

test("inline Alipay QR iframe renders below recharge controls with sandbox, submits signed form, persists across dismiss, and settles", async () => {
    const context = await browser.newContext({ viewport: { width: 960, height: 760 }, timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "BeefTV 账户：测试账号", exact: true }).click();
        await page.getByRole("dialog", { name: "切换工作空间与扣费池" }).getByRole("button", { name: "充值与余额设置" }).click();
        const modal = page.locator(".account-settings-modal");
        await modal.waitFor();
        await modal.getByRole("button", { name: "支付宝" }).click();
        await modal.getByRole("button", { name: /^充\s*值$/ }).click();
        const checkoutDialog = modal.locator(".account-recharge .account-inline-payment");
        await checkoutDialog.waitFor();

        await checkoutDialog.getByText("支付宝扫码支付", { exact: true }).waitFor();
        const iframe = checkoutDialog.locator("iframe.account-checkout-qr-iframe");
        await iframe.waitFor();
        expect(await checkoutDialog.getByRole("timer").innerText()).toMatch(/^剩余 \d{2}:\d{2}$/);
        expect(await checkoutDialog.getByText(/预计到账|扫码付款后自动到账|订单详情/).count()).toBe(0);
        expect(await iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-same-origin");
        expect(await iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
        await page.waitForFunction(() => !document.querySelector(".account-checkout-qr-loading"), undefined, { timeout: 5000 });
        expect(alipayPreviewSubmissions.length).toBe(1);
        expect(alipayPreviewSubmissions[0]?.biz_content).toContain('"qr_pay_mode":"4"');

        const boxMetrics = await checkoutDialog.locator(".account-checkout-qr-box").evaluate((box) => {
            const frame = box.querySelector("iframe") as HTMLIFrameElement | null;
            const style = frame ? getComputedStyle(frame) : null;
            const container = box.closest(".account-inline-payment") as HTMLElement;
            return { width: style?.width, height: style?.height, scrollOverflow: container.scrollWidth > container.clientWidth };
        });
        expect(boxMetrics).toEqual({ width: "184px", height: "184px", scrollOverflow: false });

        // Narrow viewport has zero horizontal overflow.
        await page.setViewportSize({ width: 360, height: 740 });
        expect(await checkoutDialog.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
        await page.setViewportSize({ width: 960, height: 760 });

        // Dismiss and reopen restores inline Alipay QR without creating a duplicate order.
        await checkoutDialog.getByRole("button", { name: "关闭二维码" }).click();
        await checkoutDialog.waitFor({ state: "hidden" });
        expect(await modal.locator(".account-pending-order").count()).toBe(0);
        await modal.getByRole("button", { name: "继续支付" }).click();
        await checkoutDialog.getByText("支付宝扫码支付", { exact: true }).waitFor();
        expect(checkoutCalls).toEqual([{ paymentMethod: "alipay", amount: 100 }]);

        // Webhook settlement closes QR and refreshes balance automatically.
        orderStatus = "success";
        orderSettled = true;
        await checkoutDialog.waitFor({ state: "hidden", timeout: 8000 });
        await modal.getByText("¥ 128.50").waitFor();
    } finally {
        await context.close();
    }
}, 30000);

test("card recharge shows the bonus for each converted tier and keeps the estimate consistent in confirmation", async () => {
    bonusTiers = [{ threshold: 140, bonus: 12 }, { threshold: 72, bonus: 5 }];
    const { context, page, modal } = await openWeChatRecharge();
    try {
        await modal.getByRole("button", { name: "国际银行卡" }).click();
        const amounts = modal.getByRole("group", { name: "充值金额" });
        await amounts.getByRole("button", { name: "$ 5", exact: true }).waitFor();
        await amounts.getByRole("button", { name: /\$ 10 .*\+赠 ¥5/ }).waitFor();
        await amounts.getByRole("button", { name: /\$ 20 .*\+赠 ¥12/ }).click();
        await modal.getByText("预计到账 ¥ 156.00（含赠 ¥12.00）").waitFor();

        await amounts.getByRole("button", { name: "自定义", exact: true }).click();
        const input = amounts.getByRole("textbox", { name: "自定义充值金额" });
        await input.fill("9.99");
        await modal.getByText("预计到账 ¥ 71.93", { exact: true }).waitFor();
        await input.fill("10.00");
        await modal.getByText("预计到账 ¥ 77.00（含赠 ¥5.00）").waitFor();

        await modal.getByRole("button", { name: /^充\s*值$/ }).click();
        const confirmation = page.locator(".account-checkout-modal");
        await confirmation.getByText("含赠 ¥5.00").waitFor();
        expect(await confirmation.locator("dd").filter({ hasText: "含赠" }).innerText()).toContain("¥ 77.00");
        expect(checkoutCalls).toHaveLength(0);
    } finally {
        await context.close();
    }
}, 15000);

test("card checkout uses in-app checkout window copy, supports browser escape hatch on windowError, and sends tradeNo on abandon", async () => {
    const context = await browser.newContext({ viewport: { width: 960, height: 760 }, timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "BeefTV 账户：测试账号", exact: true }).click();
        await page.getByRole("dialog", { name: "切换工作空间与扣费池" }).getByRole("button", { name: "充值与余额设置" }).click();
        const modal = page.locator(".account-settings-modal");
        await modal.waitFor();
        await modal.getByRole("button", { name: "国际银行卡" }).click();
        await modal.getByRole("button", { name: /^充\s*值$/ }).click();
        const checkoutDialog = page.locator(".account-checkout-modal");
        await checkoutDialog.waitFor();
        await checkoutDialog.getByText("将在应用内打开收银台").waitFor();

        await checkoutDialog.getByRole("button", { name: /^立\s*即\s*支\s*付$/ }).click();
        await checkoutDialog.getByText("已打开应用内收银台，付款后自动关闭并更新余额。").waitFor();
        await checkoutDialog.getByRole("button", { name: "重新打开支付窗口" }).waitFor();
        const browserEscapeBtn = checkoutDialog.getByRole("button", { name: "在系统浏览器中打开" });
        await browserEscapeBtn.waitFor();

        // Simulate native window runtime load failure surfaced via status poll.
        statusWindowError = "应用内支付窗口加载失败，请点击「在系统浏览器中打开」完成付款。";
        await checkoutDialog.getByText(statusWindowError).waitFor({ timeout: 8000 });

        // Clicking browser escape hatch retries with forceBrowser: true and switches to browser mode.
        statusWindowError = "";
        await browserEscapeBtn.click();
        await checkoutDialog.getByText("已打开系统浏览器，到账后自动更新余额。").waitFor();
        expect(checkoutCalls[checkoutCalls.length - 1]).toEqual({ paymentMethod: "card", tradeNo: "CARDINAPPTEST001", forceBrowser: true });

        await checkoutDialog.getByRole("button", { name: "稍后查看" }).click();
        await checkoutDialog.waitFor({ state: "hidden" });
        await modal.getByRole("button", { name: "放弃跟踪" }).click();
        await page.waitForTimeout(100);
        expect(closeWindowCalls).toEqual(["CARDINAPPTEST001"]);
    } finally {
        await context.close();
    }
}, 30000);

test("confirm copy adapts when inAppWindowSupported is false and Alipay validator matches enterprise.localhost parity", async () => {
    topUpInAppWindowSupported = false;
    const { isValidAlipayQREmbedForm } = await import("@/components/account-settings/account-checkout-modal");
    expect(isValidAlipayQREmbedForm({
        actionUrl: "http://enterprise.localhost:3000/api/preview/checkout",
        fields: {
            app_id: "2021007129684094",
            method: "alipay.trade.page.pay",
            sign_type: "RSA2",
            biz_content: JSON.stringify({ qr_pay_mode: "4", qrcode_width: "184" }),
            sign: "sig",
        },
    })).toBe(true);
    expect(isValidAlipayQREmbedForm({
        actionUrl: "https://openapi.alipay.com/gateway.do?charset=utf-8",
        fields: {
            app_id: "2021007129684094",
            method: "alipay.trade.page.pay",
            sign_type: "RSA2",
            biz_content: JSON.stringify({ qr_pay_mode: "2", qrcode_width: "184" }),
            sign: "sig",
        },
    })).toBe(false);

    const context = await browser.newContext({ viewport: { width: 960, height: 760 }, timezoneId: "Asia/Shanghai" });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "BeefTV 账户：测试账号", exact: true }).click();
        await page.getByRole("dialog", { name: "切换工作空间与扣费池" }).getByRole("button", { name: "充值与余额设置" }).click();
        const modal = page.locator(".account-settings-modal");
        await modal.waitFor();
        await modal.getByRole("button", { name: "国际银行卡" }).click();
        await modal.getByRole("button", { name: /^充\s*值$/ }).click();
        const checkoutDialog = page.locator(".account-checkout-modal");
        await checkoutDialog.waitFor();
        await checkoutDialog.getByText("将在系统浏览器打开收银台").waitFor();
    } finally {
        await context.close();
    }
}, 30000);
