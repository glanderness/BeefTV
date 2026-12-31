import { describe, expect, test } from "bun:test";
import {
    inlineMentionChipTitle,
    isMentionReferenceLocatable,
    mentionLocateModifierLabel,
    referencePreviewUrl,
    resolveInlineMentionChipAction,
    syncInlineMentionPreviews,
} from "../src/components/canvas/canvas-mention-editable-dom";
import type { CanvasResourceReference } from "../src/lib/canvas/canvas-resource-references";

function makeRef(overrides: Partial<CanvasResourceReference>): CanvasResourceReference {
    return {
        id: "ref-1",
        nodeId: "node-1",
        kind: "image",
        title: "雨夜街角",
        label: "雨夜街角",
        active: true,
        ...overrides,
    };
}

describe("mention chip locate helpers", () => {
    test("mentionLocateModifierLabel picks modifier based on platform", () => {
        expect(mentionLocateModifierLabel("MacIntel")).toBe("⌘");
        expect(mentionLocateModifierLabel("Win32")).toBe("Ctrl");
        expect(mentionLocateModifierLabel("Linux x86_64")).toBe("Ctrl");
    });

    test("referencePreviewUrl accepts only visual media kinds and rejects protected urls", () => {
        expect(referencePreviewUrl(makeRef({ kind: "image", previewUrl: "https://example.com/rain.png" }))).toBe(
            "https://example.com/rain.png",
        );
        expect(referencePreviewUrl(makeRef({ kind: "character", previewUrl: "https://example.com/hero.png" }))).toBe(
            "https://example.com/hero.png",
        );
        expect(referencePreviewUrl(makeRef({ kind: "video", mediaUrl: "https://example.com/shot.mp4" }))).toBe(
            "https://example.com/shot.mp4",
        );
        expect(referencePreviewUrl(makeRef({ kind: "image", previewUrl: "/api/resources/abc/file" }))).toBe("");
        expect(referencePreviewUrl(makeRef({ kind: "text", previewUrl: "台词内容" }))).toBe("");
        expect(referencePreviewUrl(makeRef({ kind: "audio", previewUrl: "https://example.com/rain.mp3" }))).toBe("");
        expect(referencePreviewUrl(makeRef({ kind: "skill", previewUrl: "https://example.com/icon.png" }))).toBe("");
    });

    test("isMentionReferenceLocatable only enables real non-skill canvas nodes", () => {
        expect(isMentionReferenceLocatable(makeRef({}), true)).toBe(true);
        expect(isMentionReferenceLocatable(makeRef({}), false)).toBe(false);
        expect(isMentionReferenceLocatable(makeRef({ nodeId: "" }), true)).toBe(false);
        expect(isMentionReferenceLocatable(makeRef({ kind: "skill" }), true)).toBe(false);
    });

    test("inlineMentionChipTitle accurately describes available actions", () => {
        const imageWithPreview = makeRef({ previewUrl: "https://example.com/rain.png" });
        expect(inlineMentionChipTitle(imageWithPreview, { canLocate: true, platform: "MacIntel" })).toBe(
            "雨夜街角 · 双击放大 · ⌘+点击定位",
        );
        expect(inlineMentionChipTitle(imageWithPreview, { canLocate: true, platform: "Win32" })).toBe(
            "雨夜街角 · 双击放大 · Ctrl+点击定位",
        );
        expect(inlineMentionChipTitle(imageWithPreview, { canLocate: false, platform: "MacIntel" })).toBe(
            "雨夜街角 · 双击放大",
        );

        const textNode = makeRef({ kind: "text", title: "开场台词", label: "开场台词", previewUrl: "雨停之前，她一定要赶到霓虹街角。" });
        expect(inlineMentionChipTitle(textNode, { canLocate: true, platform: "MacIntel" })).toBe(
            "开场台词 · 双击或 ⌘+点击定位",
        );
        expect(inlineMentionChipTitle(textNode, { canLocate: false, platform: "MacIntel" })).toBe("开场台词");

        const audioNode = makeRef({ kind: "audio", title: "雨夜环境音", label: "雨夜环境音", previewUrl: "https://example.com/rain.mp3" });
        expect(inlineMentionChipTitle(audioNode, { canLocate: true, platform: "Win32" })).toBe(
            "雨夜环境音 · 双击或 Ctrl+点击定位",
        );
        expect(resolveInlineMentionChipAction(audioNode, "doubleClick", { canLocate: true })).toBe("locate");
        expect(resolveInlineMentionChipAction(textNode, "doubleClick", { canLocate: true })).toBe("locate");

        const skillRef = makeRef({ kind: "skill", nodeId: "", title: "分镜技能", label: "分镜技能", previewUrl: undefined });
        expect(inlineMentionChipTitle(skillRef, { canLocate: true, platform: "MacIntel" })).toBe("分镜技能");
    });

    test("resolveInlineMentionChipAction gates modifier strictly by platform and keeps plain click for editing", () => {
        const imageWithPreview = makeRef({ previewUrl: "https://example.com/rain.png" });
        const textNode = makeRef({ kind: "text", title: "开场台词", label: "开场台词" });
        const skillRef = makeRef({ kind: "skill", nodeId: "", title: "分镜技能", label: "分镜技能" });

        // Plain single click never steals viewport focus
        expect(resolveInlineMentionChipAction(imageWithPreview, "click", { canLocate: true, platform: "MacIntel" })).toBeNull();
        expect(resolveInlineMentionChipAction(textNode, "click", { canLocate: true, platform: "Win32" })).toBeNull();

        // macOS uses Meta only (leaves Ctrl+click for native context menu)
        expect(resolveInlineMentionChipAction(imageWithPreview, "click", { metaKey: true, button: 0, canLocate: true, platform: "MacIntel" })).toBe("locate");
        expect(resolveInlineMentionChipAction(textNode, "click", { ctrlKey: true, button: 0, canLocate: true, platform: "MacIntel" })).toBeNull();

        // Windows / Linux use Ctrl only
        expect(resolveInlineMentionChipAction(textNode, "click", { ctrlKey: true, button: 0, canLocate: true, platform: "Win32" })).toBe("locate");
        expect(resolveInlineMentionChipAction(textNode, "click", { metaKey: true, button: 0, canLocate: true, platform: "Win32" })).toBeNull();

        // Guard Alt, non-primary button, disabled locate, and skill chips
        expect(resolveInlineMentionChipAction(textNode, "click", { metaKey: true, altKey: true, button: 0, canLocate: true, platform: "MacIntel" })).toBeNull();
        expect(resolveInlineMentionChipAction(textNode, "click", { metaKey: true, button: 2, canLocate: true, platform: "MacIntel" })).toBeNull();
        expect(resolveInlineMentionChipAction(textNode, "click", { metaKey: true, button: 0, canLocate: false, platform: "MacIntel" })).toBeNull();
        expect(resolveInlineMentionChipAction(skillRef, "click", { metaKey: true, button: 0, canLocate: true, platform: "MacIntel" })).toBeNull();

        // Double click opens preview when media preview exists, otherwise locates node
        expect(resolveInlineMentionChipAction(imageWithPreview, "doubleClick", { canLocate: true })).toBe("preview");
        expect(resolveInlineMentionChipAction(textNode, "doubleClick", { canLocate: true })).toBe("locate");
        expect(resolveInlineMentionChipAction(textNode, "doubleClick", { canLocate: false })).toBeNull();
        expect(resolveInlineMentionChipAction(skillRef, "doubleClick", { canLocate: true })).toBeNull();
    });

    test("syncInlineMentionPreviews preserves locate titles and skips invalid chips", () => {
        const imageRef = makeRef({ id: "ref-img", nodeId: "node-img", kind: "image", title: "雨夜街角", label: "雨夜街角", previewUrl: "https://example.com/rain.png" });
        const textRef = makeRef({ id: "ref-txt", nodeId: "node-txt", kind: "text", title: "开场台词", label: "开场台词", previewUrl: "台词内容" });
        const invalidRef = makeRef({ id: "ref-bad", nodeId: "node-bad", kind: "image", title: "已删节点", label: "已删节点" });
        const makeChip = (id: string, invalid: boolean, initialTitle: string) => ({
            dataset: { mentionReferenceId: id, mentionLocatable: invalid ? undefined : "true" } as Record<string, string | undefined>,
            title: initialTitle,
            classList: { contains: (cls: string) => invalid && cls === "is-invalid" },
            querySelector: () => null,
        });
        const imgChip = makeChip("ref-img", false, "old");
        const txtChip = makeChip("ref-txt", false, "old");
        const badChip = makeChip("ref-bad", true, "原节点已删除");
        const fakeEditor = {
            querySelectorAll: () => [imgChip, txtChip, badChip],
        } as unknown as HTMLElement;

        syncInlineMentionPreviews(fakeEditor, [imageRef, textRef, invalidRef], { canLocate: true, platform: "MacIntel" });

        expect(imgChip.title).toBe("雨夜街角 · 双击放大 · ⌘+点击定位");
        expect(imgChip.dataset.mentionLocatable).toBe("true");
        expect(txtChip.title).toBe("开场台词 · 双击或 ⌘+点击定位");
        expect(txtChip.dataset.mentionLocatable).toBe("true");
        expect(badChip.title).toBe("原节点已删除");
        expect(badChip.dataset.mentionLocatable).toBeUndefined();

        syncInlineMentionPreviews(fakeEditor, [imageRef, textRef, invalidRef], { canLocate: false, platform: "MacIntel" });
        expect(imgChip.title).toBe("雨夜街角 · 双击放大");
        expect(imgChip.dataset.mentionLocatable).toBeUndefined();
        expect(txtChip.title).toBe("开场台词");
        expect(txtChip.dataset.mentionLocatable).toBeUndefined();
    });
});
