import { describe, expect, test } from "bun:test";

import { groupCloudSyncCanvases } from "@/components/cloud-sync/cloud-sync-project-groups";
import type { CloudSyncCanvasItem } from "@/services/api/cloud-sync";

function makeCanvas(overrides: Partial<CloudSyncCanvasItem> & Pick<CloudSyncCanvasItem, "canvasId" | "title">): CloudSyncCanvasItem {
    return {
        syncState: "synced",
        localExists: true,
        cloudExists: true,
        localRevision: 1,
        cloudRevision: 1,
        lastSyncedCloudRev: 1,
        lastSyncedLocalRev: 1,
        resourceCount: 0,
        ...overrides,
    };
}

describe("groupCloudSyncCanvases", () => {
    test("按项目分组并对中文集数进行自然排序，未分组画布单独归类", () => {
        const result = groupCloudSyncCanvases([
            makeCanvas({
                canvasId: "ep-10",
                title: "第 10 集",
                folderId: "proj-a",
                folderName: "星河短剧",
                localExists: true,
                cloudExists: true,
                localUpdatedAt: "2026-06-01T10:00:00Z",
            }),
            makeCanvas({
                canvasId: "ep-2",
                title: "第 02 集",
                folderId: "proj-a",
                folderName: "星河短剧",
                localExists: false,
                cloudExists: true,
                syncState: "cloud_only",
                cloudUpdatedAt: "2026-06-01T12:00:00Z",
            }),
            makeCanvas({
                canvasId: "ep-1",
                title: "第 01 集",
                folderId: "proj-a",
                folderName: "星河短剧",
                localExists: true,
                cloudExists: false,
                syncState: "local_only",
                localUpdatedAt: "2026-06-01T09:00:00Z",
            }),
            makeCanvas({
                canvasId: "solo-old",
                title: "草稿 A",
                localUpdatedAt: "2026-06-01T08:00:00Z",
            }),
            makeCanvas({
                canvasId: "solo-new",
                title: "草稿 B",
                cloudUpdatedAt: "2026-06-01T15:00:00Z",
            }),
        ]);

        expect(result.projectGroups).toHaveLength(1);
        const group = result.projectGroups[0];
        expect(group.folderId).toBe("proj-a");
        expect(group.folderName).toBe("星河短剧");
        expect(group.canvases.map((item) => item.title)).toEqual(["第 01 集", "第 02 集", "第 10 集"]);
        expect(group.localCanvasIds).toEqual(["ep-1", "ep-10"]);
        expect(group.cloudCanvasIds).toEqual(["ep-2", "ep-10"]);
        expect(group.latestUpdatedAtMs).toBe(Date.parse("2026-06-01T12:00:00Z"));

        expect(result.ungrouped.map((item) => item.canvasId)).toEqual(["solo-new", "solo-old"]);
    });

    test("多个项目按最近更新时间降序排列，并优先选用最新非空项目名称", () => {
        const result = groupCloudSyncCanvases([
            makeCanvas({
                canvasId: "old-ep",
                title: "第 1 集",
                folderId: "proj-old",
                folderName: "旧项目",
                localUpdatedAt: "2026-05-01T08:00:00Z",
            }),
            makeCanvas({
                canvasId: "new-ep-1",
                title: "第 2 集",
                folderId: "proj-new",
                folderName: "旧名",
                localUpdatedAt: "2026-06-02T08:00:00Z",
            }),
            makeCanvas({
                canvasId: "new-ep-2",
                title: "第 10 集",
                folderId: "proj-new",
                folderName: "最新项目名",
                cloudUpdatedAt: "2026-06-03T08:00:00Z",
            }),
            makeCanvas({
                canvasId: "unnamed-ep",
                title: "分镜",
                folderId: "proj-unnamed",
                folderName: "",
                localUpdatedAt: "2026-04-01T08:00:00Z",
            }),
        ]);

        expect(result.projectGroups.map((g) => g.folderId)).toEqual(["proj-new", "proj-old", "proj-unnamed"]);
        expect(result.projectGroups[0].folderName).toBe("最新项目名");
        expect(result.projectGroups[2].folderName).toBe("未命名项目");
    });

    test("空列表返回空分组", () => {
        expect(groupCloudSyncCanvases([])).toEqual({ projectGroups: [], ungrouped: [] });
    });

    test("混合同步状态项目精确筛选可上传与可拉取画布 ID", () => {
        const result = groupCloudSyncCanvases([
            makeCanvas({ canvasId: "ep-6", title: "第 06 集", folderId: "proj-mix", folderName: "混合项目", syncState: "diverged", localExists: true, cloudExists: true }),
            makeCanvas({ canvasId: "ep-1", title: "第 01 集", folderId: "proj-mix", folderName: "混合项目", syncState: "synced", localExists: true, cloudExists: true }),
            makeCanvas({ canvasId: "ep-2", title: "第 02 集", folderId: "proj-mix", folderName: "混合项目", syncState: "ahead", localExists: true, cloudExists: true }),
            makeCanvas({ canvasId: "ep-3", title: "第 03 集", folderId: "proj-mix", folderName: "混合项目", syncState: "local_only", localExists: true, cloudExists: false }),
            makeCanvas({ canvasId: "ep-4", title: "第 04 集", folderId: "proj-mix", folderName: "混合项目", syncState: "behind", localExists: true, cloudExists: true }),
            makeCanvas({ canvasId: "ep-5", title: "第 05 集", folderId: "proj-mix", folderName: "混合项目", syncState: "cloud_only", localExists: false, cloudExists: true }),
        ]);

        expect(result.projectGroups).toHaveLength(1);
        const group = result.projectGroups[0];
        expect(group.localCanvasIds).toEqual(["ep-1", "ep-2", "ep-3", "ep-4", "ep-6"]);
        expect(group.cloudCanvasIds).toEqual(["ep-1", "ep-2", "ep-4", "ep-5", "ep-6"]);
        expect(group.pushableCanvasIds).toEqual(["ep-2", "ep-3", "ep-6"]);
        expect(group.pullableCanvasIds).toEqual(["ep-4", "ep-5", "ep-6"]);
    });
});
