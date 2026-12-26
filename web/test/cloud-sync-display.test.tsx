import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CloudSyncCanvasList, CloudSyncCanvasRow } from "@/components/cloud-sync/CloudSyncCanvasList";
import { CloudSyncPreferencesStrip } from "@/components/cloud-sync/CloudSyncPreferencesStrip";
import { groupCloudSyncCanvases } from "@/components/cloud-sync/cloud-sync-project-groups";
import type { CloudSyncCanvasItem } from "@/services/api/cloud-sync";

const noop = () => {};
const controls = {
    busyKey: null, activeRevisionCanvasId: null, confirmDeleteCanvasId: null,
    onPushCanvas: noop, onPullCanvas: noop, onToggleRevisions: noop, onRequestDeleteCanvas: noop,
    onCancelDeleteCanvas: noop, onConfirmDeleteCanvas: noop,
};
const draft: CloudSyncCanvasItem = {
    canvasId: "a", title: "分镜草稿", folderId: "p", folderName: "短片", localExists: true, localRevision: 2,
    syncState: "local_only", cloudExists: false, cloudRevision: 0, lastSyncedCloudRev: 0, lastSyncedLocalRev: 0, resourceCount: 0,
};

describe("云同步展示", () => {
    test("当前画布只显示一次，所在项目仍支持整组上传", () => {
        const groups = groupCloudSyncCanvases([draft, { ...draft, canvasId: "b", title: "片头" }]);
        const html = renderToStaticMarkup(
            <>
                <CloudSyncCanvasRow {...controls} item={draft} isCurrent />
                <CloudSyncCanvasList {...groups} currentCanvasId="a" busyKey={null} canWrite
                    onPushProject={noop} onPullProject={noop}
                    renderRow={item => <CloudSyncCanvasRow key={item.canvasId} {...controls} item={item} />} />
            </>,
        );
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain(">片头<");
        expect(html.match(/>分镜草稿</g)).toHaveLength(1);
        expect(html).toContain('aria-label="批量上传项目（2 个画布，含当前）"');
        expect(html).toContain('aria-label="上传「分镜草稿」"');
        expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/未上传|本地 v|上传项目/);
        expect(html).not.toContain("拉取");
    });

    test("项目只有置顶的当前画布时，保留项目操作但不提供空折叠按钮", () => {
        const html = renderToStaticMarkup(
            <CloudSyncCanvasList {...groupCloudSyncCanvases([draft])} currentCanvasId="a" busyKey={null} canWrite
                onPushProject={noop} onPullProject={noop} renderRow={item => item.title} />,
        );
        expect(html).not.toContain("aria-controls");
        expect(html).not.toContain("分镜草稿");
        expect(html).toContain("批量上传项目（1 个画布，含当前）");
    });

    test("仅云端画布按需展开历史，未展开时不渲染版本内容", () => {
        const item = { ...draft, localExists: false, cloudExists: true, syncState: "cloud_only" as const };
        const render = (id: string | null) => renderToStaticMarkup(
            <CloudSyncCanvasRow {...controls} item={item} activeRevisionCanvasId={id}>历史记录</CloudSyncCanvasRow>,
        );
        expect(render(null)).not.toContain("历史记录");
        expect(render("a")).toContain("历史记录");
        expect(render("a")).toContain("拉取");
        expect(render("a")).not.toContain("上传");
    });

    test("根据同步方向展示主操作，版本与设备默认不显示", () => {
        const render = (syncState: CloudSyncCanvasItem["syncState"]) => renderToStaticMarkup(
            <CloudSyncCanvasRow {...controls} item={{
                ...draft, cloudExists: true, cloudRevision: 2, syncState, lastDeviceName: "测试设备",
            }} />,
        );
        expect(render("synced")).toContain('aria-label="分镜草稿，已同步，更多操作"');
        expect(render("synced").replace(/<[^>]+>/g, "")).toBe("分镜草稿");
        expect(render("ahead")).toContain('aria-label="上传「分镜草稿」"');
        expect(render("behind")).toContain('aria-label="拉取「分镜草稿」"');
        expect(render("diverged").replace(/<[^>]+>/g, "")).toContain("双端均有改动");
    });

    test("只读空间不保留可提交的删除确认，仍可拉取已有备份", () => {
        const html = renderToStaticMarkup(
            <CloudSyncCanvasRow {...controls} confirmDeleteCanvasId="a" canWrite={false}
                item={{ ...draft, cloudExists: true, syncState: "behind" }} />,
        );
        expect(html).not.toContain("确认移除云端");
        expect(html).toContain("拉取「分镜草稿」");
    });

    test("偏好冲突只显示一次，仍保留双向操作", () => {
        const html = renderToStaticMarkup(
            <CloudSyncPreferencesStrip visible initialStatus={{
                connected: true, syncState: "diverged", localHash: "", cloudExists: true, cloudRevision: 2,
                cloudHash: "", lastSyncedRevision: 1, hasInstructions: false, promptCount: 0,
            }} />,
        );
        expect(html.match(/双端均有改动/g)).toHaveLength(1);
        expect(html).toContain("上传偏好");
        expect(html).toContain("拉取偏好");
    });

    test("本地偏好保留可展开的安全提示，首次上传前隐藏拉取操作", () => {
        const html = renderToStaticMarkup(
            <CloudSyncPreferencesStrip visible initialStatus={{
                connected: true, syncState: "local_only", localHash: "", cloudExists: false, cloudRevision: 0,
                cloudHash: "", lastSyncedRevision: 0, hasInstructions: true, promptCount: 1,
            }} />,
        );
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain("请勿在规则或指令中写入密钥");
        expect(html).toContain("上传偏好");
        expect(html).not.toContain("拉取偏好");
    });
});
