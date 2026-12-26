// Run against the shared local preview. Use an isolated page and intercept all API writes.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const origin = "http://localhost:3000";
const id = (await (await fetch(origin + "/api/canvas-projects")).json()).data.projects[0]?.id;
assert.ok(id, "Create a test canvas in the development workspace first");
const engine = process.argv.includes("--webkit") ? webkit : chromium;
const context = await engine.launchPersistentContext("", { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/api/**", async route => {
        const request = route.request();
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) return route.fulfill({ json: { code: 0, data: {} } });
        if (new URL(request.url()).pathname !== "/api/canvas-projects/" + id) return route.continue();
        const json = await (await route.fetch()).json();
        const project = json.data.project ?? json.data;
        project.nodes = [];
        project.connections = [];
        await route.fulfill({ json });
    });
    await page.goto(origin + "/canvas/" + id, { waitUntil: "domcontentloaded" });
    await page.locator("[data-canvas-viewport]").first().waitFor({ timeout: 45000 });
    const nodes = page.locator("[data-node-id]");
    assert.equal(await nodes.count(), 0);
    await page.evaluate(() => {
        let marker = "";
        Object.defineProperty(navigator, "clipboard", { value: {
            write: async ([item]) => { marker = await (await item.getType("text/plain")).text(); },
            readText: async () => marker,
        } });
        // Force the batch to span multiple history debounce windows.
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = async function () {
            await new Promise(resolve => setTimeout(resolve, 270));
            return decode.call(this);
        };
    });
    const paste = async names => page.evaluate(async names => {
        const data = new DataTransfer();
        for (const name of names) {
            if (name === "marker") data.setData("text/plain", await navigator.clipboard.readText());
            else if (name.endsWith(".png")) {
                const image = document.createElement("canvas");
                image.width = name === "first.png" ? 48 : 96;
                image.height = 48;
                const blob = await new Promise(resolve => image.toBlob(resolve));
                data.items.add(new File([blob], name, { type: "image/png" }));
            } else data.items.add(new File([name === "notes.md" ? "plain text" : "batch doc " + name], name));
        }
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: data });
        document.body.dispatchEvent(event);
    }, names);
    await paste(["first.png"]);
    const first = nodes.filter({ hasText: "first" }).first();
    await first.locator("img").first().waitFor();
    await first.click();
    await page.keyboard.press("Control+c");
    await page.waitForFunction(async () => (await navigator.clipboard.readText()).startsWith("open-ai-canvas-nodes:"));
    await paste([]);
    await paste(["unsupported.bin"]);
    await page.waitForTimeout(350);
    assert.equal(await nodes.count(), 1, "Empty/unsupported paste inserted a stale node");
    await paste(["second.png", "third.png", "notes.md"]);
    await nodes.filter({ hasText: "plain text" }).first().waitFor();
    await page.waitForTimeout(450);
    assert.equal(await nodes.count(), 4);
    assert.equal(await first.locator("img").first().evaluate(img => img.naturalWidth), 48);
    await page.mouse.click(85, 153);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(400);
    assert.equal(await nodes.count(), 1);
    await page.keyboard.press("Control+Shift+z");
    await page.waitForTimeout(400);
    assert.equal(await nodes.count(), 4);
    await paste(["marker"]);
    await page.waitForTimeout(400);
    assert.equal(await nodes.count(), 5);
    await paste(["one.txt", "two.md", "three.txt", "four.md"]);
    const docs = nodes.filter({ hasText: "batch doc " });
    await page.waitForFunction(() => [...document.querySelectorAll("[data-node-id]")].filter(el => el.innerText.includes("batch doc ")).length === 4);
    await page.waitForTimeout(850);
    const boxes = await docs.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().toJSON()));
    assert.equal(boxes.length, 4);
    const [a, b, c, d] = boxes.sort((u, v) => u.top - v.top || u.left - v.left);
    assert.ok(a.right < b.left && a.bottom < c.top, "Documents should be spaced apart");
    assert.ok(Math.abs(a.top - b.top) < 1 && Math.abs(c.top - d.top) < 1, "Documents should form two rows");
    assert.ok(Math.abs(a.left - c.left) < 1 && Math.abs(b.left - d.left) < 1, "Document columns should align");
    assert.deepEqual(errors, []);
    console.log(engine.name(), "canvas import checks passed");
} finally {
    await context.close();
}
