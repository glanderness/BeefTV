import { isWebWorkspaceMode } from "@/services/workspace-mode";

const WEB_MEDIA_CACHE_NAME = "beeftv-web-media-v1";
const WEB_MEDIA_CACHE_ORIGIN = "https://web-media.beeftv.local/";
const MAX_WEB_MEDIA_CACHE_ENTRIES = 80;
const MAX_WEB_MEDIA_CACHE_BLOB_BYTES = 32 * 1024 * 1024;

function canUseCacheStorage(): boolean {
    return isWebWorkspaceMode() && typeof caches !== "undefined" && typeof caches.open === "function";
}

function cacheRequestUrl(cacheKey: string): string {
    return `${WEB_MEDIA_CACHE_ORIGIN}${encodeURIComponent(cacheKey)}`;
}

export async function getWebMediaCachedBlob(cacheKey: string): Promise<Blob | null> {
    if (!canUseCacheStorage() || !cacheKey) return null;
    try {
        const cache = await caches.open(WEB_MEDIA_CACHE_NAME);
        const match = await cache.match(cacheRequestUrl(cacheKey));
        if (!match) return null;
        return await match.blob();
    } catch {
        return null;
    }
}

export async function putWebMediaCacheBlob(cacheKey: string, blob: Blob): Promise<void> {
    if (!canUseCacheStorage() || !cacheKey) return;
    if (!blob || blob.size <= 0 || blob.size > MAX_WEB_MEDIA_CACHE_BLOB_BYTES) return;
    try {
        const cache = await caches.open(WEB_MEDIA_CACHE_NAME);
        const existingKeys = await cache.keys();
        const overflow = existingKeys.length - (MAX_WEB_MEDIA_CACHE_ENTRIES - 1);
        for (let i = 0; i < overflow; i += 1) {
            await cache.delete(existingKeys[i]);
        }
        const headers = new Headers();
        if (blob.type) {
            headers.set("Content-Type", blob.type);
        }
        headers.set("Content-Length", String(blob.size));
        await cache.put(cacheRequestUrl(cacheKey), new Response(blob, { headers }));
    } catch {
        // Ignore quota exceeded or private-browsing cache errors.
    }
}

export async function clearWebMediaCache(): Promise<void> {
    if (typeof caches === "undefined" || typeof caches.delete !== "function") return;
    try {
        await caches.delete(WEB_MEDIA_CACHE_NAME);
    } catch {
        // Ignore cache teardown errors.
    }
}
