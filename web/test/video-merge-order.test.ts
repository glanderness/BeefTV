import { describe, expect, test } from "bun:test";

import { sortVideoNodesForMerge } from "../src/lib/canvas/video-merge-order";

function makeVideoNode(id: string, x: number, y: number, extra?: { width?: number; height?: number; shotIndex?: number }) {
    return {
        id,
        position: { x, y },
        width: extra?.width ?? 260,
        height: extra?.height ?? 180,
        metadata: extra?.shotIndex !== undefined ? { shotIndex: extra.shotIndex } : undefined,
    };
}

describe("sortVideoNodesForMerge", () => {
    test("keeps 11 horizontal videos left-to-right even with +/-20px vertical jitter and upward drag adjustment", () => {
        const yOffsets = [0, 8, -12, 15, -5, 19, -18, 6, -9, -20, 12];
        const nodes = Array.from({ length: 11 }, (_, idx) =>
            makeVideoNode(`clip-${idx + 1}`, idx * 300, 120 + yOffsets[idx]!),
        );
        // Shuffle input order as if selected in arbitrary order
        const shuffled = [nodes[9]!, nodes[0]!, nodes[10]!, nodes[4]!, nodes[2]!, nodes[7]!, nodes[1]!, nodes[6]!, nodes[3]!, nodes[8]!, nodes[5]!];
        expect(sortVideoNodesForMerge(shuffled).map((n) => n.id)).toEqual(nodes.map((n) => n.id));
    });

    test("ignores stale or missing shotIndex so visual canvas arrangement wins", () => {
        const nodes = [
            makeVideoNode("trimmed-first", 0, 100), // missing shotIndex
            makeVideoNode("shot-1", 300, 102, { shotIndex: 1 }),
            makeVideoNode("shot-2", 600, 99, { shotIndex: 2 }),
            makeVideoNode("shot-9b-moved-left", 900, 101, { shotIndex: 10 }),
            makeVideoNode("shot-9a-moved-right", 1200, 98, { shotIndex: 9 }),
        ];
        expect(sortVideoNodesForMerge([...nodes].reverse()).map((n) => n.id)).toEqual([
            "trimmed-first",
            "shot-1",
            "shot-2",
            "shot-9b-moved-left",
            "shot-9a-moved-right",
        ]);
    });

    test("sorts multi-row grids top-to-bottom per row and left-to-right within each row", () => {
        const row1 = [
            makeVideoNode("r1-c1", 100, 105),
            makeVideoNode("r1-c2", 420, 95),
            makeVideoNode("r1-c3", 740, 112),
        ];
        const row2 = [
            makeVideoNode("r2-c1", 100, 380),
            makeVideoNode("r2-c2", 420, 368),
            makeVideoNode("r2-c3", 740, 392),
        ];
        const input = [row2[2]!, row1[1]!, row2[0]!, row1[2]!, row1[0]!, row2[1]!];
        expect(sortVideoNodesForMerge(input).map((n) => n.id)).toEqual([
            "r1-c1",
            "r1-c2",
            "r1-c3",
            "r2-c1",
            "r2-c2",
            "r2-c3",
        ]);
    });
});
