import { beforeEach, describe, expect, it } from "bun:test";

import { dismissWorkspaceArchiveToast, showWorkspaceArchiveToast } from "@/components/layout/workspace-archive-toast";
import { sameCanvasContent, sameCanvasDocument } from "@/lib/canvas/canvas-content";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";

function makeProject(overrides: Partial<CanvasProject> & { id: string }): CanvasProject {
    return {
        id: overrides.id,
        revision: 1,
        workspaceProjectId: overrides.workspaceProjectId ?? overrides.id,
        title: overrides.title ?? "测试项目",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-05T10:00:00.000Z",
        archivedAt: overrides.archivedAt,
        nodes: [],
        connections: [],
        chatSessions: [],
        activeChatId: null,
        backgroundMode: "dark",
        showImageInfo: false,
        viewport: { x: 0, y: 0, k: 1 },
        directorScenes: [],
    };
}

describe("canvas project archive metadata", () => {
    beforeEach(() => {
        useCanvasStore.setState({ projects: [], folders: [], hydrated: true });
    });

    it("setProjectsArchived updates and clears archivedAt across workspace siblings without altering updatedAt", () => {
        const root = makeProject({ id: "ws-1", workspaceProjectId: "ws-1", title: "分镜总表" });
        const child = makeProject({ id: "ws-1-b", workspaceProjectId: "ws-1", title: "分镜第二幕" });
        const other = makeProject({ id: "ws-2", workspaceProjectId: "ws-2", title: "另一个项目" });
        useCanvasStore.setState({ projects: [root, child, other] });

        const stamp = "2026-12-07T03:00:00.000Z";
        useCanvasStore.getState().setProjectsArchived(["ws-1", "ws-1-b"], stamp);

        const afterArchive = useCanvasStore.getState().projects;
        expect(afterArchive.find((p) => p.id === "ws-1")?.archivedAt).toBe(stamp);
        expect(afterArchive.find((p) => p.id === "ws-1-b")?.archivedAt).toBe(stamp);
        expect(afterArchive.find((p) => p.id === "ws-1")?.updatedAt).toBe(root.updatedAt);
        expect(afterArchive.find((p) => p.id === "ws-2")?.archivedAt).toBeUndefined();

        useCanvasStore.getState().setProjectsArchived(["ws-1", "ws-1-b"], null);
        const afterRestore = useCanvasStore.getState().projects;
        expect(afterRestore.find((p) => p.id === "ws-1")?.archivedAt).toBeUndefined();
        expect(afterRestore.find((p) => p.id === "ws-1-b")?.archivedAt).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(afterRestore.find((p) => p.id === "ws-1")!, "archivedAt")).toBe(false);
    });

    it("treats archivedAt as server-owned lifecycle metadata rather than a canvas document edit", () => {
        const active = makeProject({ id: "c1" });
        const archived = makeProject({ id: "c1", archivedAt: "2026-12-07T03:00:00.000Z" });
        expect(sameCanvasContent(active, archived)).toBe(true);
        expect(sameCanvasDocument(active, archived)).toBe(true);
    });

    it("shows and dismisses floating archive toast safely without DOM", () => {
        expect(() => {
            showWorkspaceArchiveToast({ kind: "archived", title: "预告片项目" });
            dismissWorkspaceArchiveToast();
        }).not.toThrow();
    });
});
