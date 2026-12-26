import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let page: Page;
let script: string;
let css: string;
const pageErrors: string[] = [];

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/celadon-ui-wave1-harness.tsx"],
        target: "browser",
        format: "esm",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{
            name: "alias",
            setup(builder) {
                builder.onLoad({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, () => ({ contents: "export default '';", loader: "js" }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs[0].text();
    css = await productCss();
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p): p is string => Boolean(p && existsSync(p)));
    browser = await chromium.launch({ headless: true, executablePath });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.route("https://beeftv-wave1.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/app.js") return route.fulfill({ contentType: "text/javascript", body: script });
        if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: css });
        return route.fulfill({
            contentType: "text/html",
            body: '<link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module">import { mountCeladonWave1Harness } from "/app.js"; mountCeladonWave1Harness(document.getElementById("root"));</script>',
        });
    });
    await page.goto("https://beeftv-wave1.test/", { waitUntil: "domcontentloaded" });
    await page.locator("#sec-buttons").waitFor({ timeout: 5000 });
}, 120_000);

afterAll(async () => {
    await browser?.close();
});

test("Button 覆盖全部变体、danger、loading 与 href 禁用阻断", async () => {
    const sec = page.locator("#sec-buttons");
    for (const variant of ["primary", "default", "secondary", "dashed", "ghost", "text", "link"]) {
        await expect(sec.locator(`[data-slot="button"][data-variant="${variant}"]`).first().isVisible()).resolves.toBe(true);
    }
    await expect(sec.locator('[data-danger="true"]').count()).resolves.toBe(1);
    const loadingBtn = sec.getByRole("button", { name: "Loading" });
    await expect(loadingBtn.getAttribute("aria-busy")).resolves.toBe("true");
    await expect(loadingBtn.isDisabled()).resolves.toBe(true);

    await sec.getByRole("button", { name: "Primary", exact: true }).click();
    await expect(page.evaluate(() => window.__wave1!.buttonClicks)).resolves.toBe(1);

    const disabledHref = sec.getByText("DisabledHref").locator("..");
    await expect(disabledHref.getAttribute("aria-disabled")).resolves.toBe("true");
    await expect(disabledHref.getAttribute("href")).resolves.toBeNull();
    await disabledHref.evaluate((el) => (el as HTMLAnchorElement).click());
    await expect(page.evaluate(() => window.__wave1!.buttonClicks)).resolves.toBe(1);
});

test("Input / TextArea 清空只触发一次 onChange，Password / Search / InputNumber 行为正确", async () => {
    const ctrlInput = page.getByLabel("受控输入框", { exact: true });
    await ctrlInput.locator("..").getByRole("button", { name: "清空" }).click();
    await expect(ctrlInput.inputValue()).resolves.toBe("");
    await expect(page.evaluate(() => window.__wave1!.inputClearCalls)).resolves.toEqual([""]);

    const unctrlInput = page.getByLabel("非受控输入框", { exact: true });
    await unctrlInput.locator("..").getByRole("button", { name: "清空" }).click();
    await expect(unctrlInput.inputValue()).resolves.toBe("");
    await expect(page.evaluate(() => window.__wave1!.uncontrolledInputClearCalls)).resolves.toEqual([""]);

    const pw = page.getByLabel("密码输入框", { exact: true });
    await expect(pw.getAttribute("type")).resolves.toBe("password");
    await page.getByRole("button", { name: "显示密码" }).click();
    await expect(pw.getAttribute("type")).resolves.toBe("text");

    const search = page.getByLabel("搜索输入框", { exact: true });
    await search.fill("seedance");
    await search.press("Enter");
    await expect(page.locator("#search-result").textContent()).resolves.toBe("seedance");

    const loadingSearch = page.getByLabel("加载搜索框", { exact: true });
    await expect(loadingSearch.getAttribute("loading")).resolves.toBeNull();
    await expect(loadingSearch.getAttribute("aria-busy")).resolves.toBe("true");

    const ctrlTa = page.getByLabel("受控文本域", { exact: true });
    const hBefore = await ctrlTa.evaluate((el) => el.getBoundingClientRect().height);
    await ctrlTa.fill("1\n2\n3\n4\n5");
    const hAfter = await ctrlTa.evaluate((el) => el.getBoundingClientRect().height);
    expect(hAfter).toBeGreaterThan(hBefore);
    await ctrlTa.locator("..").getByRole("button", { name: "清空" }).click();
    await expect(ctrlTa.inputValue()).resolves.toBe("");
    const taCalls = await page.evaluate(() => window.__wave1!.textareaClearCalls);
    expect(taCalls[taCalls.length - 1]).toBe("");
    expect(taCalls.filter((v) => v === "").length).toBe(1);

    const unctrlTa = page.getByLabel("非受控文本域", { exact: true });
    await unctrlTa.locator("..").getByRole("button", { name: "清空" }).click();
    await expect(unctrlTa.inputValue()).resolves.toBe("");
    await expect(page.evaluate(() => window.__wave1!.uncontrolledTextareaClearCalls)).resolves.toEqual([""]);

    const num = page.getByLabel("数字输入", { exact: true });
    await num.fill("-");
    await expect(num.inputValue()).resolves.toBe("-");
    await num.fill("1.");
    await expect(num.inputValue()).resolves.toBe("1.");
    await num.fill("99.46");
    await num.blur();
    await expect(num.inputValue()).resolves.toBe("10.0");
    await expect(page.locator("#num-val").textContent()).resolves.toBe("10");
    await num.focus();
    await num.press("ArrowDown");
    await expect(page.locator("#num-val").textContent()).resolves.toBe("9.5");
    await num.press("ArrowUp");
    await expect(page.locator("#num-val").textContent()).resolves.toBe("10");
});

test("Toast 上限 maxCount=3、按 key 原地更新、loading 持续及 onClose", async () => {
    await page.getByRole("button", { name: "Toast1" }).click();
    await page.getByRole("button", { name: "Toast2" }).click();
    await page.getByRole("button", { name: "Toast3" }).click();
    await page.getByRole("button", { name: "Toast4" }).click();
    await page.waitForTimeout(300);
    await expect(page.locator('[data-slot="toast"]').count()).resolves.toBeLessThanOrEqual(3);
    await expect(page.locator('[data-slot="toast"]').filter({ hasText: "提示4" }).count()).resolves.toBe(1);

    await page.getByRole("button", { name: "KeyInit" }).click();
    await expect(page.locator('[data-slot="toast"]').filter({ hasText: "初始内容" }).count()).resolves.toBe(1);
    await page.getByRole("button", { name: "KeyUpdate" }).click();
    await expect(page.locator('[data-slot="toast"]').filter({ hasText: "已更新内容" }).count()).resolves.toBe(1);
    await expect(page.locator('[data-slot="toast"]').filter({ hasText: "初始内容" }).count()).resolves.toBe(0);

    await page.getByRole("button", { name: "ToastLoading" }).click();
    await page.waitForTimeout(250);
    await expect(page.locator('[data-slot="toast"][data-tone="loading"]').count()).resolves.toBe(1);
    await page.getByRole("button", { name: "DestroyLoading" }).click();
    await page.waitForTimeout(250);
    await expect(page.locator('[data-slot="toast"][data-tone="loading"]').count()).resolves.toBe(0);
});

test("Confirm 异步失败保持打开、成功关闭，叠层 Escape 按 LIFO 关闭且焦点回归", async () => {
    const trigger = page.locator("#btn-async-confirm");
    await trigger.focus();
    await trigger.click();
    const dialog = page.locator('[data-slot="confirm-dialog"]').last();
    await dialog.waitFor({ timeout: 2000 });

    // Tab 焦点应被锁在对话框内部
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const focusInside = await dialog.evaluate((el) => el.contains(document.activeElement));
    expect(focusInside).toBe(true);

    // 第一次 onOk 拒绝，弹窗保持打开
    await dialog.getByRole("button", { name: "提交" }).click();
    await page.waitForTimeout(260);
    await expect(dialog.isVisible()).resolves.toBe(true);

    // 第二次 onOk 成功，弹窗关闭并把焦点还给触发按钮
    await dialog.getByRole("button", { name: "提交" }).click();
    await dialog.waitFor({ state: "detached", timeout: 2000 });
    await page.waitForTimeout(50);
    await expect(page.evaluate(() => document.activeElement?.id)).resolves.toBe("btn-async-confirm");

    // 叠层确认：Escape 只关顶层
    await page.locator("#btn-stack-confirm").click();
    await page.waitForTimeout(100);
    await expect(page.locator('[data-slot="confirm-dialog"]').count()).resolves.toBe(2);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    await expect(page.locator('[data-slot="confirm-dialog"]').count()).resolves.toBe(1);
    await expect(page.locator('[data-slot="confirm-dialog"]').first().getByText("第一层确认").isVisible()).resolves.toBe(true);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    await expect(page.locator('[data-slot="confirm-dialog"]').count()).resolves.toBe(0);
});

test("Tooltip 支持悬停、受控、禁用按钮、空 title 零包裹与外层事件透传", async () => {
    // 先产生一次指针交互，避免前一个测试按 Escape 后 RAC 仍处于 keyboard 模式
    await page.mouse.click(5, 5);
    await page.locator("#tip-native").hover();
    const tip = page.locator('[data-slot="tooltip"]').first();
    await tip.waitFor({ timeout: 2000 });
    const styles = await tip.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { pointerEvents: cs.pointerEvents, zIndex: Number(cs.zIndex) };
    });
    expect(styles.pointerEvents).toBe("none");
    expect(styles.zIndex).toBeGreaterThanOrEqual(1000);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(120);

    await page.getByRole("button", { name: "切换受控Tooltip" }).click();
    await page.locator('[data-slot="tooltip"]').filter({ hasText: "受控提示" }).waitFor({ timeout: 2000 });
    await page.getByRole("button", { name: "切换受控Tooltip" }).click();

    await page.locator("#tip-disabled").locator("..").hover();
    await page.locator('[data-slot="tooltip"]').filter({ hasText: "禁用提示" }).waitFor({ timeout: 2000 });
    await page.mouse.move(0, 0);

    const emptyParent = await page.locator("#tip-empty").evaluate((el) => el.parentElement?.id);
    expect(emptyParent).toBe("sec-tooltip");

    await page.locator("#tip-forward-nonempty").click();
    await page.locator("#tip-forward-empty").click();
    await expect(page.evaluate(() => window.__wave1!.forwardedClicks)).resolves.toEqual(["nonempty", "empty"]);
});

test("SegmentedControl / Switch / Checkbox / Callout 在深浅主题与减弱动效下正常", async () => {
    const strGroup = page.getByRole("radiogroup", { name: "字母分段" });
    await strGroup.getByRole("radio", { name: "选项A" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#seg-str").textContent()).resolves.toBe("b");
    await page.keyboard.press("End");
    await expect(page.locator("#seg-str").textContent()).resolves.toBe("c");
    await page.keyboard.press("Home");
    await expect(page.locator("#seg-str").textContent()).resolves.toBe("a");
    const thumbWidth = await strGroup.locator('span[aria-hidden="true"]').evaluate((el) => el.getBoundingClientRect().width);
    expect(thumbWidth).toBeGreaterThan(0);

    const numGroup = page.getByRole("radiogroup", { name: "数字分段" });
    await numGroup.getByRole("radio", { name: "20" }).click();
    await expect(page.locator("#seg-num").textContent()).resolves.toBe("20");

    const disabledGroup = page.getByRole("radiogroup", { name: "禁用分段" });
    await expect(disabledGroup.getByRole("radio", { name: "自动" }).getAttribute("aria-checked")).resolves.toBe("true");
    const disabledThumbWidth = await disabledGroup.locator('span[aria-hidden="true"]').evaluate((el) => el.getBoundingClientRect().width);
    expect(disabledThumbWidth).toBeGreaterThan(0);

    const sw = page.getByRole("switch", { name: "测试开关" });
    await sw.click();
    await expect(sw.getAttribute("aria-checked")).resolves.toBe("true");
    await page.getByRole("switch", { name: "加载开关" }).click();
    await expect(page.evaluate(() => window.__wave1!.switchChanges)).resolves.toEqual([true]);

    const ind = page.locator('[data-slot="checkbox"]').filter({ hasText: "半选复选框" }).locator('input[type="checkbox"]');
    await expect(ind.evaluate((el) => (el as HTMLInputElement).indeterminate)).resolves.toBe(true);
    await page.locator('[data-slot="checkbox"]').filter({ hasText: "Y项" }).click();
    await expect(page.locator("#chk-group").textContent()).resolves.toBe("x,y");

    await expect(page.locator('[data-slot="callout"][data-tone="error"]').getAttribute("role")).resolves.toBe("alert");
    await expect(page.locator('[data-slot="callout"][data-tone="info"]').getAttribute("role")).resolves.toBe("status");

    // 切换浅色与减弱动效模式，确保无崩溃
    await page.getByRole("button", { name: /切换主题/ }).click();
    await page.getByRole("button", { name: /减弱动效/ }).click();
    await expect(page.evaluate(() => ({
        dark: document.documentElement.classList.contains("dark"),
        noMotion: document.documentElement.classList.contains("no-motion"),
    }))).resolves.toEqual({ dark: false, noMotion: true });
    expect(pageErrors).toEqual([]);
});

test("Wave 2A: DisabledPrimary 深色对比度、SearchInput enterButton、InputNumber borderless 与 Confirm 扩展选项", async () => {
    // 切回深色以验证主按钮禁用态色板契约（等待 React 提交 className 更新与一帧样式计算）
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (!isDark) await page.getByRole("button", { name: /切换主题/ }).click();
    await page.waitForFunction(() => {
        const el = document.querySelector("#btn-disabled-primary");
        return Boolean(el && document.documentElement.classList.contains("dark") && getComputedStyle(el).backgroundColor === "rgb(49, 49, 49)");
    }, { timeout: 2000 });
    const disabledStyle = await page.locator("#btn-disabled-primary").evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, color: cs.color, opacity: cs.opacity };
    });
    expect(disabledStyle).toEqual({
        bg: "rgb(49, 49, 49)",
        color: "rgb(163, 163, 163)",
        opacity: "1",
    });

    await page.getByRole("button", { name: "执行搜索" }).click();
    await expect(page.locator("#search-result").textContent()).resolves.toBe("btn:celadon");

    const borderless = page.getByLabel("无边框数字输入", { exact: true }).locator("..");
    await expect(borderless.getAttribute("data-variant")).resolves.toBe("borderless");

    await page.locator("#btn-cancel-focus-confirm").click();
    const cancelDialog = page.locator('[data-slot="confirm-dialog"]').last();
    await cancelDialog.waitFor({ timeout: 2000 });
    await page.waitForTimeout(40);
    await expect(page.evaluate(() => document.activeElement?.textContent?.trim())).resolves.toBe("保留");
    await cancelDialog.getByRole("button", { name: "保留" }).click();
    await cancelDialog.waitFor({ state: "detached", timeout: 2000 });
    await expect(page.evaluate(() => window.__wave1!.afterCloseCancelCount)).resolves.toBe(1);

    await page.locator("#btn-destroy-confirm").click();
    const destroyDialog = page.locator('[data-slot="confirm-dialog"]').last();
    await destroyDialog.waitFor({ timeout: 2000 });
    await expect(destroyDialog.locator('[data-slot="confirm-actions"]').count()).resolves.toBe(0);
    await destroyDialog.waitFor({ state: "detached", timeout: 2000 });
    await expect(page.evaluate(() => window.__wave1!.afterCloseDestroyCount)).resolves.toBe(1);

    // 回归：InputNumber controlled-with-undefined 往返（null -> undefined 不得跳回旧值且仅触发一次 onChange(null)）
    const optNum = page.getByLabel("可选数字输入", { exact: true });
    await optNum.focus();
    await optNum.fill("5");
    await expect(optNum.inputValue()).resolves.toBe("5");
    await optNum.fill("");
    await optNum.press("Enter");
    await optNum.blur();
    await expect(optNum.inputValue()).resolves.toBe("");
    const optChanges = await page.evaluate(() => window.__wave1!.optNumChanges);
    expect(optChanges.filter((v) => v === null)).toHaveLength(1);

    // 回归：modal.error 默认不渲染「取消」按钮，而 modal.confirm 保留双按钮
    await page.locator("#btn-error-no-cancel").click();
    const errDialog = page.locator('[data-slot="confirm-dialog"]').last();
    await errDialog.waitFor({ timeout: 2000 });
    await expect(errDialog.getByRole("button", { name: "知道了" }).isVisible()).resolves.toBe(true);
    await expect(errDialog.getByRole("button", { name: "取消" }).count()).resolves.toBe(0);
    await errDialog.getByRole("button", { name: "知道了" }).click();
    await errDialog.waitFor({ state: "detached", timeout: 2000 });

    await page.locator("#btn-cancel-focus-confirm").click();
    const confirmDialog = page.locator('[data-slot="confirm-dialog"]').last();
    await confirmDialog.waitFor({ timeout: 2000 });
    await expect(confirmDialog.getByRole("button", { name: "确认删除" }).isVisible()).resolves.toBe(true);
    await expect(confirmDialog.getByRole("button", { name: "保留" }).isVisible()).resolves.toBe(true);
    await confirmDialog.getByRole("button", { name: "保留" }).click();
    await confirmDialog.waitFor({ state: "detached", timeout: 2000 });
    expect(pageErrors).toEqual([]);
});
