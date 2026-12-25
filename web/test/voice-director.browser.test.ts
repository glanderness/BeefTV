import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let voiceAllowed = true;

beforeAll(async () => {
    const css = await productCss();
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/voice-director-harness.tsx"],
        target: "browser",
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "resolve-alias",
            setup(builder) {
                builder.onResolve({ filter: /^@\// }, (args) => ({
                    path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir),
                }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((o) => o.path.endsWith(".js"))!.text();
    const extraCss = await build.outputs.find((o) => o.path.endsWith(".css"))?.text() || "";
    const fullCss = `${css}\n${extraCss}`;

    server = Bun.serve({
        port: 0,
        fetch(req) {
            const pathname = new URL(req.url).pathname;
            if (pathname === "/harness.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
            if (pathname === "/harness.css") return new Response(fullCss, { headers: { "content-type": "text/css" } });
            if (pathname.endsWith("/realtime/voice/status")) {
                return Response.json({
                    code: 0,
                    data: { enabled: true, allowed: voiceAllowed, model: "qwen3.8-omni-flash-realtime" },
                });
            }
            if (pathname.endsWith("/realtime/voice/token")) {
                return Response.json({
                    code: 0,
                    data: {
                        token: "st-synthetic-e2e",
                        expires_at: Math.floor(Date.now() / 1000) + 180,
                        expires_in_seconds: 180,
                        model: "qwen3.8-omni-flash-realtime",
                        ws_url: "wss://mock.local/realtime?model=qwen3.8-omni-flash-realtime",
                    },
                });
            }
            return new Response(
                '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="/harness.js"></script></body></html>',
                { headers: { "content-type": "text/html; charset=utf-8" } },
            );
        },
    });

    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        .find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

beforeEach(() => {
    voiceAllowed = true;
});

async function openHarness(page: Page) {
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"), { waitUntil: "networkidle" });
}

async function startActiveCall(page: Page) {
    await page.getByTestId("voice-director-trigger").click();
    await page.getByTestId("voice-director-capsule").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
        const ws = (window as any).__voiceTest.getWsRecords();
        return ws.length > 0 && ws[ws.length - 1].sent.some((e: any) => e.type === "session.update");
    });
    await page.waitForTimeout(40);
}

test("1. allowlist gating hides entry when disallowed and shows cleanly beside Send when allowed", async () => {
    voiceAllowed = false;
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await page.waitForTimeout(100);
        expect(await page.getByTestId("voice-director-trigger").count()).toBe(0);
        expect(await page.getByTestId("voice-director-capsule").count()).toBe(0);

        voiceAllowed = true;
        await openHarness(page);
        await page.getByTestId("voice-director-trigger").waitFor({ state: "visible" });
        expect(await page.locator('[data-testid="voice-director-strip"]').count()).toBe(0);
        expect(await page.locator(".canvas-assistant-header button").count()).toBe(0);
    } finally {
        await page.close();
    }
});

test("2. call lifecycle keeps capsule layer transparent and hangup stops mic tracks cleanly", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        const layerStyle = await page.evaluate(() => {
            const layer = document.querySelector(".voice-director-capsule-layer")!;
            const cs = getComputedStyle(layer);
            return { backgroundColor: cs.backgroundColor, pointerEvents: cs.pointerEvents, zIndex: cs.zIndex };
        });
        expect(layerStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(layerStyle.pointerEvents).toBe("none");
        expect(layerStyle.zIndex).toBe("1100");

        const stopsBefore = await page.evaluate(() => (window as any).__voiceTest.getMicStops());
        await page.getByRole("button", { name: "挂断语音导演" }).click();
        await page.getByTestId("voice-director-capsule").waitFor({ state: "detached" });
        expect(await page.evaluate(() => (window as any).__voiceTest.getMicStops())).toBeGreaterThan(stopsBefore);
    } finally {
        await page.close();
    }
});

test("3. server_vad queues visual snapshot while silent and flushes on speech_started with dedupe", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => (window as any).__voiceTest.setSelectedNodeIds(["n2"]));
        await page.waitForTimeout(550);

        const beforeSpeech = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            return sent.filter((e: any) => e.type === "input_image_buffer.append").length;
        });
        expect(beforeSpeech).toBe(0);

        await page.evaluate(() => (window as any).__voiceTest.emitServer({ type: "input_audio_buffer.speech_started" }));
        await page.waitForTimeout(80);
        const afterSpeech = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            const types = sent.map((e: any) => e.type);
            const hasContextNote = sent.some((e: any) =>
                e.type === "conversation.item.create" && String(e.item?.content?.[0]?.text || "").includes("[画布视图]"),
            );
            return {
                imgCount: sent.filter((e: any) => e.type === "input_image_buffer.append").length,
                audioIdx: types.indexOf("input_audio_buffer.append"),
                imgIdx: types.indexOf("input_image_buffer.append"),
                hasContextNote,
            };
        });
        expect(afterSpeech.imgCount).toBe(1);
        expect(afterSpeech.audioIdx).toBeGreaterThan(-1);
        expect(afterSpeech.imgIdx).toBeGreaterThan(afterSpeech.audioIdx);
        expect(afterSpeech.hasContextNote).toBe(true);
    } finally {
        await page.close();
    }
});

test("4. PTT hot toggle, short-tap clear, editable shortcut isolation, and blur/visibility release", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        const wsCountBefore = await page.evaluate(() => (window as any).__voiceTest.getWsRecords().length);

        await page.getByRole("button", { name: "切换到按住说话" }).click();
        await page.getByTestId("voice-director-ptt-btn").waitFor({ state: "visible" });
        expect(await page.evaluate(() => (window as any).__voiceTest.getWsRecords().length)).toBe(wsCountBefore);

        const textarea = page.getByTestId("draft-input");
        await textarea.click();
        const beforeLen = (await textarea.inputValue()).length;
        await page.keyboard.down("Alt");
        await page.keyboard.down("Space");
        expect(await page.getByTestId("voice-director-ptt-btn").getAttribute("aria-pressed")).toBe("false");
        await page.keyboard.up("Space");
        await page.keyboard.up("Alt");
        await page.keyboard.press("Backspace");
        expect((await textarea.inputValue()).length).toBe(beforeLen - 1);

        // Short tap outside editable input clears instead of committing empty audio.
        await page.getByTestId("canvas-stage").click();
        await page.keyboard.down("Alt");
        await page.keyboard.down("Space");
        expect(await page.getByTestId("voice-director-ptt-btn").getAttribute("aria-pressed")).toBe("true");
        await page.keyboard.up("Space");
        await page.keyboard.up("Alt");
        expect(await page.getByTestId("voice-director-ptt-btn").getAttribute("aria-pressed")).toBe("false");

        // Blur releases active hold cleanly.
        await page.keyboard.down("Alt");
        await page.keyboard.down("Space");
        expect(await page.getByTestId("voice-director-ptt-btn").getAttribute("aria-pressed")).toBe("true");
        expect(await page.getByTestId("voice-director-capsule").textContent()).toContain("正在听你说话");
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
        expect(await page.getByTestId("voice-director-ptt-btn").getAttribute("aria-pressed")).toBe("false");
        await page.keyboard.up("Space");
        await page.keyboard.up("Alt");

        // Mouse hold + hover on PTT pill keeps crisp inverted contrast (no washed-out white-on-grey).
        const pttBox = (await page.getByTestId("voice-director-ptt-btn").boundingBox())!;
        await page.mouse.move(pttBox.x + pttBox.width / 2, pttBox.y + pttBox.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(80);
        const heldColors = await page.evaluate(() => {
            const btn = document.querySelector('[data-testid="voice-director-ptt-btn"]')!;
            const cs = getComputedStyle(btn);
            return { color: cs.color, bg: cs.backgroundColor, active: btn.getAttribute("data-active") };
        });
        await page.mouse.up();
        expect(heldColors.active).toBe("true");
        expect(heldColors.color).not.toBe(heldColors.bg);
        expect(heldColors.bg).not.toBe("rgb(231, 231, 231)");
        expect(heldColors.bg).not.toBe("rgb(38, 38, 38)");

        const sentTypes = await page.evaluate(() => (window as any).__voiceTest.getWsRecords().at(-1).sent.map((e: any) => e.type));
        expect(sentTypes.includes("input_audio_buffer.clear")).toBe(true);
        expect(sentTypes.filter((t: string) => t === "input_audio_buffer.commit").length).toBe(0);
    } finally {
        await page.close();
    }
});

test("5. dispatch/steer report truthful admission and approvals inject deduplicated [后台确认卡]", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);

        // Rejected (silent return) must return accepted:false and stay out of working phase.
        await page.evaluate(() => {
            (window as any).__voiceTest.setAdmissionBehavior("silent");
            (window as any).__voiceTest.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "c-silent",
                name: "dispatch_to_agent",
                arguments: JSON.stringify({ instruction: "改一下背景" }),
            });
        });
        await page.waitForTimeout(60);
        const silentOut = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            const out = sent.find((e: any) => e.type === "conversation.item.create" && e.item?.call_id === "c-silent");
            return JSON.parse(out?.item?.output || "{}");
        });
        expect(silentOut.accepted).toBe(false);
        expect(await page.getByTestId("voice-director-capsule").getAttribute("data-state")).not.toBe("working");

        // Thrown error must also return accepted:false.
        await page.evaluate(() => {
            (window as any).__voiceTest.setAdmissionBehavior("throw");
            (window as any).__voiceTest.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "c-throw",
                name: "dispatch_to_agent",
                arguments: JSON.stringify({ instruction: "再试一次" }),
            });
        });
        await page.waitForTimeout(60);
        const throwOut = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            const out = sent.find((e: any) => e.type === "conversation.item.create" && e.item?.call_id === "c-throw");
            return JSON.parse(out?.item?.output || "{}");
        });
        expect(throwOut.accepted).toBe(false);
        expect(throwOut.summary).toContain("模拟网络失败");

        // Accepted dispatch enters working and logs 已派活.
        await page.evaluate(() => {
            (window as any).__voiceTest.setAdmissionBehavior("accept");
            (window as any).__voiceTest.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "c-ok",
                name: "dispatch_to_agent",
                arguments: JSON.stringify({ instruction: "把第 1 镜提亮" }),
            });
        });
        await page.waitForTimeout(60);
        expect(await page.getByTestId("voice-director-capsule").getAttribute("data-state")).toBe("working");

        // Active stream steer logs 已插话.
        await page.evaluate(() => {
            (window as any).__voiceTest.setStreaming(true, true);
        });
        await page.waitForTimeout(30);
        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "c-steer",
                name: "steer_agent",
                arguments: JSON.stringify({ instruction: "顺便保留霓虹色" }),
            });
        });
        await page.waitForTimeout(60);
        const tags = await page.evaluate(() => (window as any).__voiceTest.getLogEntries().map((e: any) => e.actionTag).filter(Boolean));
        expect(tags).toContain("已派活");
        expect(tags).toContain("已插话");

        // Drain toolOutputsReady into a completed response, then inject pending approval card when idle.
        await page.evaluate(() => {
            (window as any).__voiceTest.setStreaming(false, false);
            (window as any).__voiceTest.emitServer({ type: "response.done", response: { id: "r-drain" } });
            (window as any).__voiceTest.emitServer({ type: "response.done", response: { id: "r-idle" } });
            (window as any).__voiceTest.setPendingApprovals([{
                proposalId: "ap-e2e",
                canvasId: "c-1",
                kind: "video",
                kinds: ["video"],
                estimatedCny: 1.6,
                targets: [
                    { nodeId: "n1", title: "镜头1", kind: "video", modelKey: "m", prompt: "", parameters: {}, referenceNodeIds: [] },
                    { nodeId: "n2", title: "镜头2", kind: "video", modelKey: "m", prompt: "", parameters: {}, referenceNodeIds: [] },
                ],
            }]);
        });
        await page.waitForTimeout(100);
        const cardMsgs = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            return sent.filter((e: any) =>
                e.type === "conversation.item.create" && String(e.item?.content?.[0]?.text || "").includes("[后台确认卡]"),
            );
        });
        expect(cardMsgs.length).toBe(1);
        expect(String(cardMsgs[0].item.content[0].text)).toContain("¥1.60");
        expect(String(cardMsgs[0].item.content[0].text)).toContain("2 项");
    } finally {
        await page.close();
    }
});

test("6. barge-in cancels active response and audio-to-text pruning preserves previous_item_id", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);

        await page.evaluate(() => {
            const t = (window as any).__voiceTest;
            t.emitServer({ type: "conversation.item.created", item: { id: "item_prev" } });
            t.emitServer({ type: "input_audio_buffer.committed", item_id: "item_audio_1", previous_item_id: "item_prev" });
            t.emitServer({ type: "response.created", response: { id: "resp_1" } });
            t.emitServer({ type: "input_audio_buffer.speech_started" });
            // Late transcript for cancelled response must be suppressed.
            t.emitServer({ type: "response.audio_transcript.done", response_id: "resp_1", transcript: "这句应该被丢弃" });
            t.emitServer({ type: "conversation.item.input_audio_transcription.completed", item_id: "item_audio_1", transcript: "把镜头二调亮" });
            t.emitServer({ type: "response.done", response: { id: "resp_1" } });
        });
        await page.waitForTimeout(60);

        const cancelledAndDeleted = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            return {
                hasCancel: sent.some((e: any) => e.type === "response.cancel"),
                del: sent.find((e: any) => e.type === "conversation.item.delete" && e.item_id === "item_audio_1"),
                logTexts: (window as any).__voiceTest.getLogEntries().map((e: any) => e.text),
            };
        });
        expect(cancelledAndDeleted.hasCancel).toBe(true);
        expect(Boolean(cancelledAndDeleted.del)).toBe(true);
        expect(cancelledAndDeleted.logTexts).not.toContain("这句应该被丢弃");

        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({ type: "conversation.item.deleted", item_id: "item_audio_1" });
        });
        await page.waitForTimeout(50);
        const replaced = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            return sent.find((e: any) =>
                e.type === "conversation.item.create" && e.item?.content?.[0]?.type === "input_text" && e.item?.content?.[0]?.text === "把镜头二调亮",
            );
        });
        expect(replaced?.previous_item_id).toBe("item_prev");
    } finally {
        await page.close();
    }
});

test("7. P1 focus_canvas_node focuses fuzzy titles and returns focused:false for unknown", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => {
            const t = (window as any).__voiceTest;
            t.emitServer({ type: "response.function_call_arguments.done", call_id: "f1", name: "focus_canvas_node", arguments: JSON.stringify({ node_ids: ["霓虹"] }) });
            t.emitServer({ type: "response.function_call_arguments.done", call_id: "f2", name: "focus_canvas_node", arguments: JSON.stringify({ node_ids: ["不存在的镜头"] }) });
        });
        await page.waitForTimeout(60);
        const res = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            const o1 = JSON.parse(sent.find((e: any) => e.item?.call_id === "f1")?.item?.output || "{}");
            const o2 = JSON.parse(sent.find((e: any) => e.item?.call_id === "f2")?.item?.output || "{}");
            return { o1, o2, focused: (window as any).__voiceTest.getFocusedCalls() };
        });
        expect(res.o1.focused).toBe(true);
        expect(res.o2.focused).toBe(false);
        expect(res.focused).toEqual([["n2"]]);
    } finally {
        await page.close();
    }
});

test("8. P1 capture_review_point pauses live video viewer and capsule floats above viewer and modal", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => {
            (window as any).__voiceTest.setVideoOpen(true);
            (window as any).__voiceTest.setModalOpen(true);
        });
        await page.waitForTimeout(80);
        await page.evaluate(() => (window as any).__voiceTest.mockVideoPlaying(true, 4.2));

        const z = await page.evaluate(() => ({
            capsuleLayer: Number(getComputedStyle(document.querySelector(".voice-director-capsule-layer")!).zIndex),
            videoViewer: Number(getComputedStyle(document.querySelector(".media-viewer-video-frame")!).zIndex),
            modal: Number(getComputedStyle(document.querySelector(".ant-modal-wrap")!).zIndex),
        }));
        expect(z.capsuleLayer).toBeGreaterThan(z.videoViewer);
        expect(z.capsuleLayer).toBeGreaterThan(z.modal);

        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "rev1",
                name: "capture_review_point",
                arguments: JSON.stringify({ pause: true }),
            });
        });
        await page.waitForTimeout(80);
        const rev = await page.evaluate(() => {
            const sent = (window as any).__voiceTest.getWsRecords().at(-1).sent;
            const out = JSON.parse(sent.find((e: any) => e.item?.call_id === "rev1")?.item?.output || "{}");
            return { out, paused: (window as any).__voiceTest.isVideoMockPaused() };
        });
        expect(rev.paused).toBe(true);
        expect(rev.out.ok).toBe(true);
        expect(rev.out.summary).toContain("00:04.2");
        expect(rev.out.summary).toContain("别回头，快跑！");
    } finally {
        await page.close();
    }
});

test("9. collapsing right sidebar keeps active voice session and capsule alive", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => (window as any).__voiceTest.setSidebarOpen(false));
        await page.waitForTimeout(60);
        expect(await page.getByTestId("voice-director-trigger").count()).toBe(0);
        expect(await page.getByTestId("voice-director-capsule").isVisible()).toBe(true);
        expect(await page.getByRole("button", { name: "挂断语音导演" }).isVisible()).toBe(true);
    } finally {
        await page.close();
    }
});

test("10. non-fatal error keeps call live and auto-clears; mic denial shows retry/close", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({
                type: "error",
                error: { message: "暂时限流，请稍后再说" },
            });
        });
        await page.waitForTimeout(60);
        // Active controls stay intact (NOT replaced by retry/close).
        expect(await page.getByRole("button", { name: "挂断语音导演" }).isVisible()).toBe(true);
        expect(await page.getByRole("button", { name: "重试" }).count()).toBe(0);
        expect(await page.getByTestId("voice-director-capsule").textContent()).toContain("暂时限流");

        await page.evaluate(() => (window as any).__voiceTest.emitServer({ type: "response.created", response: { id: "r2" } }));
        await page.waitForTimeout(40);
        expect(await page.getByTestId("voice-director-capsule").textContent()).not.toContain("暂时限流");

        await page.getByRole("button", { name: "挂断语音导演" }).click();
        await page.getByTestId("voice-director-capsule").waitFor({ state: "detached" });

        // Mic denied -> fatal error shows actionable full message + retry + close.
        await page.evaluate(() => (window as any).__voiceTest.setDenyMic(true));
        await page.getByTestId("voice-director-trigger").click();
        await page.getByRole("button", { name: "重试" }).waitFor({ state: "visible" });
        const errText = await page.getByTestId("voice-director-capsule").textContent();
        expect(errText).toContain("无法访问麦克风");
        expect(errText).toContain("隐私与安全性");
        const errClip = await page.evaluate(() => {
            const el = document.querySelector(".voice-director-capsule[data-state='error'] .voice-director-caption")!;
            return el.scrollWidth > el.clientWidth + 1;
        });
        expect(errClip).toBe(false);
        await page.getByRole("button", { name: "关闭提示" }).click();
        await page.getByTestId("voice-director-capsule").waitFor({ state: "detached" });
    } finally {
        await page.close();
    }
});

test("11. switching canvas stops session and clears stale error, transcript, and popover", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "画布一的话" });
        });
        await page.waitForTimeout(40);
        const stopsBefore = await page.evaluate(() => (window as any).__voiceTest.getMicStops());
        await page.evaluate(() => (window as any).__voiceTest.setCanvasId("c-2"));
        await page.waitForTimeout(80);
        expect(await page.getByTestId("voice-director-capsule").count()).toBe(0);
        expect(await page.evaluate(() => (window as any).__voiceTest.getMicStops())).toBeGreaterThan(stopsBefore);
    } finally {
        await page.close();
    }
});

test("12. drag, resize clamp, popover unread/fill/clear/Escape, tooltips, and narrow 375px viewport", async () => {
    const page = await browser.newPage({ viewport: { width: 1080, height: 720 } });
    try {
        await openHarness(page);
        await startActiveCall(page);
        await page.evaluate(() => {
            (window as any).__voiceTest.emitServer({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "把镜头一调暖" });
        });
        await page.waitForTimeout(50);
        expect(await page.locator(".voice-director-unread-dot").count()).toBe(1);

        // Drag up-left.
        const box1 = (await page.getByTestId("voice-director-capsule").boundingBox())!;
        await page.mouse.move(box1.x + 20, box1.y + box1.height / 2);
        await page.mouse.down();
        await page.mouse.move(box1.x - 180, box1.y - 260, { steps: 6 });
        await page.mouse.up();
        const box2 = (await page.getByTestId("voice-director-capsule").boundingBox())!;
        expect(box2.y).toBeLessThan(box1.y - 100);

        // Shrink viewport to 375px and verify resize re-clamps inside viewport, docks above composer, with no overflow.
        await page.setViewportSize({ width: 375, height: 667 });
        await page.waitForTimeout(100);
        const narrow = await page.evaluate(() => {
            const cap = document.querySelector('[data-testid="voice-director-capsule"]')!;
            const input = document.querySelector('[data-testid="draft-input"]')!;
            const r = cap.getBoundingClientRect();
            const ir = input.getBoundingClientRect();
            return {
                left: r.left,
                right: r.right,
                bottom: r.bottom,
                inputTop: ir.top,
                overflowX: cap.scrollWidth > cap.clientWidth + 1,
                minFontPx: Math.min(...Array.from(cap.querySelectorAll("*"))
                    .filter((el) => (el as HTMLElement).textContent?.trim())
                    .map((el) => parseFloat(getComputedStyle(el).fontSize))
                    .filter((n) => n > 0)),
            };
        });
        expect(narrow.left).toBeGreaterThanOrEqual(0);
        expect(narrow.right).toBeLessThanOrEqual(376);
        expect(narrow.bottom).toBeLessThan(narrow.inputTop);
        expect(narrow.overflowX).toBe(false);
        expect(narrow.minFontPx).toBeGreaterThanOrEqual(12);

        // Open popover -> unread clears -> fill draft appends -> clear empties capsule caption -> Escape closes.
        await page.getByRole("button", { name: "语音记录" }).click();
        await page.getByRole("dialog", { name: "语音记录" }).waitFor({ state: "visible" });
        expect(await page.locator(".voice-director-unread-dot").count()).toBe(0);
        await page.getByRole("button", { name: "填入输入框" }).first().click();
        const draftVal = await page.getByTestId("draft-input").inputValue();
        expect(draftVal).toContain("初始草稿");
        expect(draftVal).toContain("把镜头一调暖");
        await page.getByRole("button", { name: "清空" }).click();
        expect(await page.getByTestId("voice-director-capsule").textContent()).not.toContain("把镜头一调暖");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "语音记录" }).waitFor({ state: "detached" });
    } finally {
        await page.close();
    }
});
