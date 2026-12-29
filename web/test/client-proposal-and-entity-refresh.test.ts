import { describe, expect, test } from "bun:test";

import { refreshCanvasEntityReferenceNodes } from "@/lib/entity-card";
import type { EntityAsset } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

describe("entity card canonical comparison", () => {
    test("refreshCanvasEntityReferenceNodes treats relative vs desktop local resource cover URL and null vs {} definition as identical", () => {
        const entity: EntityAsset = {
            id: "entity-s14",
            kind: "entity",
            title: "雨夜码头",
            category: "environment",
            coverUrl: "http://127.0.0.1:18421/api/resources/res-cover-1/file",
            tags: [],
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            data: {
                version: 1,
                definition: {},
                representations: [
                    {
                        id: "rep-1",
                        role: "primary",
                        resourceId: "res-cover-1",
                        storageKey: "resource:res-cover-1",
                        url: "http://127.0.0.1:18421/api/resources/res-cover-1/file",
                    },
                ],
            },
        };
        const placedNode: CanvasNodeData = {
            id: "node-entity-1",
            type: CanvasNodeType.Text,
            title: "雨夜码头",
            position: { x: 0, y: 0 },
            width: 240,
            height: 280,
            metadata: {
                workflowKind: "character",
                entityCategory: "environment",
                entityRepresentationCount: 1,
                entityVersion: 1,
                characterAssetId: "entity-s14",
                characterVersionId: "v1",
                characterName: "雨夜码头",
                characterPrompt: "",
                characterDefinition: null as unknown as Record<string, string>,
                characterCoverUrl: "/api/resources/res-cover-1/file",
                storageKey: "resource:res-cover-1",
                characterVisualStatus: "ready",
                characterVoiceStatus: "missing",
            },
        };
        const nodes = [placedNode];
        const refreshed = refreshCanvasEntityReferenceNodes(nodes, [entity]);
        expect(refreshed).toBe(nodes);

        // Changing to a genuinely different cover resource must still refresh the node.
        const updatedEntity: EntityAsset = {
            ...entity,
            coverUrl: "http://127.0.0.1:18421/api/resources/res-cover-2/file",
            data: {
                ...entity.data,
                representations: [
                    {
                        id: "rep-2",
                        role: "primary",
                        resourceId: "res-cover-2",
                        storageKey: "resource:res-cover-2",
                        url: "http://127.0.0.1:18421/api/resources/res-cover-2/file",
                    },
                ],
            },
        };
        const updated = refreshCanvasEntityReferenceNodes(nodes, [updatedEntity]);
        expect(updated).not.toBe(nodes);
        expect(updated[0]?.metadata?.storageKey).toBe("resource:res-cover-2");
    });
});
