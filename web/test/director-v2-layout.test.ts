import { describe, expect, it } from "bun:test";

import {
    computeDirectorExportLayout,
    createNodeAtTopLeft,
    DIRECTOR_DRAFT_NODE_SIZE,
    DIRECTOR_LAYOUT_GAP_X,
    DIRECTOR_NODE_SIZE,
    DIRECTOR_REF_NODE_SIZE,
    DIRECTOR_REF_ROW_STEP_Y,
    DIRECTOR_VIDEO_OFFSET_Y,
} from "../src/pages/canvas/use-canvas-director";
import { CanvasNodeType } from "../src/types/canvas";

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe("director canvas node layout", () => {
    it("places top-left nodes exactly at requested coordinates without center offset", () => {
        const ref = createNodeAtTopLeft(CanvasNodeType.Image, { x: 500, y: 120 }, DIRECTOR_REF_NODE_SIZE);
        expect(ref.position).toEqual({ x: 500, y: 120 });
        expect(ref.width).toBe(DIRECTOR_REF_NODE_SIZE.width);
        expect(ref.height).toBe(DIRECTOR_REF_NODE_SIZE.height);

        const hero = createNodeAtTopLeft(CanvasNodeType.Image, { x: 900, y: 120 });
        expect(hero.position).toEqual({ x: 900, y: 120 });
        expect(hero.width).toBeGreaterThanOrEqual(720);
    });

    it("lays out exported 3D references, hero frame, and final video with zero overlap", () => {
        const director = { position: { x: 120, y: 80 }, ...DIRECTOR_NODE_SIZE };
        const hero = createNodeAtTopLeft(CanvasNodeType.Image, { x: 0, y: 0 }, DIRECTOR_DRAFT_NODE_SIZE);
        const video = createNodeAtTopLeft(CanvasNodeType.Video, { x: 0, y: 0 }, DIRECTOR_DRAFT_NODE_SIZE);
        const layout = computeDirectorExportLayout(director, true, hero.width, true);

        const ref1 = createNodeAtTopLeft(CanvasNodeType.Image, { x: layout.refColumnX, y: layout.baseY }, DIRECTOR_REF_NODE_SIZE);
        const ref2 = createNodeAtTopLeft(
            CanvasNodeType.Image,
            { x: layout.refColumnX, y: layout.baseY + DIRECTOR_REF_ROW_STEP_Y },
            DIRECTOR_REF_NODE_SIZE,
        );
        const ref3 = createNodeAtTopLeft(
            CanvasNodeType.Video,
            { x: layout.refColumnX, y: layout.baseY + DIRECTOR_REF_ROW_STEP_Y * 2 },
            DIRECTOR_REF_NODE_SIZE,
        );
        hero.position = { x: layout.heroX, y: layout.baseY };
        video.position = { x: layout.videoX, y: layout.videoY };

        const boxes: Box[] = [
            { ...director.position, width: director.width, height: director.height },
            { ...ref1.position, width: ref1.width, height: ref1.height },
            { ...ref2.position, width: ref2.width, height: ref2.height },
            { ...ref3.position, width: ref3.width, height: ref3.height },
            { ...hero.position, width: hero.width, height: hero.height },
            { ...video.position, width: video.width, height: video.height },
        ];

        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                expect(overlaps(boxes[i], boxes[j])).toBe(false);
            }
        }
        expect(ref1.position.x - (director.position.x + director.width)).toBe(DIRECTOR_LAYOUT_GAP_X);
        expect(hero.position.x - (ref1.position.x + ref1.width)).toBe(DIRECTOR_LAYOUT_GAP_X);
        expect(video.position.x - (hero.position.x + hero.width)).toBe(DIRECTOR_LAYOUT_GAP_X);
        expect(ref2.position.y - (ref1.position.y + ref1.height)).toBeGreaterThanOrEqual(48);
        expect(video.position.y).toBe(layout.baseY + DIRECTOR_VIDEO_OFFSET_Y);
        // Verify clay -> finalVideo Bezier midpoint passes cleanly below heroFrame
        const clayCenterY = ref3.position.y + ref3.height / 2;
        const videoCenterY = video.position.y + video.height / 2;
        expect((clayCenterY + videoCenterY) / 2).toBeGreaterThan(hero.position.y + hero.height);
    });

    it("keeps hero and video spaced apart when no 3D reference column exists", () => {
        const director = { position: { x: 0, y: 0 }, ...DIRECTOR_NODE_SIZE };
        const hero = createNodeAtTopLeft(CanvasNodeType.Image, { x: 0, y: 0 });
        const layout = computeDirectorExportLayout(director, false, hero.width);
        expect(layout.heroX).toBe(director.position.x + director.width + DIRECTOR_LAYOUT_GAP_X);
        expect(layout.videoX).toBe(layout.heroX + hero.width + DIRECTOR_LAYOUT_GAP_X);
    });
});
