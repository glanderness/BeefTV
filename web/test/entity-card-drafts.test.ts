import { beforeEach, describe, expect, test } from "bun:test";

import {
    clearEntityCardDraft,
    entityCardDraftStorageKey,
    readEntityCardDraft,
    writeEntityCardDraft,
    type CardDraft,
} from "../src/components/assets/use-entity-card-drafts";

function createMemoryStorage() {
    const store = new Map<string, string>();
    return {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
        clear: () => { store.clear(); },
    } as Storage;
}

function makeDraft(overrides: Partial<CardDraft> = {}): CardDraft {
    return {
        title: "林晚",
        tags: ["主角"],
        folderId: "",
        projectName: "",
        definition: { appearance: "红夹克短发" },
        representations: [],
        selectedRepId: null,
        voice: {},
        locked: true,
        projectExclusive: false,
        ...overrides,
    };
}

describe("entity card silent draft persistence", () => {
    beforeEach(() => {
        (globalThis as { localStorage?: Storage }).localStorage = createMemoryStorage();
    });

    test("round-trips create and edit drafts by isolated keys and clears on demand", () => {
        const createKey = entityCardDraftStorageKey({ mode: "create", category: "character" });
        const editKey = entityCardDraftStorageKey({ mode: "edit", category: "character", assetId: "asset-1" });
        expect(createKey).not.toBe(editKey);

        writeEntityCardDraft(createKey, makeDraft({ title: "新角色草稿" }), "create");
        writeEntityCardDraft(editKey, makeDraft({ title: "编辑中角色" }), "edit");

        expect(readEntityCardDraft(createKey)?.title).toBe("新角色草稿");
        expect(readEntityCardDraft(editKey)?.title).toBe("编辑中角色");

        clearEntityCardDraft(createKey);
        expect(readEntityCardDraft(createKey)).toBeNull();
        expect(readEntityCardDraft(editKey)?.title).toBe("编辑中角色");
    });

    test("does not persist empty create drafts and degrades gracefully on corrupt JSON", () => {
        const key = entityCardDraftStorageKey({ mode: "create", category: "prop" });
        writeEntityCardDraft(key, makeDraft({ title: "   ", tags: [], definition: { appearance: "" } }), "create");
        expect(readEntityCardDraft(key)).toBeNull();

        localStorage.setItem(key, "{invalid-json");
        expect(readEntityCardDraft(key)).toBeNull();
    });

    test("filters out ephemeral blob URLs without storageKey while preserving persisted representations", () => {
        const key = entityCardDraftStorageKey({ mode: "create", category: "environment" });
        writeEntityCardDraft(
            key,
            makeDraft({
                representations: [
                    { id: "ephemeral", role: "primary", label: "临时预览", url: "blob:http://localhost/123" },
                    { id: "saved", role: "angle", label: "已保存图", url: "/api/resources/r1/file", storageKey: "resource:r1" },
                ],
                selectedRepId: "ephemeral",
            }),
            "create",
        );

        const restored = readEntityCardDraft(key);
        expect(restored?.representations.map((item) => item.id)).toEqual(["saved"]);
        expect(restored?.selectedRepId).toBe("saved");
    });

    test("isolates create-from initialDraft drafts and guards edit-without-id / duplicatedAsCreate", () => {
        const blankKey = entityCardDraftStorageKey({ mode: "create", category: "character" });
        const fromKey = entityCardDraftStorageKey({ mode: "create", category: "character", initialDraftKey: "resource:img-1" });
        expect(fromKey).not.toBe(blankKey);
        expect(entityCardDraftStorageKey({ mode: "edit", category: "character" })).toBeNull();
        expect(entityCardDraftStorageKey({ mode: "create", category: "character", disabled: true })).toBeNull();

        const dataUrlKey = entityCardDraftStorageKey({ mode: "create", category: "character", initialDraftKey: "data:image/png;base64,AAAA" });
        expect(dataUrlKey).not.toContain("base64");
    });

    test("ignores array/malformed definition and representation entries", () => {
        const key = entityCardDraftStorageKey({ mode: "create", category: "character" })!;
        localStorage.setItem(key, JSON.stringify({
            title: "安全恢复",
            definition: ["bad"],
            voice: ["bad"],
            representations: [{ id: 123, role: "primary", url: "https://example.com/a.png" }, { id: "ok", role: "primary", storageKey: "resource:ok" }],
        }));
        const restored = readEntityCardDraft(key);
        expect(restored?.definition).toEqual({});
        expect(restored?.voice).toEqual({});
        expect(restored?.representations.map((item) => item.id)).toEqual(["ok"]);
    });
});
