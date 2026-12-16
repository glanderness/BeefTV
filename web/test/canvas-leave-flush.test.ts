import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Source-level assertions: rendering the full lifecycle hook needs a browser
// (see canvas-lifecycle-restart.browser.test.ts). These lock the wiring.
const lifecycle = readFileSync(resolve(import.meta.dir, "../src/pages/canvas/use-canvas-project-lifecycle.ts"), "utf8");

function leaveFlushLayoutEffect() {
    const start = lifecycle.indexOf("const flushOnLeave = (reason: string) => {");
    expect(start).toBeGreaterThan(-1);
    const effectStart = lifecycle.lastIndexOf("useLayoutEffect(() => {", start);
    const end = lifecycle.indexOf("}, [connectionsRef, nodesRef, projectId, projectLoaded, viewportRef]);", start);
    expect(end).toBeGreaterThan(start);
    return lifecycle.slice(effectStart, end);
}

function pageVisibilityEffect() {
    const start = lifecycle.indexOf('const handlePageHide = () => activeLeaveFlushRef.current?.("pagehide");');
    expect(start).toBeGreaterThan(-1);
    const effectStart = lifecycle.lastIndexOf("useEffect(() => {", start);
    const end = lifecycle.indexOf("}, [projectId, projectLoaded]);", start);
    expect(end).toBeGreaterThan(start);
    return lifecycle.slice(effectStart, end);
}

describe("canvas editor flushes content when leaving", () => {
    test("flushes on unmount, pagehide and visibilitychange to hidden", () => {
        const layoutEffect = leaveFlushLayoutEffect();
        const visibilityEffect = pageVisibilityEffect();
        expect(layoutEffect).toContain("activeLeaveFlushRef.current = flushOnLeave;");
        expect(layoutEffect).toContain('flushOnLeave("leave");');
        expect(visibilityEffect).toContain('window.addEventListener("pagehide", handlePageHide);');
        expect(visibilityEffect).toContain('document.addEventListener("visibilitychange", handleVisibilityChange);');
        expect(visibilityEffect).toContain('if (document.visibilityState === "hidden") activeLeaveFlushRef.current?.("hidden");');
        expect(visibilityEffect).toMatch(/return \(\) => \{\s*window\.removeEventListener\("pagehide", handlePageHide\);\s*document\.removeEventListener\("visibilitychange", handleVisibilityChange\);\s*\};/);
    });

    test("writes live nodes and connections when they differ from the observed baseline", () => {
        const effect = leaveFlushLayoutEffect();
        expect(effect).toContain("if (editorProjectIdRef.current !== activeProjectId) return;");
        expect(effect).toContain("const snapshot = { nodes: nodesRef.current, connections: connectionsRef.current, ...live };");
        expect(effect).toContain("!canvasDocumentMatchesFields(observedContentRef.current, snapshot)");
        // Store changes the editor has not seen yet are carried into the write, not overwritten.
        expect(effect).toContain("const { next } = helpers.reconcileEditorSnapshot");
        expect(effect).toContain("connections: next.connections,");
        expect(effect).toContain("observedContentRef.current = next;");
    });

    test("flushes the store write queue and the local backend without waiting for timers or blocking SQLite on IndexedDB", () => {
        const effect = leaveFlushLayoutEffect();
        expect(effect).toContain("void flushCanvasStorePersistence().catch(");
        expect(effect).toContain("await syncLocalCanvasProjectToBackend(activeProjectId);");
        expect(effect).toContain("await flushCanvasStorePersistence();");
        expect(effect).toContain('console.error("离开画布时保存失败"');
    });

    test("non-ref editor state is captured in a layout effect, not during render", () => {
        expect(lifecycle).toMatch(/useLayoutEffect\(\(\) => \{\s*if \(!projectLoaded \|\| editorProjectIdRef\.current !== projectId\) return;\s*leaveFlushStateRef\.current = \{ chatSessions, activeChatId, canvasAppearance, backgroundMode, showImageInfo \};/);
    });
});
