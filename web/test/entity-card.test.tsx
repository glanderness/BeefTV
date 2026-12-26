import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { EntityCardFields } from "@/components/assets/entity-card-fields";
import { renderPickerFolders } from "@/components/assets/asset-library-picker-parts";
import { parseAssetRecord } from "@/lib/asset-record";
import {
    buildEntityAssetFromBibleCharacter,
    buildEntityAssetFromBibleLocation,
    buildEntityAssetFromBibleProp,
    characterFromEntityCard,
    locationFromEntityCard,
    propFromEntityCard,
} from "@/lib/creative-bible-entity-sync";
import { canOpenCanvasNodePromptPanel, isCanvasEntityReferenceNode } from "@/lib/canvas/canvas-node-semantics";
import {
    buildEntityVisualAnchorDraft,
    compileEntityReferencePrompt,
    compileEntityVoiceStyle,
    entityAssetToInsertPayload,
    entityCardCover,
    entityCardHasVoice,
    entityCardSummaryLine,
    entityVoiceHasBinding,
    refreshCanvasEntityReferenceNodes,
    withEntityPrimary,
} from "@/lib/entity-card";
import { applyResourceDisplayUrls } from "@/lib/workspace-asset-normalize";
import {
    buildAssetFolderTree,
    expandFolderIdsWithChildren,
    formatIndentedFolderOptions,
} from "@/services/workspace-asset-folders";
import type { EntityAsset } from "@/stores/asset-types";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function makeCharacterAsset(overrides: Partial<EntityAsset> = {}): EntityAsset {
    return {
        id: "entity-linwan",
        kind: "entity",
        category: "character",
        status: "confirmed",
        title: "林晚",
        coverUrl: "/api/resources/res-char-1/file",
        tags: ["女主", "现代"],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        metadata: { projectName: "雨夜短剧" },
        data: {
            definition: {
                role: "女主刑警",
                aliases: ["晚晚"],
                appearance: "齐耳短发，银框眼镜",
                clothing: "深灰长风衣",
                consistencyPrompt: "左眼角泪痣保持一致",
            },
            representations: [
                {
                    id: "rep-1",
                    role: "primary",
                    url: "/api/resources/res-char-1/file",
                    storageKey: "resource:res-char-1",
                    resourceId: "res-char-1",
                },
                {
                    id: "rep-2",
                    role: "side",
                    url: "/api/resources/res-char-2/file",
                    storageKey: "resource:res-char-2",
                    resourceId: "res-char-2",
                },
            ],
            voice: {
                profileId: "voice-1",
                voiceKey: "nova",
                voiceName: "冷静女声",
                language: "普通话",
                timbre: "清冷克制",
                sampleResourceId: "res-voice-1",
                sampleStorageKey: "resource:res-voice-1",
                instructions: "语速稍慢",
            },
        },
        ...overrides,
    };
}

describe("unified entity card contracts", () => {
    test("parseAssetRecord preserves entity representations and voice binding and enforces max 8 images", () => {
        const parsed = parseAssetRecord(makeCharacterAsset());
        expect(parsed.kind).toBe("entity");
        if (parsed.kind !== "entity") throw new Error("expected entity");
        expect(parsed.data.representations?.length).toBe(2);
        expect(parsed.data.voice?.voiceKey).toBe("nova");
        expect(parsed.data.voice?.sampleResourceId).toBe("res-voice-1");

        const refreshed = applyResourceDisplayUrls(parsed);
        expect(refreshed.kind).toBe("entity");
        if (refreshed.kind === "entity") {
            expect(refreshed.data.voice?.sampleUrl).toContain("/resources/res-voice-1/file");
        }

        const tooMany = makeCharacterAsset({
            data: {
                definition: { role: "女主" },
                representations: Array.from({ length: 9 }, (_, index) => ({
                    id: `rep-${index}`,
                    role: "front",
                    url: `https://example.com/${index}.png`,
                })),
            },
        });
        expect(() => parseAssetRecord(tooMany)).toThrow("最多保存 8 张");
    });

    test("canonical voice binding predicate rejects voiceName-only and agrees with insert payload", () => {
        expect(entityVoiceHasBinding({ voiceName: "仅名字未绑音色" })).toBe(false);
        expect(entityVoiceHasBinding({ language: "普通话", timbre: "清冷" })).toBe(false);
        expect(entityVoiceHasBinding({ voiceKey: "nova" })).toBe(true);
        expect(entityVoiceHasBinding({ sampleResourceId: "res-voice-1" })).toBe(true);
        expect(entityVoiceHasBinding({ sampleUrl: "https://cdn.example.com/v.mp3" })).toBe(true);

        const voiceNameOnly = makeCharacterAsset({
            data: {
                definition: { role: "女主" },
                voice: { voiceName: "残留名称" },
            },
        });
        expect(entityCardHasVoice(voiceNameOnly)).toBe(false);
        const payload = entityAssetToInsertPayload(voiceNameOnly);
        if (payload.kind !== "character") throw new Error("expected character payload");
        expect(payload.voiceStatus).toBe("missing");
        expect(payload.voiceName).toBeUndefined();
    });

    test("compiles category-specific prompts, concise summary, cover, and live canvas node refresh", () => {
        const character = makeCharacterAsset();
        expect(entityCardHasVoice(character)).toBe(true);
        expect(entityCardCover(character)?.resourceId).toBe("res-char-1");
        const charPrompt = compileEntityReferencePrompt(character);
        expect(charPrompt).toContain("【角色卡：林晚】");
        expect(charPrompt).toContain("齐耳短发");
        expect(charPrompt).toContain("左眼角泪痣保持一致");
        // Streamlined character prompt excludes per-scene clothing/role noise.
        expect(charPrompt).not.toContain("深灰长风衣");
        expect(charPrompt).not.toContain("女主刑警");

        // Character card with no visual anchor text emits empty string instead of a dangling header.
        const imageOnlyChar = makeCharacterAsset({
            data: {
                definition: { role: "女主", clothing: "风衣", props: "黑伞" },
                representations: character.data.representations,
            },
        });
        expect(compileEntityReferencePrompt(imageOnlyChar)).toBe("");

        // Lossless legacy draft hydration merges appearance + consistencyPrompt and voice traits without duplication.
        expect(buildEntityVisualAnchorDraft("character", character.data.definition)).toBe("齐耳短发，银框眼镜；左眼角泪痣保持一致");
        expect(compileEntityVoiceStyle(character.data.voice, character.data.definition)).toBe("普通话，清冷克制，语速稍慢");
        // Multi-part subsumption: when instructions already contains multiple earlier traits, none are duplicated.
        expect(
            compileEntityVoiceStyle({
                language: "普通话",
                timbre: "低沉冷静",
                instructions: "普通话，低沉冷静，语速偏慢",
            }),
        ).toBe("普通话，低沉冷静，语速偏慢");

        // Selecting a character reference node on canvas never opens the text rewrite prompt panel.
        const charCanvasNode: CanvasNodeData = {
            id: "node-char-check",
            type: CanvasNodeType.Text,
            title: "林晚",
            position: { x: 0, y: 0 },
            width: 280,
            height: 320,
            metadata: { workflowKind: "character", characterAssetId: character.id },
        };
        const plainTextNode: CanvasNodeData = {
            id: "node-text-check",
            type: CanvasNodeType.Text,
            title: "普通文本",
            position: { x: 0, y: 0 },
            width: 280,
            height: 180,
            metadata: { content: "一段正文" },
        };
        expect(isCanvasEntityReferenceNode(charCanvasNode)).toBe(true);
        expect(canOpenCanvasNodePromptPanel(charCanvasNode)).toBe(false);
        expect(canOpenCanvasNodePromptPanel(plainTextNode)).toBe(true);
        const summary = entityCardSummaryLine(character);
        expect(summary).toContain("角色卡");
        expect(summary).toContain("2 张参考图");
        expect(summary).toContain("已绑音色");
        expect(summary).not.toContain("\n");

        const env: EntityAsset = {
            id: "entity-store",
            kind: "entity",
            category: "environment",
            title: "雨夜便利店",
            coverUrl: "",
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            data: {
                definition: {
                    description: "街角 24 小时便利店",
                    lighting: "青橙霓虹冷光",
                    consistencyPrompt: "雨滴打在玻璃橱窗上",
                },
            },
        };
        expect(entityCardHasVoice(env)).toBe(false);
        const envPrompt = compileEntityReferencePrompt(env);
        expect(envPrompt).toContain("【场景卡：雨夜便利店】");
        expect(envPrompt).toContain("青橙霓虹冷光");

        const prop: EntityAsset = {
            id: "entity-watch",
            kind: "entity",
            category: "prop",
            title: "旧怀表",
            coverUrl: "",
            tags: [],
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            data: { definition: { material: "做旧黄铜", description: "破裂表盘" } },
        };
        expect(compileEntityReferencePrompt(prop)).toContain("【道具卡：旧怀表】");

        const existingNode: CanvasNodeData = {
            id: "node-char-1",
            type: CanvasNodeType.Text,
            title: "旧名字",
            position: { x: 0, y: 0 },
            width: 320,
            height: 260,
            metadata: {
                workflowKind: "character",
                characterAssetId: character.id,
                characterName: "旧名字",
                characterVisualStatus: "missing",
            },
        };
        const refreshed = refreshCanvasEntityReferenceNodes([existingNode], [character]);
        expect(refreshed[0]?.title).toBe("林晚");
        expect(refreshed[0]?.metadata?.characterVisualStatus).toBe("ready");
        expect(refreshed[0]?.metadata?.entityRepresentationCount).toBe(2);
        expect(refreshed[0]?.metadata?.characterVoiceName).toBe("冷静女声");

        // Legacy versioned project characters (primaryVersionId set) are never overwritten by refresh.
        const legacyVersioned = makeCharacterAsset({ id: "legacy-1", primaryVersionId: "ver-1", title: "新名字" });
        const legacyNode: CanvasNodeData = {
            ...existingNode,
            metadata: { ...existingNode.metadata, characterAssetId: "legacy-1", characterName: "原项目名" },
        };
        const untouched = refreshCanvasEntityReferenceNodes([legacyNode], [legacyVersioned]);
        expect(untouched).toBe(untouched);
        expect(untouched[0]?.metadata?.characterName).toBe("原项目名");
    });

    test("2-level folder helpers and picker folder renderer aggregate child counts into parent", () => {
        const folders = [
            { id: "r1", name: "雨夜短剧", position: 0, createdAt: "", updatedAt: "" },
            { id: "c1", parentId: "r1", name: "主角定妆", position: 1, createdAt: "", updatedAt: "" },
            { id: "c2", parentId: "r1", name: "场景参考", position: 2, createdAt: "", updatedAt: "" },
            { id: "r2", name: "通用素材", position: 3, createdAt: "", updatedAt: "" },
        ];
        const tree = buildAssetFolderTree(folders);
        expect(tree.length).toBe(2);
        expect(tree[0]?.children.map((item) => item.id)).toEqual(["c1", "c2"]);
        expect(formatIndentedFolderOptions(folders).map((item) => item.label)).toEqual([
            "雨夜短剧",
            "└ 主角定妆",
            "└ 场景参考",
            "通用素材",
        ]);
        expect([...expandFolderIdsWithChildren(folders, "r1")].sort()).toEqual(["c1", "c2", "r1"]);
        expect([...expandFolderIdsWithChildren(folders, "c1")]).toEqual(["c1"]);

        const markup = renderToStaticMarkup(
            <div>
                {renderPickerFolders(
                    folders.map(({ id, parentId, name }) => ({ id, parentId, name })),
                    [],
                    "all",
                    () => {},
                    "",
                    0,
                    new Set(),
                    { r1: 1, c1: 2, c2: 3, r2: 4 },
                )}
            </div>,
        );
        // Parent r1 shows aggregated count 1 + 2 + 3 = 6; child c1 shows 2.
        expect(markup).toContain(">雨夜短剧</span><span class=\"assets-filter-count\">6</span>");
        expect(markup).toContain(">主角定妆</span><span class=\"assets-filter-count\">2</span>");
    });

    test("creative bible sync round-trips idempotently without duplicating voice text", () => {
        const charEntity = makeCharacterAsset();
        const bibleChar = characterFromEntityCard(charEntity);
        expect(bibleChar.referenceAssetId).toBe(charEntity.id);
        expect(bibleChar.name).toBe("林晚");
        expect(bibleChar.appearance).toContain("银框眼镜");
        expect(bibleChar.voice).toBe("语速稍慢");

        const syncedOnce = buildEntityAssetFromBibleCharacter(
            { ...bibleChar, appearance: "齐耳短发，银框眼镜，左眼角泪痣" },
            charEntity,
            { canvasId: "canvas-1", projectName: "雨夜短剧" },
        );
        const bibleRound2 = characterFromEntityCard(syncedOnce);
        const syncedTwice = buildEntityAssetFromBibleCharacter(bibleRound2, syncedOnce, { canvasId: "canvas-1" });
        expect(syncedTwice.id).toBe(charEntity.id);
        expect(syncedTwice.data.representations?.length).toBe(2);
        expect(syncedTwice.data.definition.consistencyPrompt).toBe("齐耳短发，银框眼镜，左眼角泪痣");
        expect(syncedTwice.data.definition.appearance).toBeUndefined();
        expect(syncedTwice.data.voice?.voiceKey).toBe("nova");
        expect(syncedTwice.data.voice?.instructions).toBe("语速稍慢");

        const locEntity = buildEntityAssetFromBibleLocation(
            { id: "loc-1", name: "雨夜便利店", description: "窄长过道", lighting: "冷白荧光灯" },
            undefined,
            { canvasId: "canvas-1" },
        );
        expect(locEntity.category).toBe("environment");
        const backLoc = locationFromEntityCard(locEntity);
        expect(backLoc.referenceAssetId).toBe(locEntity.id);
        expect(backLoc.lighting).toContain("冷白荧光灯");

        const propEntity = buildEntityAssetFromBibleProp(
            { id: "prop-1", name: "旧黄铜怀表", description: "表面划痕，表盖裂纹，银链磨损" },
            undefined,
            { canvasId: "canvas-1" },
        );
        expect(propEntity.category).toBe("prop");
        const backProp = propFromEntityCard(propEntity);
        expect(backProp.referenceAssetId).toBe(propEntity.id);
        expect(backProp.description).toContain("表盖裂纹");
    });
});

test("editor shows exactly one primary without mutating legacy image roles", () => {
    const missing = [{ id: "a", role: "side" }, { id: "b", role: "front" }];
    expect(withEntityPrimary(missing, "character").map(rep => rep.role)).toEqual(["side", "primary"]);
    expect(missing[1].role).toBe("front");
    const duplicate = missing.map(rep => ({ ...rep, role: "primary" }));
    expect(withEntityPrimary(duplicate, "environment").map(rep => rep.role)).toEqual(["primary", "angle"]);
    expect(duplicate[1].role).toBe("primary");
    expect(withEntityPrimary(missing.slice(0, 1), "character")[0].role).toBe("primary");
    expect(withEntityPrimary([], "prop")).toEqual([]);
});

test("starring a reference updates the cover without reordering thumbnails or losing other views", () => {
    const views = [
        { id: "a", role: "primary", url: "/a.png" },
        { id: "b", role: "turnaround_sheet", url: "/b.png" },
        { id: "c", role: "side", url: "/c.png" },
    ];
    const starred = withEntityPrimary(views, "character", "c");
    expect(starred.map(rep => rep.id)).toEqual(["a", "b", "c"]);
    expect(starred.map(rep => rep.role)).toEqual(["front", "turnaround_sheet", "primary"]);
    expect(entityCardCover({ data: { representations: starred } })?.url).toBe("/c.png");
    expect(withEntityPrimary(starred.slice(0, 2), "character").map(rep => rep.role)).toEqual(["front", "primary"]);
    expect(views[0].role).toBe("primary");
});

test("editing populated character fields keeps earlier notes editable without adding blank fields", () => {
    const initial = { role: "船长", clothing: "蓝色外套", appearance: "" };
    const html = renderToStaticMarkup(
        <EntityCardFields category="character" nameField={null} definition={{ ...initial, clothing: "" }}
            readOnly={false} onChange={() => {}}
            activeTab="settings" onTabChange={() => {}} initial={initial} filing={null}
            character={{ voice: { language: "粤语" }, onVoiceChange: () => {}, voiceBusy: false, audio: null }} />
    );
    expect(html).toContain("船长");
    expect(html).toContain("服装造型");
    expect(html).toContain("粤语");
    expect(html).not.toContain("外貌特征");
    expect(html).not.toContain("声音年龄感");
});

for (const [category, direction, key, oldLabel] of [
    ["environment", "光影与氛围", "architecture", "建筑与陈设"],
    ["prop", "使用与状态", "material", "材质与质感"],
] as const) {
    test(`${category} keeps populated legacy fields editable without expanding new cards`, () => {
        const render = (initial: Record<string, string>, definition = initial) => renderToStaticMarkup(
            <EntityCardFields category={category} nameField={null} definition={definition}
                readOnly={false} onChange={() => {}} activeTab="settings"
                onTabChange={() => {}} initial={initial} filing={null} />
        );
        const fresh = render({});
        expect(fresh).toContain(direction);
        expect(fresh).toContain("固定细节");
        expect(fresh).not.toContain(oldLabel);
        expect(fresh).not.toContain("配音要求");
        const existing = { [key]: "旧版细节" };
        expect(render(existing)).toContain("旧版细节");
        expect(render(existing, { [key]: "" })).toContain(oldLabel);
    });
}

test("new environment and prop cards expose expandable extras toggle without breaking compact view", () => {
    for (const [category, populatedKey, populatedLabel] of [
        ["environment", "atmosphere", "氛围与色彩"],
        ["prop", "material", "材质与质感"],
        ["prop", "sizeScale", "尺寸比例"],
    ] as const) {
        const render = (initial: Record<string, string>, definition = initial) => renderToStaticMarkup(
            <EntityCardFields category={category} nameField={null} definition={definition}
                readOnly={false} onChange={() => {}} activeTab="settings"
                onTabChange={() => {}} initial={initial} filing={null} />
        );
        const fresh = render({});
        expect(fresh).toContain("展开细项");
        expect(fresh).not.toContain(populatedLabel);
        expect(render({ [populatedKey]: "暗青铜" })).toContain("暗青铜");
        expect(render({ [populatedKey]: "暗青铜" }, { [populatedKey]: "" })).toContain(populatedLabel);
    }
});
