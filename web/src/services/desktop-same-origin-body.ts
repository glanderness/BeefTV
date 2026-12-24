import { getDesktopBootSnapshot } from "@/services/workspace-startup-state";

export const DESKTOP_BODY_ENCODING_HEADER = "X-Beeftv-Body-Encoding";

const BASE64_CHUNK_BYTES = 30_720; // Multiple of 3 so intermediate chunks never emit "=" padding.
const DEFAULT_FALLBACK_ORIGIN = "http://wails.localhost";

export function isSameOriginDesktopFallback(): boolean {
    return getDesktopBootSnapshot().transportMode === "same-origin-fallback";
}

function currentWindowOrigin(): string {
    if (typeof location !== "undefined" && location.origin && location.origin !== "null") {
        return location.origin;
    }
    return DEFAULT_FALLBACK_ORIGIN;
}

function isAbsoluteUrl(value: string): boolean {
    return /^([a-z][a-z\d+\-.]*:)?\/\//i.test(value);
}

export function isSameOriginApiTarget(url?: string, baseURL?: string): boolean {
    const rawUrl = (url ?? "").trim();
    const rawBase = (baseURL ?? "").trim();
    if (!rawUrl && !rawBase) return false;
    const origin = currentWindowOrigin();
    let target: string;
    if (rawUrl && isAbsoluteUrl(rawUrl)) {
        target = rawUrl;
    } else if (rawBase) {
        target = rawUrl
            ? `${rawBase.replace(/\/+$/u, "")}/${rawUrl.replace(/^\/+/u, "")}`
            : rawBase;
    } else {
        target = rawUrl;
    }
    try {
        const parsed = new URL(target, origin);
        if (parsed.origin !== new URL(origin).origin) return false;
        return parsed.pathname === "/api" || parsed.pathname.startsWith("/api/");
    } catch {
        return false;
    }
}

export function bytesToBase64(bytes: Uint8Array): string {
    if (bytes.byteLength === 0) return "";
    const parts: string[] = [];
    for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
        const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.byteLength));
        let binary = "";
        for (let i = 0; i < slice.length; i += 1) {
            binary += String.fromCharCode(slice[i]!);
        }
        parts.push(btoa(binary));
    }
    return parts.join("");
}

export function isBinaryRequestPayload(data: unknown): data is FormData | Blob | ArrayBuffer | ArrayBufferView {
    if (typeof FormData !== "undefined" && data instanceof FormData) return true;
    if (typeof Blob !== "undefined" && data instanceof Blob) return true;
    if (data instanceof ArrayBuffer) return true;
    return ArrayBuffer.isView(data);
}

function normalizeHeaders(headers: unknown): { cleanHeaders: Record<string, unknown>; existingContentType?: string } {
    const cleanHeaders: Record<string, unknown> = {};
    let existingContentType: string | undefined;
    if (!headers) return { cleanHeaders };

    let entries: Array<[string, unknown]> = [];
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
        entries = Array.from(headers.entries());
    } else if (typeof headers === "object") {
        const maybeAxiosHeaders = headers as { toJSON?: unknown };
        const record =
            typeof maybeAxiosHeaders.toJSON === "function"
                ? (maybeAxiosHeaders.toJSON as () => Record<string, unknown>)()
                : (headers as Record<string, unknown>);
        if (record && typeof record === "object") {
            entries = Object.entries(record);
        }
    }

    const encodingKeyLower = DESKTOP_BODY_ENCODING_HEADER.toLowerCase();
    for (const [key, value] of entries) {
        if (value === undefined || value === null || value === false) continue;
        const lower = key.toLowerCase();
        if (lower === "content-type") {
            if (typeof value === "string" && value.trim()) {
                existingContentType = value.trim();
            }
            continue;
        }
        if (lower === encodingKeyLower) continue;
        cleanHeaders[key] = value;
    }
    return { cleanHeaders, existingContentType };
}

export function needsSameOriginBinaryEncoding(
    data: unknown,
    options?: { url?: string; baseURL?: string },
): boolean {
    return (
        isSameOriginDesktopFallback() &&
        isBinaryRequestPayload(data) &&
        isSameOriginApiTarget(options?.url, options?.baseURL)
    );
}

export async function encodeSameOriginBinaryPayload(
    data: unknown,
    headers: unknown,
    options?: { url?: string; baseURL?: string },
): Promise<{ data: unknown; headers: Record<string, unknown> | unknown; encoded: boolean }> {
    if (!needsSameOriginBinaryEncoding(data, options)) {
        return { data, headers, encoded: false };
    }

    const { cleanHeaders, existingContentType } = normalizeHeaders(headers);

    if (typeof FormData !== "undefined" && data instanceof FormData) {
        const serialized = new Request("http://wails.localhost/api", { method: "POST", body: data });
        const contentType = serialized.headers.get("content-type") || existingContentType || "multipart/form-data";
        const bytes = new Uint8Array(await serialized.arrayBuffer());
        return {
            data: bytesToBase64(bytes),
            headers: {
                ...cleanHeaders,
                "Content-Type": contentType,
                [DESKTOP_BODY_ENCODING_HEADER]: "base64",
            },
            encoded: true,
        };
    }

    if (typeof Blob !== "undefined" && data instanceof Blob) {
        const bytes = new Uint8Array(await data.arrayBuffer());
        const contentType = existingContentType || data.type || "application/octet-stream";
        return {
            data: bytesToBase64(bytes),
            headers: {
                ...cleanHeaders,
                "Content-Type": contentType,
                [DESKTOP_BODY_ENCODING_HEADER]: "base64",
            },
            encoded: true,
        };
    }

    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const bytes = ArrayBuffer.isView(data)
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data);
        const contentType = existingContentType || "application/octet-stream";
        return {
            data: bytesToBase64(bytes),
            headers: {
                ...cleanHeaders,
                "Content-Type": contentType,
                [DESKTOP_BODY_ENCODING_HEADER]: "base64",
            },
            encoded: true,
        };
    }

    return { data, headers, encoded: false };
}
