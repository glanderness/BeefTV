import { afterEach, describe, expect, test } from "bun:test";

import { assetPickerItemsToInsertPayloads } from "@/components/canvas/asset-picker-modal";
import type { AssetLibraryPickerItem } from "@/components/assets/asset-library-picker-modal";
import {
    localMountPickerItemId,
    localMountSourceKey,
    materializeLocalMountPickerItems,
    parseLocalMountSourceId,
} from "@/hooks/use-local-mount-picker";
import {
    clearLocalMountMediaTicketCache,
    formatLocalMountBytes,
    listLocalMountItems,
    listLocalMounts,
    localMountItemDirectAssetUrl,
    materializeLocalMountItem,
    materializedLocalMountToAsset,
    materializedLocalMountToInsertPayload,
    resolveLocalMountMediaStream,
    type LocalMountItem,
    type LocalMountMaterializeResult,
} from "@/services/api/local-mounts";
import { apiClient, configureApiRuntime } from "@/services/api/request";
import { chooseLocalMountDirectory, hasLocalMountDirectoryPicker } from "@/services/desktop-runtime";
import { setDirectMediaAssetsEnabled } from "@/services/media-asset-url";
import { resetDesktopBootSnapshot, updateDesktopBootSnapshot } from "@/services/workspace-startup-state";

const originalAdapter = apiClient.defaults.adapter;

afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
    clearLocalMountMediaTicketCache();
    setDirectMediaAssetsEnabled(null);
    resetDesktopBootSnapshot();
    configureApiRuntime("/api");
});

describe("local mounts API and streaming", () => {
    test("fetches mounts and paginated items with SQL query params", async () => {
        let capturedItemsParams: Record<string, unknown> | undefined;
        apiClient.defaults.adapter = async (config) => {
            if (config.url === "/local-mounts") {
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: {
                            mounts: [
                                {
                                    id: "mnt-1",
                                    name: "NAS Footage",
                                    rootPath: "/mnt/nas/footage",
                                    online: true,
                                    scanning: false,
                                    itemCount: 42,
                                    createdAt: "2026-01-01T00:00:00Z",
                                    updatedAt: "2026-01-01T00:00:00Z",
                                },
                            ],
                            desktopPickerEnabled: true,
                            serverAllowlistEnabled: false,
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }
            if (config.url === "/local-mounts/mnt-1/items") {
                capturedItemsParams = config.params as Record<string, unknown>;
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: {
                            mount: {
                                id: "mnt-1",
                                name: "NAS Footage",
                                rootPath: "/mnt/nas/footage",
                                online: true,
                                scanning: false,
                                itemCount: 42,
                                createdAt: "2026-01-01T00:00:00Z",
                                updatedAt: "2026-01-01T00:00:00Z",
                            },
                            items: [],
                            total: 0,
                            page: 2,
                            pageSize: 24,
                            hasMore: false,
                            kindCounts: { image: 10, video: 32 },
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }
            throw new Error(`unexpected URL: ${config.url}`);
        };

        const listed = await listLocalMounts();
        expect(listed.mounts).toHaveLength(1);
        expect(listed.desktopPickerEnabled).toBe(true);

        const page = await listLocalMountItems("mnt-1", {
            page: 2,
            pageSize: 24,
            folder: "shots/day1",
            kind: "video",
            query: "hero",
            sort: "size_desc",
        });
        expect(page.kindCounts.video).toBe(32);
        expect(capturedItemsParams).toEqual({
            page: 2,
            pageSize: 24,
            folder: "shots/day1",
            kind: "video",
            query: "hero",
            sort: "size_desc",
        });
    });

    test("resolves loopback media ticket with TTL caching and falls back to same-origin asset route", async () => {
        configureApiRuntime("http://127.0.0.1:41234/api", "desktop-token");
        let ticketRequests = 0;
        apiClient.defaults.adapter = async (config) => {
            if (config.url === "/local-mounts/mnt-1/items/vid-99/media-ticket") {
                ticketRequests += 1;
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: {
                            ticket: `lm-tok-${ticketRequests}`,
                            path: `/media/lm-tok-${ticketRequests}/clip.mp4`,
                            expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
                            mimeType: "video/mp4",
                            size: 12_345_678,
                            variant: "original",
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }
            throw new Error(`unexpected URL: ${config.url}`);
        };

        const item = { id: "vid-99", mtimeNs: 1700000000000 };
        const first = await resolveLocalMountMediaStream("mnt-1", item);
        const second = await resolveLocalMountMediaStream("mnt-1", item);
        expect(first.mode).toBe("loopback-ticket");
        expect(first.url).toBe("http://127.0.0.1:41234/media/lm-tok-1/clip.mp4");
        expect(second.url).toBe(first.url);
        expect(ticketRequests).toBe(1);

        // When loopback is unavailable inside the desktop shell, fall back to same-origin clamped Range.
        setDirectMediaAssetsEnabled(true);
        updateDesktopBootSnapshot({ transportMode: "same-origin-fallback" });
        const fallback = await resolveLocalMountMediaStream("mnt-1", item);
        expect(fallback.mode).toBe("same-origin-fallback");
        expect(fallback.url).toBe(localMountItemDirectAssetUrl("mnt-1", item, "original"));
    });

    test("converts materialized media items into canonical resource:<id> assets and insert payloads", () => {
        const videoResult: LocalMountMaterializeResult = {
            resourceId: "res-vid-1",
            storageKey: "resource:res-vid-1",
            assetId: "lm-res-vid-1",
            url: "/api/resources/res-vid-1/file",
            kind: "video",
            mimeType: "video/mp4",
            title: "shot_01",
            width: 1920,
            height: 1080,
            durationMs: 4200,
            size: 8_388_608,
            deduplicated: false,
        };
        const asset = materializedLocalMountToAsset(videoResult);
        expect(asset.kind).toBe("video");
        expect(asset.status).toBe("confirmed");
        expect(asset.data.storageKey).toBe("resource:res-vid-1");

        const payload = materializedLocalMountToInsertPayload(videoResult);
        expect(payload).toEqual({
            kind: "video",
            url: "/api/resources/res-vid-1/file",
            storageKey: "resource:res-vid-1",
            title: "shot_01",
            width: 1920,
            height: 1080,
            durationMs: 4200,
            hasAudio: undefined,
            bytes: 8_388_608,
            mimeType: "video/mp4",
            assetId: "lm-res-vid-1",
        });

        expect(formatLocalMountBytes(0)).toBe("0 B");
        expect(formatLocalMountBytes(1536)).toBe("1.5 KB");
        expect(formatLocalMountBytes(12 * 1024 * 1024)).toBe("12 MB");
    });
});

describe("local mount picker materialization and desktop bridge", () => {
    test("lazily materializes selected local-mount picker items into insertable canvas payloads", async () => {
        const calls: Array<{ url: string; addToLibrary: boolean }> = [];
        apiClient.defaults.adapter = async (config) => {
            if (config.url === "/local-mounts/mnt-nas/items/img-42/materialize") {
                const body = JSON.parse(String(config.data || "{}"));
                calls.push({ url: config.url, addToLibrary: Boolean(body.addToLibrary) });
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: {
                            resourceId: "res-42",
                            storageKey: "resource:res-42",
                            url: "/api/resources/res-42/file",
                            kind: "image",
                            mimeType: "image/png",
                            title: "hero_frame",
                            width: 1280,
                            height: 720,
                            size: 204800,
                            deduplicated: true,
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }
            throw new Error(`unexpected URL: ${config.url}`);
        };

        const rawItem: LocalMountItem = {
            id: "img-42",
            mountId: "mnt-nas",
            relPath: "scenes/hero_frame.png",
            relDir: "scenes",
            name: "hero_frame.png",
            ext: ".png",
            kind: "image",
            mimeType: "image/png",
            sizeBytes: 204800,
            mtimeNs: 1700000000123,
        };
        const pickerId = localMountPickerItemId("mnt-nas", rawItem.id);
        const selected: AssetLibraryPickerItem[] = [
            {
                id: pickerId,
                title: rawItem.name,
                category: localMountSourceKey("mnt-nas"),
                kindLabel: "图片",
                mediaKind: "image",
                localMount: { mountId: "mnt-nas", mountName: "NAS", item: rawItem },
            },
        ];

        expect(parseLocalMountSourceId(localMountSourceKey("mnt-nas"))).toBe("mnt-nas");
        expect(parseLocalMountSourceId("external:eagle")).toBe("");

        const resolved = await materializeLocalMountPickerItems(selected);
        expect(calls).toEqual([{ url: "/local-mounts/mnt-nas/items/img-42/materialize", addToLibrary: false }]);
        expect(resolved[0].id).toBe(pickerId);
        expect(resolved[0].asset?.kind).toBe("image");

        const payloads = assetPickerItemsToInsertPayloads([pickerId], resolved);
        expect(payloads).toEqual([
            {
                kind: "image",
                dataUrl: "/api/resources/res-42/file",
                storageKey: "resource:res-42",
                title: "hero_frame",
                width: 1280,
                height: 720,
                bytes: 204800,
                mimeType: "image/png",
                assetId: "lm-res-42",
            },
        ]);

        // Direct API call with addToLibrary: true forwards flag cleanly.
        await materializeLocalMountItem("mnt-nas", "img-42", { addToLibrary: true });
        expect(calls[1]).toEqual({ url: "/local-mounts/mnt-nas/items/img-42/materialize", addToLibrary: true });
    });

    test("reads opaque dirToken from Wails desktop picker binding when available", async () => {
        const originalWindow = globalThis.window;
        Object.assign(globalThis, {
            window: {
                go: {
                    main: {
                        DesktopApp: {
                            ChooseLocalMountDirectory: async () => "  lm-tok-xyz  ",
                        },
                    },
                },
            },
        });
        try {
            expect(hasLocalMountDirectoryPicker()).toBe(true);
            expect(await chooseLocalMountDirectory()).toBe("lm-tok-xyz");
        } finally {
            Object.assign(globalThis, { window: originalWindow });
        }

        expect(hasLocalMountDirectoryPicker()).toBe(false);
        expect(await chooseLocalMountDirectory()).toBe("");
    });
});
