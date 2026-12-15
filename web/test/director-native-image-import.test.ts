import { describe, expect, test } from "bun:test";

import {
    pickNativeDirectorImageAsFile,
    runNativeDirectorImageImport,
} from "../src/components/canvas/director/use-director-workbench-media";
import type { NewAsset } from "../src/stores/use-asset-store";

describe("director native image import", () => {
    test("cancelling the native image picker returns null without persisting any asset", async () => {
        let persistCalls = 0;
        let canvasHandoffCalls = 0;
        const result = await runNativeDirectorImageImport({
            importLocalImage: async () => ({ cancelled: true }),
            kind: "scene-reference",
            sceneId: "scene-1",
            signal: new AbortController().signal,
            isCurrent: () => true,
            onAddCanvasImage: async () => {
                canvasHandoffCalls += 1;
            },
            persistLibraryAssetFn: async () => {
                persistCalls += 1;
                return { assetId: "unexpected", created: true, confirmed: true };
            },
        });
        expect(result).toBeNull();
        expect(canvasHandoffCalls).toBe(0);
        expect(persistCalls).toBe(0);
    });

    test("importing a native panorama persists a canonical ImageAsset without creating a canvas image node", async () => {
        const persistedAssets: NewAsset[] = [];
        let canvasHandoffCalls = 0;
        const result = await runNativeDirectorImageImport({
            importLocalImage: async () => ({
                cancelled: false,
                resourceId: "res-pano-1",
                fileName: "skyline.png",
                mimeType: "image/png",
                size: 8192,
                width: 2048,
                height: 1024,
            }),
            kind: "panorama",
            signal: new AbortController().signal,
            isCurrent: () => true,
            onAddCanvasImage: async () => {
                canvasHandoffCalls += 1;
            },
            persistLibraryAssetFn: async (input) => {
                persistedAssets.push(input.asset);
                return { assetId: "asset-pano-1", created: true, confirmed: true };
            },
        });
        expect(canvasHandoffCalls).toBe(0);
        expect(result?.fileName).toBe("skyline.png");
        expect(result?.persist).toEqual({ assetId: "asset-pano-1", created: true, confirmed: true });
        expect(persistedAssets).toHaveLength(1);
        const asset = persistedAssets[0]!;
        expect(asset.kind).toBe("image");
        expect(asset.tags).toEqual(["全景图"]);
        if (asset.kind === "image") {
            expect(asset.data.storageKey).toBe("resource:res-pano-1");
            expect(asset.data.dataUrl).toBe("/api/resources/res-pano-1/file");
            expect(asset.data.width).toBe(2048);
            expect(asset.data.height).toBe(1024);
        }
    });

    test("importing a native scene reference hands off to canvas and persists with existingAssetId", async () => {
        const persistedInputs: Array<{ existingAssetId?: string; existingPersisted?: boolean; title: string }> = [];
        const result = await runNativeDirectorImageImport({
            importLocalImage: async () => ({
                cancelled: false,
                resourceId: "res-ref-2",
                fileName: "street_ref.jpg",
                mimeType: "image/jpeg",
                size: 4096,
                width: 1280,
                height: 720,
            }),
            kind: "scene-reference",
            sceneId: "scene-9",
            signal: new AbortController().signal,
            isCurrent: () => true,
            onAddCanvasImage: async () => ({ assetId: "asset-canvas-9", persisted: true }),
            persistLibraryAssetFn: async (input) => {
                persistedInputs.push({
                    existingAssetId: input.existingAssetId,
                    existingPersisted: input.existingPersisted,
                    title: input.asset.title,
                });
                return { assetId: "asset-canvas-9", created: false, confirmed: true };
            },
        });
        expect(result?.name).toBe("street_ref");
        expect(persistedInputs).toEqual([
            { existingAssetId: "asset-canvas-9", existingPersisted: true, title: "street_ref" },
        ]);
    });

    test("pickNativeDirectorImageAsFile returns null on cancel and constructs File on selection", async () => {
        expect(
            await pickNativeDirectorImageAsFile(async () => ({ cancelled: true })),
        ).toBeNull();

        const file = await pickNativeDirectorImageAsFile(
            async () => ({
                cancelled: false,
                resourceId: "res-ai-1",
                fileName: "prompt_ref.png",
                mimeType: "image/png",
                publicUrl: "/api/resources/res-ai-1/file",
            }),
            (async () => new Response(new Uint8Array([137, 80, 78, 71]), {
                status: 200,
                headers: { "Content-Type": "image/png" },
            })) as unknown as typeof fetch,
        );
        expect(file).not.toBeNull();
        expect(file!.name).toBe("prompt_ref.png");
        expect(file!.type).toBe("image/png");
        expect(file!.size).toBe(4);
    });
});
