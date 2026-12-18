// Run from web/ against the shared, local Vite preview. All writes are blocked.
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const origin = "http://localhost:3000";
const out = new URL("../../output/settings-parity/", import.meta.url);
await mkdir(out, { recursive: true });
await rm(new URL("styles.json", out), { force: true });
const projects = await (await fetch(origin + "/api/canvas-projects")).json();
const id = projects.data?.projects?.[0]?.id;
assert.ok(id, "需要开发库中至少一个画布才能完成跨入口检查");
const routes = { home: "/", assets: "/assets", canvas: "/canvas/" + encodeURIComponent(id), settings: "/settings?section=storage" };
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || "chrome" });
const report = {};
const buttonStyle = locator => locator.evaluate(button => {
    const style = getComputedStyle(button);
    const keys = ["color", "backgroundColor", "borderColor", "borderRadius", "boxShadow", "fontSize", "fontWeight", "height"];
    return Object.fromEntries(keys.map(key => [key, style[key]]));
});

async function check(entry, theme, narrow = false) {
    const key = entry + "-" + theme + (narrow ? "-narrow" : "");
    const page = await browser.newPage({
        colorScheme: theme, viewport: { width: narrow ? 390 : 1440, height: 900 },
        serviceWorkers: "block", reducedMotion: "reduce",
    });
    const issues = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", err => issues.push(err.message));
    await page.route("**/api/**", async route => {
        const { pathname } = new URL(route.request().url());
        if (/\/storage\/cleanup|\/workspace\/settings$/.test(pathname) && (pathname.includes("cleanup") || route.request().method() !== "GET")) issues.push(pathname);
        return ["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.continue() : route.fulfill({ json: { code: 0, data: {} } });
    });
    try {
        const url = new URL(routes[entry], origin);
        url.searchParams.set("desktopPreview", narrow ? "unavailable" : "1");
        await page.goto(url.href, { waitUntil: "domcontentloaded" });
        if (entry !== "settings") {
            await page.locator("[data-nav-id=settings]").first().waitFor({ state: "attached" });
            await page.keyboard.press(process.platform === "darwin" ? "Meta+Comma" : "Control+Comma");
            await page.locator(".account-settings-nav-entry").filter({ hasText: "存储与缓存" }).first().click();
        }
        const list = page.locator(".storage-list:visible");
        await list.getByText("/Demo/BeefTV", { exact: true }).waitFor();
        await list.getByText(narrow ? "尚未安装" : "已安装，可以使用", { exact: true }).waitFor();
        // Use the real theme stores after workspace hydration, in this disposable
        // browser context only. The canvas can have an independent appearance.
        await page.evaluate(async value => {
            const { useThemeStore } = await import("/src/stores/use-theme-store.ts");
            const { useCanvasThemeStore } = await import("/src/stores/canvas/use-canvas-theme-store.ts");
            useThemeStore.getState().setTheme(value);
            if (useCanvasThemeStore.getState().active) useCanvasThemeStore.getState().setTheme(value);
        }, theme);
        await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, theme === "dark");
        await list.evaluate(async el => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            await Promise.allSettled(el.getAnimations({ subtree: true }).filter(a => a instanceof CSSTransition).map(a => a.finished));
        });
        assert.equal(new URL(page.url()).pathname, url.pathname);
        assert.equal(await page.locator("html").evaluate(el => el.classList.contains("dark")), theme === "dark");
        assert.equal(await list.locator(".storage-row").count(), 7);
        assert.equal(await list.locator(".storage-directory-status").count(), Number(narrow));
        assert.equal(await list.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
        const scan = list.getByRole("button", { name: "扫描并清理", exact: true });
        const styles = { scan: await buttonStyle(scan) };
        assert.equal(styles.scan.borderColor, "rgba(0, 0, 0, 0)");
        assert.equal(styles.scan.boxShadow, "none");
        assert.ok(parseFloat(styles.scan.borderRadius) > 0);
        const capture = (target, suffix = "") => target.screenshot({
            path: fileURLToPath(new URL(key + suffix + ".png", out)), animations: "disabled",
        });
        const content = page.locator(".account-settings-content:visible");
        await capture(content);
        if (narrow) {
            await content.evaluate(el => { el.scrollTop = el.scrollHeight; });
            await capture(content, "-bottom");
            await content.evaluate(el => { el.scrollTop = 0; });
        }
        await list.getByText("更改目录", { exact: true }).click();
        const drawer = page.locator(".storage-drawer:visible");
        const choose = drawer.getByRole("button", { name: "选择文件夹" });
        await choose.waitFor();
        await choose.click();
        await choose.evaluate(async el => {
            const panel = el.closest(".ant-drawer-content-wrapper");
            await Promise.allSettled(panel.getAnimations({ subtree: true }).map(animation => animation.finished));
            el.blur();
        });
        await page.mouse.move(1, 1);
        await page.waitForFunction(() => {
            const el = document.querySelector(".storage-drawer #storage-target");
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el;
        });
        styles.choose = await buttonStyle(choose);
        await capture(drawer.locator(".ant-drawer-content-wrapper"), "-drawer");
        assert.equal(await drawer.locator("input").inputValue(), "/Demo/NewWorkspace");
        await choose.focus();
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
        if (entry === "home") await workflow(page, list, drawer, narrow);
        assert.deepEqual(issues, []);
        report[key] = styles;
        if (!narrow) assert.deepEqual(styles, report["home-" + theme], key);
        console.log("PASS", key);
    } catch (err) {
        console.error("FAIL", key, issues);
        throw err;
    } finally { await page.close(); }
}

async function workflow(page, list, drawer, narrow) {
    const close = async () => {
        await page.keyboard.press("Escape");
        await drawer.waitFor({ state: "hidden" });
    };
    const toggle = list.getByRole("switch");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await list.getByLabel(narrow ? "重新选择自动下载目录" : "更改自动下载目录").click();
    await list.getByText("/Demo/Exports", { exact: true }).waitFor();
    await list.getByLabel("恢复默认自动下载目录").click();
    await list.getByText("/Demo/Downloads/BeefTV", { exact: true }).waitFor();
    await list.getByLabel("编辑单画布容量上限").click();
    await list.getByRole("textbox").fill("128");
    await list.getByLabel("保存容量设置").click();
    await list.getByText("128 MB", { exact: true }).waitFor();
    await list.getByLabel("配置参考素材对象存储").click();
    await drawer.getByRole("switch").click();
    await drawer.getByText("保存并测试上传").click();
    await drawer.getByText(/测试通过/).first().waitFor();
    await close();
    await list.getByLabel("管理深度捕捉组件").click();
    await drawer.getByText("重新检查").click();
    if (narrow) {
        await drawer.getByText(/下载组件/).first().click();
        await drawer.getByText("暂停下载").click();
        await drawer.getByText("继续下载").click();
        await drawer.getByText("已安装，可以使用").waitFor();
    }
    await close();
    await list.getByText("扫描并清理").click();
    await drawer.getByText(/确认清理/).first().click();
    await drawer.getByText(/本次已释放/).first().waitFor();
    await close();
    await list.getByText("更改目录", { exact: true }).click();
    await drawer.getByText("选择文件夹").click();
    await drawer.getByText("迁移旧数据并使用新目录").click();
    await drawer.waitFor({ state: "hidden" });
    await list.getByText("/Demo/NewWorkspace", { exact: true }).waitFor();
    await list.getByLabel("清理原目录，释放磁盘空间").click();
    await page.getByText("确认并清理", { exact: true }).click();
    await list.getByText("待清理的原目录").waitFor({ state: "hidden" });
    assert.equal(await list.locator(".storage-row").count(), 7);
}

try {
    for (const theme of ["light", "dark"]) {
        for (const entry of Object.keys(routes)) await check(entry, theme);
        await check("home", theme, true);
    }
    await writeFile(new URL("styles.json", out), JSON.stringify(report, null, 2));
} finally { await browser.close(); }
