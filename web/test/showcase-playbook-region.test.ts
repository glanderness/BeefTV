import { describe, expect, test } from "bun:test";

import { collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
import { CREATE_SHOWCASE_CASES } from "@/pages/create/create-showcase-cases";
import { buildShowcasePlaybookRegionCanvas } from "@/pages/create/showcase-canvas-seed";
import { CanvasNodeType } from "@/types/canvas";

describe("buildShowcasePlaybookRegionCanvas", () => {
    test("builds a valid collapsible playbook region with runnable nodes for every showcase case", () => {
        for (const item of CREATE_SHOWCASE_CASES) {
            const { nodes, connections } = buildShowcasePlaybookRegionCanvas(item);
            const region = nodes.find((node) => node.type === CanvasNodeType.Frame);
            expect(region).toBeDefined();
            expect(region?.metadata?.workflowKind).toBe("playbook");
            expect(region?.metadata?.frame?.collapsed).toBe(false);

            const children = nodes.filter((node) => node.parentId === region?.id);
            expect(children.length).toBeGreaterThanOrEqual(2);
            expect(connections.length).toBeGreaterThanOrEqual(1);

            // Ensure every child fits cleanly inside region bounds (below header) and no two children overlap
            for (const child of children) {
                expect(child.position.x).toBeGreaterThanOrEqual(region!.position.x + 24);
                expect(child.position.y).toBeGreaterThanOrEqual(region!.position.y + 60);
                expect(child.position.x + child.width).toBeLessThanOrEqual(region!.position.x + region!.width - 24);
                expect(child.position.y + child.height).toBeLessThanOrEqual(region!.position.y + region!.height - 24);
            }
            for (let i = 0; i < children.length; i += 1) {
                for (let j = i + 1; j < children.length; j += 1) {
                    const a = children[i]!;
                    const b = children[j]!;
                    const separated =
                        a.position.x + a.width <= b.position.x
                        || b.position.x + b.width <= a.position.x
                        || a.position.y + a.height <= b.position.y
                        || b.position.y + b.height <= a.position.y;
                    expect(separated).toBe(true);
                }
            }

            const plan = collectRunnableRegionPlan(region!.id, nodes, connections);
            expect(plan.totalCount).toBeGreaterThanOrEqual(1);
        }
    });
});
