import { afterEach, describe, expect, test } from "bun:test";

import { isWebBootstrapBlocked } from "@/components/workspace/workspace-bootstrap-hydrator";
import { detectCutsFromFrameSamples, type SceneCutFrameSample } from "@/lib/canvas/canvas-video-scene-cuts";
import { buildTranscriptionPickerOptions, describeTranscriptionMode } from "@/lib/timeline/transcription-model-selection";
import { canvasSyncStatusView } from "@/pages/canvas/canvas-sync-status";
import { ApiError, configureApiRuntime } from "@/services/api/request";
import { getResourceBlob, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { downloadBrowserMediaSafely } from "@/services/desktop-media-save";
import { canUseLoopbackMediaTicket, canUseSameOriginResourceAsset } from "@/services/media-asset-url";
import {
    canDeriveNodeViaBackend,
    canUseNativeVideoEditTools,
    canUseVideoCropTool,
    shouldFallbackToBrowserMediaTools,
} from "@/services/video-resource-derive";
import {
    isLocalWorkspaceMode,
    isWebWorkspaceMode,
    resetWorkspaceMode,
    setWorkspaceCapabilitySnapshot,
    workspaceCapabilities,
} from "@/services/workspace-mode";
import { usesBrowserLocalResourceStore } from "@/services/workspace-resource-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function enableWebMode(localAssets = false) {
    setWorkspaceCapabilitySnapshot({
        contractVersion: 1,
        profile: "web",
        capabilities: {
            localAssets,
            providerCalls: true,
        },
    });
}

function makeHistSample(timeMs: number, bin: number, meanLuma: number): SceneCutFrameSample {
    const lumaHist = new Float32Array(16);
    lumaHist[bin] = 1;
    return { timeMs, meanLuma, lumaHist };
}

describe("Web Edition capabilities and guards", () => {
    afterEach(() => {
        resetWorkspaceMode();
    });

    test("Web mode keeps backend canvas persistence active while isolating browser-local and crop paths", () => {
        expect(isWebWorkspaceMode()).toBe(false);
        setWorkspaceCapabilitySnapshot({
            contractVersion: 1,
            profile: "local",
            capabilities: { localAssets: true, providerCalls: true },
        });
        configureApiRuntime("http://127.0.0.1:4321/api");
        expect(canUseVideoCropTool()).toBe(true);
        configureApiRuntime("/api");

        enableWebMode();
        expect(isWebWorkspaceMode()).toBe(true);
        expect(isLocalWorkspaceMode()).toBe(true);
        expect(workspaceCapabilities()).toEqual({
            local: false,
            web: true,
            localAssets: false,
            providerCalls: true,
        });
        expect(usesBrowserLocalResourceStore()).toBe(false);
        expect(canUseSameOriginResourceAsset()).toBe(true);
        expect(canUseLoopbackMediaTicket()).toBe(false);
        expect(canUseNativeVideoEditTools()).toBe(true);
        expect(canUseVideoCropTool()).toBe(false);

        const sampleNode = {
            id: "v1",
            type: CanvasNodeType.Video,
            position: { x: 0, y: 0 },
            width: 320,
            height: 180,
            metadata: { storageKey: "resource:res-1", content: "/api/resources/res-1/file" },
        } as unknown as CanvasNodeData;
        expect(canDeriveNodeViaBackend(sampleNode)).toBe(false);
        expect(shouldFallbackToBrowserMediaTools(new ApiError("forbidden", { status: 403, reason: "web_mode_disabled" }))).toBe(true);
    });

    test("isWebBootstrapBlocked gates unauthenticated and free accounts while allowing Pro/Studio", () => {
        expect(isWebBootstrapBlocked({ profile: "local" } as never)).toBeNull();
        expect(isWebBootstrapBlocked({ profile: "web", authenticated: false } as never)).toBe("login");
        expect(
            isWebBootstrapBlocked({
                profile: "web",
                authenticated: true,
                user: { id: "u1", username: "u1", displayName: "U1", role: "user", status: "active" },
                workspace: { id: "ws1", name: "个人工作区" },
                membership: { planCode: "free", planName: "Free", planStatus: "free", webAccessEnabled: false, monthlyExportMinutes: 0 },
            } as never),
        ).toBe("upgrade");
        expect(
            isWebBootstrapBlocked({
                profile: "web",
                authenticated: true,
                user: { id: "u1", username: "u1", displayName: "U1", role: "user", status: "active" },
                workspace: { id: "ws1", name: "个人工作区" },
                membership: { planCode: "pro", planName: "Pro", planStatus: "active", webAccessEnabled: true, monthlyExportMinutes: 30 },
            } as never),
        ).toBeNull();
    });

    test("detectCutsFromFrameSamples finds sharp shot changes and enforces minimum shot spacing", () => {
        const flat: SceneCutFrameSample[] = [0, 500, 1000, 1500, 2000].map((t) => makeHistSample(t, 4, 0.3));
        expect(detectCutsFromFrameSamples(flat, { durationMs: 2500 })).toEqual([]);

        const withCuts: SceneCutFrameSample[] = [
            makeHistSample(0, 2, 0.15),
            makeHistSample(500, 2, 0.16),
            makeHistSample(1200, 12, 0.85),
            makeHistSample(1500, 12, 0.84),
            makeHistSample(1750, 3, 0.2), // too close (< 800ms) after 1200ms
            makeHistSample(2600, 14, 0.92),
            makeHistSample(3500, 14, 0.91),
        ];
        expect(detectCutsFromFrameSamples(withCuts, { durationMs: 4000, minShotMs: 800 })).toEqual([1200, 2600]);
    });

    test("transcription picker omits local Whisper in Web mode and adapts status copy", () => {
        enableWebMode();
        const options = buildTranscriptionPickerOptions(
            [{ value: "beeftv::whisper", label: "云端快速字幕", provider: "beeftv" }],
            false,
        );
        expect(options.some((item) => item.provider === "local")).toBe(false);
        expect(options).toEqual([{ value: "beeftv::whisper", label: "云端快速字幕", provider: "beeftv" }]);
        expect(
            describeTranscriptionMode({ model: "", modelsCount: 1, localWhisperConfigured: false, surface: "timeline" }),
        ).toContain("云端转写");
        expect(canvasSyncStatusView({ phase: "done", message: "" }).label).toBe("已同步到云端");
        expect(canvasSyncStatusView({ phase: "error", message: "boom" }).label).toBe("同步失败");
    });

    test("uploadResourceFile in Web mode handles dedup instant-hit and presigned PUT + confirm", async () => {
        enableWebMode();
        const originalXHR = globalThis.XMLHttpRequest;
        const calls: Array<{ url: string; method: string; hasCookieHeader: boolean; contentType: string | null }> = [];
        let dedupMode = true;

        const uploadServer = Bun.serve({
            port: 0,
            async fetch(req) {
                const url = new URL(req.url);
                calls.push({
                    url: url.pathname,
                    method: req.method,
                    hasCookieHeader: req.headers.has("cookie"),
                    contentType: req.headers.get("content-type"),
                });
                if (url.pathname === "/api/resources/cloud/presign-upload") {
                    if (dedupMode) {
                        return Response.json({
                            code: 0,
                            data: {
                                exists: true,
                                resource: {
                                    id: "res-dedup-1",
                                    userId: "u1",
                                    kind: "image",
                                    status: "ready",
                                    provider: "cloud_space",
                                    endpoint: "",
                                    bucket: "",
                                    objectKey: "k1",
                                    publicUrl: "/api/resources/res-dedup-1/file",
                                    mimeType: "image/png",
                                    size: 5,
                                    createdAt: "2026-01-01T00:00:00Z",
                                    updatedAt: "2026-01-01T00:00:00Z",
                                },
                            },
                        });
                    }
                    return Response.json({
                        code: 0,
                        data: {
                            exists: false,
                            uploadUrl: `${uploadServer.url.origin}/cos/upload/res-put-2`,
                            method: "PUT",
                            headers: { "Content-Type": "image/png" },
                            resource: {
                                id: "res-put-2",
                                userId: "u1",
                                kind: "image",
                                status: "pending",
                                provider: "cloud_space",
                                endpoint: "",
                                bucket: "",
                                objectKey: "k2",
                                publicUrl: "/api/resources/res-put-2/file",
                                mimeType: "image/png",
                                size: 5,
                                createdAt: "2026-01-01T00:00:00Z",
                                updatedAt: "2026-01-01T00:00:00Z",
                            },
                        },
                    });
                }
                if (url.pathname === "/cos/upload/res-put-2" && req.method === "PUT") {
                    return new Response("", { status: 200 });
                }
                if (url.pathname === "/api/resources/cloud/confirm") {
                    return Response.json({
                        code: 0,
                        data: {
                            resource: {
                                id: "res-put-2",
                                userId: "u1",
                                kind: "image",
                                status: "ready",
                                provider: "cloud_space",
                                endpoint: "",
                                bucket: "",
                                objectKey: "k2",
                                publicUrl: "/api/resources/res-put-2/file",
                                mimeType: "image/png",
                                size: 5,
                                createdAt: "2026-01-01T00:00:00Z",
                                updatedAt: "2026-01-01T00:00:00Z",
                            },
                        },
                    });
                }
                return new Response("unexpected", { status: 500 });
            },
        });

        try {
            (globalThis as Record<string, unknown>).XMLHttpRequest = undefined;
            configureApiRuntime(`${uploadServer.url.origin}/api`);

            const dedupRes = await uploadResourceFile(new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: "image/png" }), "image", {
                fileName: "a.png",
            });
            expect(dedupRes.id).toBe("res-dedup-1");
            expect(calls.some((c) => c.url === "/api/resources/cloud/confirm")).toBe(false);

            calls.length = 0;
            dedupMode = false;
            const putRes = await uploadResourceFile(new Blob([new Uint8Array([9, 8, 7, 6, 5])], { type: "image/png" }), "image", {
                fileName: "b.png",
            });
            expect(putRes.id).toBe("res-put-2");
            const cosPut = calls.find((c) => c.url === "/cos/upload/res-put-2");
            expect(cosPut?.method).toBe("PUT");
            expect(cosPut?.hasCookieHeader).toBe(false);
            expect(calls.some((c) => c.url === "/api/resources/cloud/confirm")).toBe(true);
        } finally {
            configureApiRuntime("/api");
            globalThis.XMLHttpRequest = originalXHR;
            uploadServer.stop(true);
        }
    });

    test("uploadResourceFile in Web mode retries transient 503 PUT drops and downloadBrowserMediaSafely uses ?download=1", async () => {
        enableWebMode();
        const originalXHR = globalThis.XMLHttpRequest;
        const originalDoc = globalThis.document;
        let putAttempts = 0;

        const retryServer = Bun.serve({
            port: 0,
            async fetch(req) {
                const url = new URL(req.url);
                if (url.pathname === "/api/resources/cloud/presign-upload") {
                    return Response.json({
                        code: 0,
                        data: {
                            exists: false,
                            uploadUrl: `${retryServer.url.origin}/cos/upload/res-retry`,
                            method: "PUT",
                            headers: { "Content-Type": "audio/mpeg" },
                            resource: { id: "res-retry", userId: "u1", kind: "audio", status: "pending", provider: "cloud_space", endpoint: "", bucket: "", objectKey: "k-r", publicUrl: "/api/resources/res-retry/file", mimeType: "audio/mpeg", size: 4, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
                        },
                    });
                }
                if (url.pathname === "/cos/upload/res-retry" && req.method === "PUT") {
                    putAttempts += 1;
                    if (putAttempts === 1) return new Response("unavailable", { status: 503 });
                    return new Response("", { status: 200 });
                }
                if (url.pathname === "/api/resources/cloud/confirm") {
                    return Response.json({
                        code: 0,
                        data: { resource: { id: "res-retry", userId: "u1", kind: "audio", status: "ready", provider: "cloud_space", endpoint: "", bucket: "", objectKey: "k-r", publicUrl: "/api/resources/res-retry/file", mimeType: "audio/mpeg", size: 4, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" } },
                    });
                }
                return new Response("unexpected", { status: 500 });
            },
        });

        try {
            (globalThis as Record<string, unknown>).XMLHttpRequest = undefined;
            configureApiRuntime(`${retryServer.url.origin}/api`);
            const saved = await uploadResourceFile(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/mpeg" }), "audio", { fileName: "track.mp3" });
            expect(saved.id).toBe("res-retry");
            expect(putAttempts).toBe(2);

            const clicks: Array<{ href: string; download: string }> = [];
            (globalThis as Record<string, unknown>).document = {
                body: { appendChild: () => {} },
                createElement: () => {
                    const anchor = {
                        href: "",
                        download: "",
                        rel: "",
                        style: { display: "" },
                        click: () => clicks.push({ href: anchor.href, download: anchor.download }),
                        remove: () => {},
                    };
                    return anchor;
                },
            };
            const dlStatus = await downloadBrowserMediaSafely({ fileName: "export.mp4", resourceId: "res-vid-9" });
            expect(dlStatus).toBe("saved");
            expect(clicks).toEqual([{ href: `${retryServer.url.origin}/api/resources/res-vid-9/file?download=1`, download: "export.mp4" }]);
        } finally {
            configureApiRuntime("/api");
            globalThis.XMLHttpRequest = originalXHR;
            globalThis.document = originalDoc;
            retryServer.stop(true);
        }
    });

    test("getResourceBlob in Web mode avoids custom trace headers and credentials on COS 307 redirects", async () => {
        enableWebMode();
        const originalFetch = globalThis.fetch;
        const seenRequests: Array<{ url: string; credentials: RequestCredentials | undefined; headers: Record<string, string> }> = [];
        try {
            configureApiRuntime("https://web.beeftv.cn/api");
            (globalThis as Record<string, unknown>).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = String(input);
                const hdrs: Record<string, string> = {};
                new Headers(init?.headers).forEach((v, k) => {
                    hdrs[k.toLowerCase()] = v;
                });
                seenRequests.push({ url, credentials: init?.credentials, headers: hdrs });
                return new Response(new Uint8Array([9, 8, 7, 6]), {
                    status: 200,
                    headers: { "Content-Type": "audio/mpeg", ETag: '"etag-1"' },
                });
            };
            const blob = await getResourceBlob(resourceStorageKey("res-1"));
            expect(blob).not.toBeNull();
            expect(await blob!.bytes()).toEqual(new Uint8Array([9, 8, 7, 6]));
            expect(seenRequests.length).toBe(1);
            expect(seenRequests[0].url).toBe("https://web.beeftv.cn/api/resources/res-1/file");
            expect(seenRequests[0].credentials).toBe("same-origin");
            expect(seenRequests[0].headers["traceparent"]).toBeUndefined();
            expect(seenRequests[0].headers["x-canvas-trace-id"]).toBeUndefined();
            expect(seenRequests[0].headers["x-canvas-request-id"]).toBeUndefined();
        } finally {
            configureApiRuntime("/api");
            globalThis.fetch = originalFetch;
        }
    });
});
