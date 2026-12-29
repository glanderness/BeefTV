import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CanvasImageCropEditor, moveImageCrop, resizeImageCrop } from "../src/components/canvas/canvas-node-crop-dialog";
import { cropImageBlob } from "../src/lib/canvas/canvas-image-data";
import { canvasThemes } from "../src/lib/canvas-theme";

describe("CanvasImageCropEditor", () => {
    test("keeps moved and resized selections inside the image", () => {
        const moved = moveImageCrop({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, 0.5, -0.5);
        expect(moved.x).toBeCloseTo(0.2);
        expect({ ...moved, x: 0.2 }).toEqual({ x: 0.2, y: 0, width: 0.8, height: 0.8 });
        expect(resizeImageCrop({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, -0.5, -0.5, "nw")).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    });

    test("renders the image crop controls inline inside the original node with theme tokens", () => {
        const html = renderToStaticMarkup(<CanvasImageCropEditor imageUrl="data:image/png;base64,AAAA" imageDimensions={{ width: 1200, height: 800 }} onCancel={() => {}} onConfirm={() => {}} />);

        expect(html).toContain('data-image-crop-inline="true"');
        expect(html).toContain('aria-label="图片裁切选区"');
        expect(html).toContain('aria-label="取消裁切"');
        expect(html).toContain('aria-label="确认裁切"');
        expect(html).toContain("960 × 640");
        expect(html).toContain("whitespace-nowrap");
        expect(html).toContain(canvasThemes.dark.toolbar.panel);
        expect(html).toContain(canvasThemes.dark.accent.primary);
        expect(html).toContain(canvasThemes.dark.accent.onPrimary);
        expect(html).not.toContain("ant-modal");
        expect(html).not.toContain("fixed inset-0");
    });

    test("cropImageBlob rejects promptly on image load error instead of hanging", async () => {
        const prevImage = globalThis.Image;
        class FailingImage {
            width = 0;
            height = 0;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            onabort: (() => void) | null = null;
            set src(_value: string) {
                queueMicrotask(() => this.onerror?.());
            }
        }
        globalThis.Image = FailingImage as unknown as typeof Image;
        try {
            await expect(cropImageBlob("blob:broken", undefined, { mimeType: "image/jpeg" })).rejects.toThrow("图片加载失败");
        } finally {
            globalThis.Image = prevImage;
        }
    });

    test("cropImageBlob uses canvas.toBlob with smart MIME format selection", async () => {
        const prevImage = globalThis.Image;
        const prevDocument = globalThis.document;
        const calls: Array<{ mime: string; quality?: number }> = [];
        class LoadedImage {
            width = 4284;
            height = 2842;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            onabort: (() => void) | null = null;
            set src(_value: string) {
                queueMicrotask(() => this.onload?.());
            }
        }
        let fakePngSize = 2 * 1024 * 1024;
        const fakeCanvas = {
            width: 0,
            height: 0,
            getContext: () => ({ drawImage: () => {} }),
            toBlob: (cb: (blob: Blob | null) => void, mime = "image/png", quality?: number) => {
                calls.push({ mime, quality });
                const size = mime === "image/png" ? fakePngSize : 1024 * 1024;
                const blob = new Blob([new Uint8Array(Math.min(size, 16))], { type: mime });
                Object.defineProperty(blob, "size", { value: size });
                cb(blob);
            },
        };
        globalThis.Image = LoadedImage as unknown as typeof Image;
        globalThis.document = { createElement: () => fakeCanvas } as unknown as Document;
        try {
            const jpegBlob = await cropImageBlob("blob:photo", { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, { mimeType: "image/jpeg" });
            expect(jpegBlob.type).toBe("image/jpeg");
            expect(calls[calls.length - 1]).toEqual({ mime: "image/jpeg", quality: 0.95 });
            expect(fakeCanvas.width).toBe(3428);
            expect(fakeCanvas.height).toBe(2274);

            const smallPng = await cropImageBlob("blob:alpha", undefined, { mimeType: "image/png" });
            expect(smallPng.type).toBe("image/png");

            fakePngSize = 25 * 1024 * 1024;
            const bigPng = await cropImageBlob("blob:huge", undefined, { mimeType: "image/png" });
            expect(bigPng.type).toBe("image/webp");
        } finally {
            globalThis.Image = prevImage;
            globalThis.document = prevDocument;
        }
    });
});
