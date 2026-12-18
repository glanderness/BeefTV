import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    // Keep real routing, lazy imports and transition styles. No backend or user projects.
    const stubs: Record<string, string> = {
        "@/layouts/user-layout": `
            import { Link } from "react-router";
            export default function Layout({ children }) {
                return <div className="app-user-workspace">
                    <nav>{["/project", "/assets", "/canvas/example", "/settings", "/", "/assets?filter=video"].map(to =>
                        <Link key={to} style={{padding: 4}} to={to}>{to}</Link>)}</nav>
                    <main className="app-workspace-stage">{children}</main>
                </div>;
            }`,
        "@/lib/plugins/builtin": "",
        "@/lib/plugins/plugin-client-loader": "export function syncActiveClientPlugins() {}",
        "@/lib/plugins/plugin-host-runtime": "export function setPluginHostNavigator() {}",
        "@/lib/plugins/slot-registry": "export function usePluginSlot() {return []}",
        "@/pages/canvas/canvas-refresh-shell": "export function CanvasRefreshShell() {return null}",
        "@/components/workspace/require-feature": "export function RequireFeature({children}) {return children}",
    };
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/workspace-page-transition-harness.tsx"],
        target: "browser",
        define: { "import.meta.env.DEV": "false", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "workspace-transition", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => args.path in stubs || args.path.startsWith("@/pages/")
                ? { path: args.path, namespace: "test-page" }
                : { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) });
            builder.onLoad({ filter: /.*/, namespace: "test-page" }, args => ({
                contents: stubs[args.path] ?? `export default function Page(){return <h1>${args.path}</h1>}`,
                loader: "tsx", resolveDir: import.meta.dir,
            }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = build.outputs.find(item => item.path.endsWith(".js"))!;
    const css = build.outputs.find(item => item.path.endsWith(".css"))!;
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/index.js") return new Response(js);
        if (path === "/index.css") return new Response(css);
        return new Response('<link rel="stylesheet" href="/index.css"><div id="root"></div><script type="module" src="/index.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); server?.stop(true); });

for (const desktop of [false, true]) {
    test(`workspace fade leaves sidebar clickable and ignores filter changes (${desktop ? "desktop hash" : "web"})`, async () => {
        const page = await browser.newPage({ reducedMotion: "no-preference" });
        page.setDefaultTimeout(3500);
        try {
            await page.addInitScript(hash => {
                if (hash) Object.assign(window, { go: { main: { DesktopApp: {} } } });
                document.addEventListener("animationstart", event => {
                    if (event.animationName !== "workspace-page-enter") return;
                    const link = document.querySelector("nav a")!;
                    const rect = link.getBoundingClientRect();
                    const target = document.elementFromPoint(rect.x + 8, rect.y + 8);
                    const marker = document.createElement("output");
                    marker.textContent = link.contains(target) ? event.pseudoElement : "blocked";
                    document.body.append(marker);
                });
            }, desktop);
            await page.goto(`${server.url}${desktop ? "#/" : ""}project`);
            const link = (name: string) => page.getByRole("link", { name, exact: true });
            await link("/assets").click();
            await page.locator("output").waitFor();
            await link("/assets?filter=video").click();
            await page.waitForURL(/filter=video/);
            await link("/canvas/example").click();
            await page.locator("output").nth(1).waitFor();
            await link("/settings").click();
            await page.locator("output").nth(2).waitFor();
            await page.emulateMedia({ reducedMotion: "reduce" });
            await link("/").click();
            await page.getByText("@/pages/create").waitFor();
            expect(await page.locator("output").allTextContents()).toEqual(Array(3).fill("::view-transition-new(workspace-stage)"));
        } finally {
            await page.close();
        }
    }, 15000);
}

test("local selections wait for data, interrupt in place, and respect both motion preferences", async () => {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(3500);
    try {
        await page.goto(new URL("local-switch", server.url).href);
        const panel = page.getByRole("tabpanel");
        const tab = page.getByRole("tab").first();
        expect(await tab.evaluate(el => getComputedStyle(el).transitionDuration.split(",")[0])).toBe("0.18s");
        const result = await panel.evaluate(async element => {
            const input = element.querySelector("input")!;
            input.focus();
            const buttons = document.querySelectorAll("button");
            const click = async (i: number) => {
                buttons[i].click();
                await Promise.resolve();
                return element.getAnimations();
            };
            await click(3);
            const pending = await click(1);
            const [first] = await click(3);
            const latest = await click(2);
            const repeated = await click(2);
            const timing = latest[0].effect!.getTiming();
            await latest[0].finished;
            return {
                pending: pending.length, interrupted: first.playState, count: latest.length,
                sameAnimation: repeated[0] === latest[0], focused: document.activeElement === input,
                duration: timing.duration, easing: timing.easing, opacity: getComputedStyle(element).opacity,
            };
        });
        expect(result).toEqual({
            pending: 0, interrupted: "idle", count: 1, sameAnimation: true, focused: true,
            duration: 220, easing: "ease-out", opacity: "1",
        });
        for (const preference of ["no-motion", "reduce"]) {
            await page.evaluate(disabled => document.documentElement.classList.toggle("no-motion", disabled), preference === "no-motion");
            if (preference === "reduce") await page.emulateMedia({ reducedMotion: "reduce" });
            await page.getByRole("tab").nth(preference === "reduce" ? 1 : 0).click();
            expect(await panel.evaluate(el => el.getAnimations().length)).toBe(0);
            expect(await tab.evaluate(el => getComputedStyle(el).transitionDuration.split(",")[0])).toBe("0s");
        }
    } finally {
        await page.close();
    }
}, 15000);

test("without View Transitions the stage still fades once and skips same-page filters", async () => {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(3500);
    try {
        await page.addInitScript(() => {
            Object.defineProperty(document, "startViewTransition", { value: undefined });
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (...args) {
                const animation = animate.apply(this, args);
                if (this.matches(".app-workspace-stage")) {
                    const timing = animation.effect!.getTiming();
                    this.dataset.fade = `${timing.duration} ${timing.easing}`;
                }
                return animation;
            };
        });
        await page.goto(new URL("project", server.url).href);
        const stage = page.locator(".app-workspace-stage");
        const open = (name: string) => page.getByRole("link", { name, exact: true }).click();
        await open("/assets");
        await page.locator('[data-fade="220 ease-out"]').waitFor();
        await stage.evaluate(el => el.removeAttribute("data-fade"));
        await open("/assets?filter=video");
        await page.waitForURL(/filter=video/);
        expect(await stage.getAttribute("data-fade")).toBeNull();
        await page.evaluate(() => document.documentElement.classList.add("no-motion"));
        await open("/settings");
        await page.waitForURL(/settings$/);
        expect(await stage.getAttribute("data-fade")).toBeNull();
    } finally {
        await page.close();
    }
}, 15000);
