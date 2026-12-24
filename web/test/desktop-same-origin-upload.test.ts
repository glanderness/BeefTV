import { afterEach, expect, test } from "bun:test";
import axios, { type AxiosRequestConfig } from "axios";

import { createChannelTransport } from "@/services/api/channel-transport";
import { uploadPlugin } from "@/services/api/plugins";
import { apiClient } from "@/services/api/request";
import { uploadResourceFile } from "@/services/api/resources";
import { installSkillUpload } from "@/services/api/skills";
import {
    configureDesktopRuntime,
    configureSameOriginDesktopFallback,
    resetDesktopBootSnapshot,
} from "@/services/desktop-runtime";
import {
    bytesToBase64,
    DESKTOP_BODY_ENCODING_HEADER,
} from "@/services/desktop-same-origin-body";

const originalApiAdapter = apiClient.defaults.adapter;
const originalAxiosAdapter = axios.defaults.adapter;
const originalWindow = globalThis.window;
const originalLocation = globalThis.location;

function setMockWindowLocation(loc: { protocol: string; hostname: string; host: string; origin: string }) {
    Object.assign(globalThis, {
        location: loc,
        window: {
            location: loc,
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            dispatchEvent: () => true,
        },
    });
}

function makeBinaryJpegBytes(size: number): Uint8Array {
    const data = new Uint8Array(size);
    data.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
    for (let i = 12; i < size - 2; i += 1) {
        data[i] = i % 256;
    }
    data[size - 2] = 0xff;
    data[size - 1] = 0xd9;
    return data;
}

function headerValue(headers: AxiosRequestConfig["headers"], name: string): string | undefined {
    if (!headers || typeof headers !== "object") return undefined;
    const bag = headers as { get?: (key: string) => unknown } & Record<string, unknown>;
    if (typeof bag.get === "function") {
        const v = bag.get(name);
        if (v !== undefined && v !== null) return String(v);
    }
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(bag)) {
        if (k.toLowerCase() === lower && v !== undefined && v !== null) return String(v);
    }
    return undefined;
}

function envelope(data: unknown, config: AxiosRequestConfig) {
    return {
        data: { code: 0, msg: "ok", data },
        status: 200,
        statusText: "OK",
        headers: {},
        config: config as never,
    };
}

function expectPureAscii(value: unknown): string {
    expect(typeof value).toBe("string");
    const str = value as string;
    expect(/^[\x20-\x7e]*$/.test(str)).toBe(true);
    return str;
}

afterEach(() => {
    resetDesktopBootSnapshot();
    apiClient.defaults.adapter = originalApiAdapter;
    axios.defaults.adapter = originalAxiosAdapter;
    globalThis.window = originalWindow;
    globalThis.location = originalLocation;
});

test("bytesToBase64 round-trips >100KB binary payload across multiple chunks", () => {
    const payload = makeBinaryJpegBytes(110_003); // spans 4 x 30,720-byte slices, not divisible by 3
    const encoded = bytesToBase64(payload);
    expectPureAscii(encoded);
    const decoded = Buffer.from(encoded, "base64");
    expect(decoded.length).toBe(payload.length);
    expect(Buffer.compare(decoded, Buffer.from(payload))).toBe(0);
});

test("same-origin fallback uploads resources via base64-encoded chunked sessions", async () => {
    setMockWindowLocation({
        protocol: "http:",
        hostname: "wails.localhost",
        host: "wails.localhost",
        origin: "http://wails.localhost",
    });
    configureSameOriginDesktopFallback();

    const jpegBytes = makeBinaryJpegBytes(64 * 1024);
    const file = new File([jpegBytes], "sample.jpg", { type: "image/jpeg" });
    const calls: Array<{ method: string; url: string; config: AxiosRequestConfig }> = [];

    apiClient.defaults.adapter = async (config) => {
        const method = String(config.method || "").toLowerCase();
        const url = String(config.url || "");
        calls.push({ method, url, config });
        if (method === "post" && url === "/resources/uploads") {
            return envelope({ uploadId: "sess-1", chunkSize: 8 << 20, chunkCount: 1, received: [] }, config);
        }
        if (method === "put" && url === "/resources/uploads/sess-1/chunks/0") {
            return envelope({ index: 0 }, config);
        }
        if (method === "post" && url === "/resources/uploads/sess-1/complete") {
            return envelope(
                { resource: { id: "res-1", kind: "image", status: "ready", size: jpegBytes.length, mimeType: "image/jpeg" } },
                config,
            );
        }
        throw new Error(`unexpected request: ${method} ${url}`);
    };

    const resource = await uploadResourceFile(file, "image", { silent: true, width: 1080, height: 1920 });
    expect(resource.id).toBe("res-1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        "post /resources/uploads",
        "put /resources/uploads/sess-1/chunks/0",
        "post /resources/uploads/sess-1/complete",
    ]);

    const chunkCall = calls[1]!;
    expect(headerValue(chunkCall.config.headers, DESKTOP_BODY_ENCODING_HEADER)).toBe("base64");
    expect(headerValue(chunkCall.config.headers, "Content-Type")).toBe("application/octet-stream");
    const encodedBody = expectPureAscii(chunkCall.config.data);
    const decoded = Buffer.from(encodedBody, "base64");
    expect(Buffer.compare(decoded, Buffer.from(jpegBytes))).toBe(0);
});

test("same-origin fallback encodes plugin and skill FormData uploads to base64", async () => {
    setMockWindowLocation({
        protocol: "http:",
        hostname: "wails.localhost",
        host: "wails.localhost",
        origin: "http://wails.localhost",
    });
    configureSameOriginDesktopFallback();

    const pluginBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]);
    const skillBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x11, 0x22, 0x33, 0xff, 0xfe]);
    const captured = new Map<string, AxiosRequestConfig>();

    apiClient.defaults.adapter = async (config) => {
        captured.set(String(config.url), config);
        if (config.url === "/plugins") {
            return envelope({ plugin: { id: "demo-plugin" } }, config);
        }
        if (config.url === "/skills/install") {
            return envelope({ skill: { id: "demo-skill" } }, config);
        }
        throw new Error(`unexpected request: ${config.url}`);
    };

    await uploadPlugin(new File([pluginBytes], "demo.tgz", { type: "application/gzip" }));
    await installSkillUpload({
        file: new File([skillBytes], "skill.zip", { type: "application/zip" }),
        sourceType: "zip",
        name: "测试技能",
        isPrivate: true,
    });

    const pluginReq = captured.get("/plugins")!;
    expect(headerValue(pluginReq.headers, DESKTOP_BODY_ENCODING_HEADER)).toBe("base64");
    expect(headerValue(pluginReq.headers, "Content-Type") || "").toStartWith("multipart/form-data; boundary=");
    const decodedPlugin = Buffer.from(expectPureAscii(pluginReq.data), "base64");
    expect(decodedPlugin.includes(Buffer.from("demo.tgz"))).toBe(true);
    expect(decodedPlugin.includes(Buffer.from(pluginBytes))).toBe(true);

    const skillReq = captured.get("/skills/install")!;
    expect(headerValue(skillReq.headers, DESKTOP_BODY_ENCODING_HEADER)).toBe("base64");
    expect(headerValue(skillReq.headers, "Content-Type") || "").toStartWith("multipart/form-data; boundary=");
    const decodedSkill = Buffer.from(expectPureAscii(skillReq.data), "base64");
    expect(decodedSkill.includes(Buffer.from("skill.zip"))).toBe(true);
    expect(decodedSkill.includes(Buffer.from("测试技能"))).toBe(true);
    expect(decodedSkill.includes(Buffer.from(skillBytes))).toBe(true);
});

test("same-origin fallback encodes /api/ai/custom postForm but leaves direct external URLs raw", async () => {
    const fileBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const captured: AxiosRequestConfig[] = [];
    axios.defaults.adapter = async (config) => {
        captured.push(config);
        return {
            data: { ok: true },
            status: 200,
            statusText: "OK",
            headers: {},
            config: config as never,
        };
    };

    // Case 1: http://wails.localhost routes custom channel through /api/ai/custom -> base64 encoded
    setMockWindowLocation({
        protocol: "http:",
        hostname: "wails.localhost",
        host: "wails.localhost",
        origin: "http://wails.localhost",
    });
    configureSameOriginDesktopFallback();
    const relayTransport = createChannelTransport({
        baseUrl: "https://api.example.com/v1",
        apiKey: "test-key",
        apiFormat: "openai",
    });
    const relayForm = new FormData();
    relayForm.append("file", new File([fileBytes], "ref.png", { type: "image/png" }));
    await relayTransport.postForm("https://api.example.com/v1/images/edits", relayForm);

    expect(captured[0]!.url).toBe("/api/ai/custom");
    expect(headerValue(captured[0]!.headers, DESKTOP_BODY_ENCODING_HEADER)).toBe("base64");
    expect(headerValue(captured[0]!.headers, "Content-Type") || "").toStartWith("multipart/form-data; boundary=");
    const decodedRelay = Buffer.from(expectPureAscii(captured[0]!.data), "base64");
    expect(decodedRelay.includes(Buffer.from(fileBytes))).toBe(true);

    // Case 2: wails: protocol sends directly to external https:// -> MUST NOT base64-encode
    setMockWindowLocation({
        protocol: "wails:",
        hostname: "wails.localhost",
        host: "wails.localhost",
        origin: "wails://wails.localhost",
    });
    configureSameOriginDesktopFallback();
    const directTransport = createChannelTransport({
        baseUrl: "https://api.example.com/v1",
        apiKey: "test-key",
        apiFormat: "openai",
    });
    const directForm = new FormData();
    directForm.append("file", new File([fileBytes], "ref.png", { type: "image/png" }));
    await directTransport.postForm("https://api.example.com/v1/images/edits", directForm);

    expect(captured[1]!.url).toBe("https://api.example.com/v1/images/edits");
    expect(headerValue(captured[1]!.headers, DESKTOP_BODY_ENCODING_HEADER)).toBeUndefined();
    expect(captured[1]!.data).toBeInstanceOf(FormData);
});

test("loopback mode keeps direct multipart FormData uploads without base64 encoding", async () => {
    setMockWindowLocation({
        protocol: "http:",
        hostname: "wails.localhost",
        host: "wails.localhost",
        origin: "http://wails.localhost",
    });
    configureDesktopRuntime({
        baseURL: "http://127.0.0.1:43129/api",
        launchToken: "desktop-token",
    });

    const jpegBytes = makeBinaryJpegBytes(64 * 1024);
    const seen: AxiosRequestConfig[] = [];
    apiClient.defaults.adapter = async (config) => {
        seen.push(config);
        if (config.url === "/resources") {
            return envelope({ resource: { id: "res-loopback", kind: "image", status: "ready", size: jpegBytes.length } }, config);
        }
        if (config.url === "/plugins") {
            return envelope({ plugin: { id: "plugin-loopback" } }, config);
        }
        if (config.url === "/skills/install") {
            return envelope({ skill: { id: "skill-loopback" } }, config);
        }
        throw new Error(`unexpected request: ${config.url}`);
    };

    await uploadResourceFile(new File([jpegBytes], "sample.jpg", { type: "image/jpeg" }), "image", { silent: true });
    await uploadPlugin(new File([new Uint8Array([1, 2, 3])], "demo.tgz", { type: "application/gzip" }));
    await installSkillUpload({ file: new File([new Uint8Array([4, 5, 6])], "skill.zip", { type: "application/zip" }), sourceType: "zip" });

    expect(seen.map((c) => c.url)).toEqual(["/resources", "/plugins", "/skills/install"]);
    for (const req of seen) {
        expect(headerValue(req.headers, DESKTOP_BODY_ENCODING_HEADER)).toBeUndefined();
        expect(req.data).toBeInstanceOf(FormData);
    }
});
