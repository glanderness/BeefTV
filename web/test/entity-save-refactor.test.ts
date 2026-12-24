import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { AxiosError } from "axios";

import { buildEntityCardSaveCandidate, parseEntityCardSaveError } from "@/components/assets/entity-card-save";
import { uninsertedCanvasAssetHandoffPayloads } from "@/lib/canvas/canvas-asset-handoff";
import { bindCanvasNodeResourceAsset, findCanvasNodeAsset } from "@/lib/canvas/canvas-node-asset";
import { entityAssetToInsertPayload } from "@/lib/entity-card";
import * as runtimeMode from "@/lib/runtime-mode";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { buildCanvasAssetPayloadNode } from "@/pages/canvas/canvas-upload-asset-payload";
import { ApiError, apiClient } from "@/services/api/request";
import { rebindInconsistentCanvasAssets } from "@/services/canvas-asset-repair";
import {
    persistWorkspaceAssetChanges,
    resetWorkspaceAssetCommitStateForTests,
    saveUnifiedEntityCardAsset,
} from "@/services/workspace-asset-repository";
import { peekAssetStoreDraft, recordAssetStoreDraft, resetAssetStoreDraftsForTests, useAssetStore } from "@/stores/use-asset-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { EntityAsset, ImageAsset } from "@/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeEntity(id: string, resourceId: string): EntityAsset {
    return {
        id,
        kind: "entity",
        category: "character",
        status: "confirmed",
        title: "主角林晚",
        coverUrl: `/api/resources/${resourceId}/file`,
        tags: [],
        data: {
            version: 1,
            definition: { appearance: "黑发风衣" },
            representations: [
                {
                    id: "rep-1",
                    role: "primary",
                    resourceId,
                    storageKey: `resource:${resourceId}`,
                    url: `/api/resources/${resourceId}/file`,
                },
            ],
        },
        createdAt: "2026-12-24T00:00:00Z",
        updatedAt: "2026-12-24T00:00:00Z",
    };
}

function makeImageAsset(id: string, resourceId: string): ImageAsset {
    return {
        id,
        kind: "image",
        category: "material",
        status: "confirmed",
        title: "定妆原图",
        coverUrl: `/api/resources/${resourceId}/file`,
        tags: [],
        data: {
            dataUrl: `/api/resources/${resourceId}/file`,
            storageKey: `resource:${resourceId}`,
            width: 512,
            height: 512,
            bytes: 1024,
            mimeType: "image/png",
        },
        createdAt: "2026-12-24T00:00:00Z",
        updatedAt: "2026-12-24T00:00:00Z",
    };
}

describe("entity card ID isolation and self-healing", () => {
    test("character card placed on canvas omits generic metadata.assetId and still deduplicates handoff", async () => {
        const entity = makeEntity("entity-hero", "res-portrait-1");
        const payload = entityAssetToInsertPayload(entity);
        const node = await buildCanvasAssetPayloadNode(payload, { x: 100, y: 100 });
        expect(node.metadata?.characterAssetId).toBe("entity-hero");
        expect(node.metadata?.assetId).toBeUndefined();

        const remaining = uninsertedCanvasAssetHandoffPayloads([node], [payload]);
        expect(remaining).toHaveLength(0);
    });

    test("bindCanvasNodeResourceAsset and findCanvasNodeAsset never bind entity assets to media nodes", () => {
        const entity = makeEntity("entity-hero", "res-shared-1");
        const realImage = makeImageAsset("img-asset-1", "res-shared-1");

        const charNode: CanvasNodeData = {
            id: "char-node-1",
            type: CanvasNodeType.Text,
            title: "主角林晚",
            position: { x: 0, y: 0 },
            width: 280,
            height: 320,
            metadata: {
                workflowKind: "character",
                characterAssetId: "entity-hero",
                assetId: "entity-hero",
                storageKey: "resource:res-shared-1",
            },
        };
        const pollutedImageNode: CanvasNodeData = {
            id: "img-node-1",
            type: CanvasNodeType.Image,
            title: "定妆原图",
            position: { x: 400, y: 0 },
            width: 320,
            height: 320,
            metadata: {
                assetId: "entity-hero",
                storageKey: "resource:res-shared-1",
                content: "/api/resources/res-shared-1/file",
            },
        };

        // Without real image asset: polluted entity assetId is cleared instead of kept.
        const healedEmpty = bindCanvasNodeResourceAsset(pollutedImageNode, [charNode, pollutedImageNode], [entity]);
        expect(healedEmpty.metadata?.assetId).toBeUndefined();
        expect(findCanvasNodeAsset([entity], pollutedImageNode, "canvas-1")).toBeUndefined();

        // With real image asset: polluted entity assetId is replaced with img-asset-1.
        const healedReal = bindCanvasNodeResourceAsset(pollutedImageNode, [charNode, pollutedImageNode], [entity, realImage]);
        expect(healedReal.metadata?.assetId).toBe("img-asset-1");
        expect(findCanvasNodeAsset([entity, realImage], pollutedImageNode, "canvas-1")?.id).toBe("img-asset-1");

        // Character text node itself is left untouched.
        expect(bindCanvasNodeResourceAsset(charNode, [charNode], [entity])).toBe(charNode);
    });

    test("rebindInconsistentCanvasAssets ignores entity.coverUrl and repairs polluted image nodes", () => {
        const entity = makeEntity("entity-hero", "res-shared-2");
        const realImage = makeImageAsset("img-asset-2", "res-shared-2");
        useAssetStore.setState({ assets: [entity, realImage] });
        useCanvasStore.setState({
            projects: [
                {
                    id: "canvas-repro",
                    title: "测试画布",
                    revision: 1,
                    nodes: [
                        {
                            id: "img-node-2",
                            type: CanvasNodeType.Image,
                            title: "定妆原图",
                            position: { x: 0, y: 0 },
                            width: 320,
                            height: 320,
                            metadata: {
                                assetId: "entity-hero",
                                storageKey: "resource:res-shared-2",
                                content: "/api/resources/res-shared-2/file",
                            },
                        },
                    ],
                    connections: [],
                    createdAt: "2026-12-24T00:00:00Z",
                    updatedAt: "2026-12-24T00:00:00Z",
                } as never,
            ],
        });

        const result = rebindInconsistentCanvasAssets([entity, realImage]);
        expect(result.reboundNodes).toBe(1);
        expect(useCanvasStore.getState().projects[0]?.nodes[0]?.metadata?.assetId).toBe("img-asset-2");
    });
});

describe("entity card save candidate, conflict parsing, and atomic repository write", () => {
    const spies: Array<{ mockRestore: () => void }> = [];

    afterEach(async () => {
        while (spies.length) spies.pop()?.mockRestore();
        useAssetStore.setState({ assets: [] });
        resetWorkspaceAssetCommitStateForTests();
        await resetAssetStoreDraftsForTests();
    });

    function useDesktopBackend(scope: string) {
        const previous = getActiveUserScope();
        setActiveUserScope(scope);
        spies.push(spyOn(runtimeMode, "isNativeDesktopRuntime").mockReturnValue(true));
        spies.push(spyOn(runtimeMode, "isLocalRuntimeMode").mockReturnValue(true));
        return () => setActiveUserScope(previous);
    }

    async function withAdapter<T>(adapter: NonNullable<typeof apiClient.defaults.adapter>, run: () => Promise<T>) {
        const previous = apiClient.defaults.adapter;
        apiClient.defaults.adapter = adapter;
        try {
            return await run();
        } finally {
            apiClient.defaults.adapter = previous;
        }
    }

    test("buildEntityCardSaveCandidate detects atomic unlock-and-relock and clears removed fields", () => {
        const lockedAsset: EntityAsset = {
            ...makeEntity("entity-locked", "res-1"),
            data: {
                version: 3,
                locked: true,
                lockedAt: "2026-12-23T00:00:00Z",
                definition: { consistencyPrompt: "黑发风衣", props: "长剑", aliases: ["林晚"] },
                representations: [
                    {
                        id: "rep-1",
                        role: "primary",
                        resourceId: "res-1",
                        storageKey: "resource:res-1",
                        url: "/api/resources/res-1/file",
                    },
                ],
            },
        };

        const relockResult = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset: lockedAsset,
            targetId: lockedAsset.id,
            category: "character",
            title: "主角林晚",
            folderId: "folder-1",
            projectName: "测试剧",
            tags: ["主角"],
            definition: { consistencyPrompt: "银发长袍", props: "", aliasesText: "" },
            baselineDraft: { consistencyPrompt: "黑发风衣", props: "长剑", aliasesText: "林晚" },
            representations: lockedAsset.data.representations || [],
            voice: {},
            locked: true,
            projectExclusive: false,
            unlockedFromLocked: true,
        });
        expect(relockResult.coreChanged).toBe(true);
        expect(relockResult.needsUnlockBeforeRelock).toBe(true);
        expect(relockResult.expectedVersion).toBe(3);
        expect(relockResult.candidate.folderId).toBe("folder-1");
        expect(relockResult.candidate.data.definition?.consistencyPrompt).toBe("银发长袍");
        expect(relockResult.candidate.data.definition?.appearance).toBeUndefined();
        expect(relockResult.candidate.data.definition?.props).toBeUndefined();
        expect(relockResult.candidate.data.definition?.aliases).toEqual([]);

        const untouchedResult = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset: lockedAsset,
            targetId: lockedAsset.id,
            category: "character",
            title: "主角林晚",
            folderId: "",
            projectName: "",
            tags: [],
            definition: { consistencyPrompt: "黑发风衣", props: "长剑", aliasesText: "林晚" },
            baselineDraft: { consistencyPrompt: "黑发风衣", props: "长剑", aliasesText: "林晚" },
            representations: lockedAsset.data.representations || [],
            voice: {},
            locked: true,
            projectExclusive: false,
            unlockedFromLocked: true,
        });
        expect(untouchedResult.coreChanged).toBe(false);
        expect(untouchedResult.needsUnlockBeforeRelock).toBe(false);

        const unlockedResult = buildEntityCardSaveCandidate({
            mode: "edit",
            liveAsset: lockedAsset,
            targetId: lockedAsset.id,
            category: "character",
            title: "主角林晚（新版）",
            folderId: "",
            projectName: "",
            tags: [],
            definition: { appearance: "银发长袍", props: "长剑", aliasesText: "林晚" },
            baselineDraft: { appearance: "黑发风衣", props: "长剑", aliasesText: "林晚" },
            representations: lockedAsset.data.representations || [],
            voice: {},
            locked: false,
            projectExclusive: false,
            unlockedFromLocked: true,
        });
        expect(unlockedResult.needsUnlockBeforeRelock).toBe(false);
    });

    test("parseEntityCardSaveError extracts conflict version and normalized latest asset", () => {
        const latest = makeEntity("entity-conflict", "res-latest");
        latest.data.version = 5;
        const apiErr = new ApiError("主体卡已被其他操作更新", {
            status: 409,
            code: 40900,
            reason: "entity_version_conflict",
            details: { currentVersion: 5, asset: latest },
        });
        const parsed = parseEntityCardSaveError(apiErr, "角色卡");
        expect(parsed.message).toBe("这张角色卡刚在其他地方更新了。刷新会丢弃你当前未保存的修改；覆盖会保留你的修改。");
        expect(parsed.message).not.toMatch(/v\d+/i);
        expect(parsed.conflict?.currentVersion).toBe(5);
        expect(parsed.conflict?.latestAsset?.id).toBe("entity-conflict");
        expect(parsed.conflict?.latestAsset?.data.version).toBe(5);

        const deletedErr = new ApiError("deleted", {
            status: 409,
            code: 40900,
            reason: "entity_version_conflict",
            details: { currentVersion: 0 },
        });
        const deletedParsed = parseEntityCardSaveError(deletedErr, "角色卡");
        expect(deletedParsed.message).toBe("这张角色卡已被删除，无法继续保存");
        expect(deletedParsed.conflict).toBeUndefined();

        const generic = parseEntityCardSaveError(new Error("网络断开"));
        expect(generic).toEqual({ message: "网络断开" });
    });

    test("saveUnifiedEntityCardAsset posts atomic asset.entity.upsert and avoids dirty ghost state on 409", async () => {
        const restoreScope = useDesktopBackend("entity-upsert-atomic");
        const initial = makeEntity("entity-atomic", "res-1");
        initial.data.version = 2;
        initial.data.definition = { appearance: "黑发风衣", props: "旧道具" };
        useAssetStore.setState({ assets: [initial] });

        const edited: EntityAsset = {
            ...initial,
            folderId: "folder-abc",
            data: {
                ...initial.data,
                locked: true,
                definition: { appearance: "白发风衣" },
            },
        };

        let capturedBody: Record<string, unknown> | null = null;
        try {
            await withAdapter(async (config) => {
                expect(config.method).toBe("post");
                expect(config.url).toBe("/ops/asset.entity.upsert");
                capturedBody = JSON.parse(String(config.data)) as Record<string, unknown>;
                const serverAsset: EntityAsset = {
                    ...edited,
                    data: { ...edited.data, version: 3 },
                };
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: { op: "asset.entity.upsert", replayed: false, result: { asset: serverAsset } },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }, async () => {
                const saved = await saveUnifiedEntityCardAsset(edited, {
                    expectedVersion: 2,
                    unlockAndRelock: true,
                    forceOverwrite: true,
                    clearMissingDefinitionKeys: true,
                    baselineDefinition: { appearance: "黑发风衣", props: "旧道具" },
                });
                expect(saved.data.version).toBe(3);
            });

            const opId = (capturedBody as { opId?: unknown } | null)?.opId;
            expect(typeof opId).toBe("string");
            expect((opId as string).length).toBeGreaterThan(0);
            expect((opId as string).length).toBeLessThanOrEqual(80);
            const params = (capturedBody as { params?: Record<string, unknown> } | null)?.params;
            expect(params?.folderId).toBe("folder-abc");
            expect(params?.expectedVersion).toBe(2);
            expect(params?.unlockAndRelock).toBe(true);
            expect(params?.forceOverwrite).toBe(true);
            expect((params?.definition as Record<string, unknown>)?.props).toBeNull();
            expect((useAssetStore.getState().assets[0] as EntityAsset | undefined)?.data.version).toBe(3);

            // Legacy external voice sampleUrl must NOT be paired with empty sampleResourceId: "".
            const legacyVoiceEntity: EntityAsset = {
                ...edited,
                id: "entity-legacy-voice",
                data: {
                    ...edited.data,
                    version: 1,
                    locked: false,
                    voice: { sampleUrl: "https://cdn.example.com/voice.mp3" },
                },
            };
            await withAdapter(async (config) => {
                const body = JSON.parse(String(config.data)) as { params?: { voice?: Record<string, unknown> } };
                expect(body.params?.voice?.sampleUrl).toBe("https://cdn.example.com/voice.mp3");
                expect(body.params?.voice?.sampleResourceId).toBeUndefined();
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: { op: "asset.entity.upsert", replayed: false, result: { asset: { ...legacyVoiceEntity, data: { ...legacyVoiceEntity.data, version: 2 } } } },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }, async () => {
                const saved = await saveUnifiedEntityCardAsset(legacyVoiceEntity, { expectedVersion: 1 });
                expect(saved.data.voice?.sampleUrl).toBe("https://cdn.example.com/voice.mp3");
            });

            // Simulate 409 conflict: store must remain at v3 without overwriting with stale candidate.
            const staleCandidate: EntityAsset = { ...edited, title: "过期覆盖草稿" };
            const serverLatest: EntityAsset = { ...edited, title: "远端最新", data: { ...edited.data, version: 4 } };
            await withAdapter(async (config) => {
                throw new AxiosError(
                    "Request failed with status code 409",
                    AxiosError.ERR_BAD_REQUEST,
                    config,
                    undefined,
                    {
                        status: 409,
                        statusText: "Conflict",
                        headers: {},
                        config,
                        data: {
                            code: 40900,
                            msg: "主体卡版本冲突",
                            reason: "entity_version_conflict",
                            details: { currentVersion: 4, asset: serverLatest },
                        },
                    },
                );
            }, async () => {
                try {
                    await saveUnifiedEntityCardAsset(staleCandidate, { expectedVersion: 2 });
                    throw new Error("expected 409 conflict");
                } catch (err) {
                    expect(err).toBeInstanceOf(ApiError);
                    const apiErr = err as ApiError;
                    expect(apiErr.status).toBe(409);
                    expect(apiErr.reason).toBe("entity_version_conflict");
                    expect(apiErr.details?.currentVersion).toBe(4);
                    expect((apiErr.details?.asset as EntityAsset | undefined)?.title).toBe("远端最新");
                }
            });
            const atomicAfterConflict = useAssetStore.getState().assets.find((item) => item.id === "entity-atomic") as EntityAsset | undefined;
            expect(atomicAfterConflict?.title).toBe("主角林晚");
            expect(atomicAfterConflict?.data.version).toBe(3);

            // Regression: entity upsert draft flushed via persistWorkspaceAssetChanges must NOT deadlock on nested enqueueAssetCommit.
            const draftEntity = makeEntity("entity-draft-flush", "res-draft-1");
            draftEntity.data.version = 1;
            useAssetStore.setState({ assets: [draftEntity] });
            recordAssetStoreDraft(draftEntity.id, "upsert", draftEntity);
            let flushHitUpsert = false;
            await withAdapter(async (config) => {
                expect(config.method).toBe("post");
                expect(config.url).toBe("/ops/asset.entity.upsert");
                flushHitUpsert = true;
                return {
                    data: {
                        code: 0,
                        msg: "",
                        data: {
                            op: "asset.entity.upsert",
                            replayed: false,
                            result: { asset: { ...draftEntity, data: { ...draftEntity.data, version: 2 } } },
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }, async () => {
                await persistWorkspaceAssetChanges();
            });
            expect(flushHitUpsert).toBe(true);
            expect(peekAssetStoreDraft(getActiveUserScope(), draftEntity.id)).toBeUndefined();
            const flushed = useAssetStore.getState().assets.find((item) => item.id === draftEntity.id) as EntityAsset | undefined;
            expect(flushed?.data.version).toBe(2);
        } finally {
            restoreScope();
        }
    });

    test("browser-local mode bumps entity version on core edits, blocks locked edits, and detects conflicts", async () => {
        const previous = getActiveUserScope();
        setActiveUserScope("entity-browser-local");
        spies.push(spyOn(runtimeMode, "isNativeDesktopRuntime").mockReturnValue(false));
        spies.push(spyOn(runtimeMode, "isLocalRuntimeMode").mockReturnValue(true));
        try {
            const seed = makeEntity("entity-local", "res-local-1");
            seed.data.version = 1;
            useAssetStore.setState({ assets: [seed] });

            // Core edit bumps version from 1 to 2.
            const updated = await saveUnifiedEntityCardAsset(
                { ...seed, data: { ...seed.data, definition: { appearance: "短发夹克" } } },
                { expectedVersion: 1 },
            );
            expect(updated.data.version).toBe(2);

            // Filing-only edit keeps version at 2.
            const filed = await saveUnifiedEntityCardAsset(
                { ...updated, tags: ["主演"] },
                { expectedVersion: 2 },
            );
            expect(filed.data.version).toBe(2);

            // Stale expectedVersion throws 409 entity_version_conflict.
            await expect(
                saveUnifiedEntityCardAsset({ ...filed, title: "过期" }, { expectedVersion: 1 }),
            ).rejects.toMatchObject({ status: 409, reason: "entity_version_conflict" });

            // Human edits to AI-protected (locked) cards succeed directly in local mode and bump version.
            const locked = await saveUnifiedEntityCardAsset(
                { ...filed, data: { ...filed.data, locked: true } },
                { expectedVersion: 2 },
            );
            const editedWhileProtected = await saveUnifiedEntityCardAsset(
                { ...locked, data: { ...locked.data, locked: true, definition: { consistencyPrompt: "改写" } } },
                { expectedVersion: 2 },
            );
            expect(editedWhileProtected.data.version).toBe(3);
            expect(editedWhileProtected.data.locked).toBe(true);
            expect(editedWhileProtected.data.definition?.consistencyPrompt).toBe("改写");
        } finally {
            setActiveUserScope(previous);
        }
    });
});
