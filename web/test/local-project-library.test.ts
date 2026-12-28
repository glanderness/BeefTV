import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { formatLibraryTime } from "../src/components/canvas/library-card-shell";

test("library times use local calendar days and include the year across year boundaries", () => {
    const now = new Date(2026, 0, 2, 10, 30);
    expect(formatLibraryTime(new Date(2026, 0, 2, 10, 30), now)).toBe("刚刚编辑");
    expect(formatLibraryTime(new Date(2026, 0, 2, 9, 31), now)).toBe("59 分钟前");
    expect(formatLibraryTime(new Date(2026, 0, 2, 9, 30), now)).toBe("今天 09:30");
    expect(formatLibraryTime(new Date(2026, 0, 1, 23, 59), now)).toBe("昨天 23:59");
    expect(formatLibraryTime(new Date(2025, 11, 31), now)).toBe("2025年12月31日");
});

const libraryPage = readFileSync(new URL("../src/pages/canvas/index.tsx", import.meta.url), "utf8");
const card = readFileSync(new URL("../src/components/canvas/canvas-folder-card.tsx", import.meta.url), "utf8");
const recycleBin = readFileSync(new URL("../src/components/canvas/recycle-bin-dialog.tsx", import.meta.url), "utf8");
const exportService = readFileSync(new URL("../src/lib/canvas/canvas-export.ts", import.meta.url), "utf8");
const exportTypes = readFileSync(new URL("../src/types/canvas-export.ts", import.meta.url), "utf8");
const restoreService = readFileSync(new URL("../src/lib/canvas/canvas-archive-restore.ts", import.meta.url), "utf8");
const deleteDialog = readFileSync(new URL("../src/components/canvas/canvas-delete-projects-dialog.tsx", import.meta.url), "utf8");
const lifecycle = readFileSync(new URL("../src/pages/canvas/use-canvas-project-lifecycle.ts", import.meta.url), "utf8");

test("local project library exposes the complete local workspace lifecycle", () => {
    expect(libraryPage).toContain("useCanvasStore");
    expect(libraryPage).toContain("beginLocalCanvasProject");
    expect(libraryPage).toContain("新建项目");
    expect(libraryPage).toContain("回收站");
    expect(libraryPage).toContain("导入");
    expect(libraryPage).toContain("exportCanvasProjects");
    expect(libraryPage).toContain("搜索项目");
    expect(libraryPage).toContain("createCanvasLibraryFolder(");
    expect(libraryPage).toContain("未命名项目");
    expect(libraryPage).toContain("命名项目");
    expect(libraryPage).not.toContain('title={editingFolderId ? "重命名文件夹" : "新建文件夹"}');
    expect(libraryPage).toContain('const visibleFolders = !archivedView && effectiveFolderFilter === "all" ? folders : [];');
    expect(libraryPage).toContain("archiveWorkspaceProjectWithToast");
    expect(libraryPage).toContain("已归档");
    expect(libraryPage).not.toContain("window.prompt(\"文件夹名称\"");
    expect(card).toContain("重命名");
    expect(card).toContain("移入项目");
    expect(card).toContain("创建副本");
    expect(card).toContain("删除");
    expect(recycleBin).toContain("恢复到项目列表");
    expect(recycleBin).not.toContain('import.meta.env.VITE_CANVAS_LOCAL_MODE !== "false"');
    expect(exportService).toContain("folders?: CanvasFolder[]");
    expect(exportService).toContain("projectFolderIds");
    expect(libraryPage).toContain("restoreCanvasArchive(file");
    expect(restoreService).toContain("folderIdMap");
    expect(restoreService).toContain("data.folders || []");
    expect(exportTypes).toContain("CanvasFolder & { coverPath?: string");
    expect(deleteDialog).not.toContain('import.meta.env.VITE_CANVAS_LOCAL_MODE !== "false"');
    expect(deleteDialog).toContain("deleteWorkspaceCanvasProjects");
    expect(lifecycle).toContain("renameCurrentProject");
    expect(libraryPage).toContain("duplicateWorkspaceCanvasProject");
    expect(libraryPage).toContain("deleteWorkspaceProjectFolder");
});
