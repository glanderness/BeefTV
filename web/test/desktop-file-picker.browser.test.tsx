import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const built = await Bun.build({
        entrypoints: ["desktop-file-picker-entry"],
        target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
        plugins: [
            {
                name: "desktop-file-picker-browser-harness",
                setup(builder) {
                    builder.onResolve({ filter: /^desktop-file-picker-entry$/ }, () => ({
                        path: "entry",
                        namespace: "entry-fixture",
                    }));
                    builder.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "css-noop" }));
                    builder.onLoad({ filter: /.*/, namespace: "css-noop" }, () => ({ contents: "", loader: "js" }));
                    builder.onResolve({ filter: /^@\// }, (args) => ({
                        path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir),
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "entry-fixture" }, () => ({
                        loader: "tsx",
                        resolveDir: import.meta.dir,
                        contents: `
                            import React, { useRef, useState } from "react";
                            import { createRoot } from "react-dom/client";
                            import { Upload } from "@/components/ui/base/upload";
                            import { installDesktopFilePickerGuard, uninstallDesktopFilePickerGuard } from "@/lib/desktop-file-picker";

                            declare global {
                                interface Window {
                                    installGuardForMode: (mode: "windows" | "mac") => void;
                                    nextPickResponse: unknown;
                                    pickedCalls: unknown[];
                                }
                            }

                            window.pickedCalls = [];
                            window.nextPickResponse = {
                                cancelled: false,
                                files: [{ token: "tok-a", name: "sample.mp4", mimeType: "video/mp4", size: 7, lastModified: 1700000000000 }],
                            };

                            window.installGuardForMode = (mode) => {
                                uninstallDesktopFilePickerGuard();
                                const platform = mode === "windows" ? "Win32" : "MacIntel";
                                const userAgent = mode === "windows" ? "Edg/159.0.0.0" : "Safari";
                                window.go = {
                                    main: {
                                        DesktopApp: {
                                            PickLocalFiles: async (options) => {
                                                window.pickedCalls.push(options);
                                                return window.nextPickResponse;
                                            },
                                        },
                                    },
                                };
                                installDesktopFilePickerGuard(document, { platform, userAgent });
                            };
                            window.installGuardForMode("windows");

                            function Harness() {
                                const hiddenRef = useRef<HTMLInputElement | null>(null);
                                const [events, setEvents] = useState<string[]>([]);
                                const [draggerFiles, setDraggerFiles] = useState<string[]>([]);

                                return (
                                    <div>
                                        <button
                                            type="button"
                                            data-testid="trigger-hidden"
                                            onClick={() => hiddenRef.current?.click()}
                                        >
                                            上传原视频
                                        </button>
                                        <input
                                            ref={hiddenRef}
                                            data-testid="hidden-file-input"
                                            className="hidden"
                                            type="file"
                                            accept="video/*"
                                            aria-label="选择文件：原视频"
                                            onChange={(e) => {
                                                const names = Array.from(e.target.files || []).map((f) => f.name + ":" + f.size);
                                                setEvents((prev) => [...prev, "change:" + names.join(",")]);
                                            }}
                                        />
                                        <input
                                            data-testid="multi-file-input"
                                            type="file"
                                            multiple
                                            accept="image/*"
                                            onChange={(e) => {
                                                const names = Array.from(e.target.files || []).map((f) => f.name + ":" + f.type);
                                                setEvents((prev) => [...prev, "multi:" + names.join(",")]);
                                            }}
                                        />
                                        <input
                                            data-testid="bypass-input"
                                            type="file"
                                            data-native-file-picker="bypass"
                                        />
                                        <Upload.Dragger
                                            accept="image/*"
                                            multiple
                                            beforeUpload={(file) => {
                                                setDraggerFiles((prev) => [...prev, file.name]);
                                                return false;
                                            }}
                                            showUploadList={false}
                                        >
                                            <div data-testid="dragger-area">点击上传</div>
                                        </Upload.Dragger>
                                        <div data-testid="events">{JSON.stringify(events)}</div>
                                        <div data-testid="dragger-files">{JSON.stringify(draggerFiles)}</div>
                                    </div>
                                );
                            }

                            createRoot(document.getElementById("root")!).render(<Harness />);
                        `,
                    }));
                },
            },
        ],
    });

    if (!built.success) {
        throw new Error(built.logs.map((l) => l.message).join("\n"));
    }
    const js = await built.outputs[0]!.text();

    server = Bun.serve({
        port: 0,
        fetch(req) {
            const url = new URL(req.url);
            if (url.pathname === "/app.js") {
                return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            }
            if (url.pathname === "/__desktop/picked-file/tok-a") {
                return new Response("mp4data", { headers: { "Content-Type": "video/mp4" } });
            }
            if (url.pathname === "/__desktop/picked-file/tok-img-1") {
                return new Response("img1", { headers: { "Content-Type": "image/png" } });
            }
            if (url.pathname === "/__desktop/picked-file/tok-img-2") {
                return new Response("img2", { headers: { "Content-Type": "image/jpeg" } });
            }
            return new Response(
                `<!doctype html><html><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
                { headers: { "Content-Type": "text/html" } },
            );
        },
    });

    browser = await chromium.launch({ headless: true });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test("Windows desktop intercepts hidden input, AntD Upload.Dragger, multi-file, and same-file re-selection in React 19", async () => {
    const page = await browser.newPage();
    page.on("pageerror", (err) => console.error("PAGEERROR:", err));
    page.on("console", (msg) => { if (msg.type() === "error") console.error("CONSOLE ERROR:", msg.text()); });
    let nativeFileChooserCount = 0;
    page.on("filechooser", () => {
        nativeFileChooserCount += 1;
    });

    await page.goto(`http://127.0.0.1:${server.port}/`);
    await page.waitForSelector('[data-testid="trigger-hidden"]');

    // 1. Trigger hidden <input type="file"> twice with the SAME filename; both must fire React onChange without opening browser filechooser.
    await page.click('[data-testid="trigger-hidden"]');
    await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="events"]')?.textContent || "[]").length === 1);
    await page.click('[data-testid="trigger-hidden"]');
    await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="events"]')?.textContent || "[]").length === 2);

    // 2. Multi-file input
    await page.evaluate(() => {
        (window as unknown as { nextPickResponse: unknown }).nextPickResponse = {
            cancelled: false,
            files: [
                { token: "tok-img-1", name: "a.png", mimeType: "image/png", size: 4, lastModified: 10 },
                { token: "tok-img-2", name: "b.jpg", mimeType: "image/jpeg", size: 4, lastModified: 20 },
            ],
        };
    });
    await page.click('[data-testid="multi-file-input"]');
    await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="events"]')?.textContent || "[]").length === 3);

    // 3. AntD Upload.Dragger
    await page.evaluate(() => {
        (window as unknown as { nextPickResponse: unknown }).nextPickResponse = {
            cancelled: false,
            files: [{ token: "tok-img-1", name: "dragger.png", mimeType: "image/png", size: 4, lastModified: 30 }],
        };
    });
    await page.click('[data-testid="dragger-area"]');
    await page.waitForFunction(() => JSON.parse(document.querySelector('[data-testid="dragger-files"]')?.textContent || "[]").length === 1);

    // 4. Cancelled native picker leaves events unchanged and dispatches cancel
    await page.evaluate(() => {
        (window as unknown as { nextPickResponse: unknown }).nextPickResponse = { cancelled: true };
    });
    await page.click('[data-testid="trigger-hidden"]');
    await new Promise((r) => setTimeout(r, 100));

    expect(nativeFileChooserCount).toBe(0);
    const events = JSON.parse((await page.textContent('[data-testid="events"]')) || "[]");
    expect(events).toEqual([
        "change:sample.mp4:7",
        "change:sample.mp4:7",
        "multi:a.png:image/png,b.jpg:image/jpeg",
    ]);
    const draggerFiles = JSON.parse((await page.textContent('[data-testid="dragger-files"]')) || "[]");
    expect(draggerFiles).toEqual(["dragger.png"]);

    // 5. Non-Windows platform must NOT intercept (native browser filechooser fires normally)
    await page.evaluate(() => {
        (window as unknown as { installGuardForMode: (m: string) => void }).installGuardForMode("mac");
    });
    const chooserPromise = page.waitForEvent("filechooser");
    await page.click('[data-testid="trigger-hidden"]');
    await chooserPromise;
    expect(nativeFileChooserCount).toBe(1);
    await page.close();
}, 30_000);
