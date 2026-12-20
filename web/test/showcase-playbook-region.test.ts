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

            const plan = collectRunnableRegionPlan(region!.id, nodes, connections);
            expect(plan.totalCount).toBeGreaterThanOrEqual(1);
        }
    });
});
