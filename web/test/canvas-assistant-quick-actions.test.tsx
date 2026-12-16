import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CanvasAssistantQuickActions,
    deriveAssistantQuickActions,
} from "@/pages/canvas/canvas-assistant-quick-actions";

describe("deriveAssistantQuickActions", () => {
    test("offers upload, assets, hero generation, and voice choices when agent asks for missing hero image and audio preference", () => {
        const actions = deriveAssistantQuickActions({
            reply: "请把主角参考图上传到画布，或者先用生图给你出一条定妆图当锚点；另外原片带人声，要不要保留原片原声还是改成中文配音？",
        });

        const ids = actions.map((item) => item.id);
        expect(ids).toContain("quick-upload");
        expect(ids).toContain("quick-assets");
        expect(ids).toContain("quick-generate-anchor");
        expect(ids).toContain("quick-keep-audio");

        const markup = renderToStaticMarkup(
            <CanvasAssistantQuickActions
                actions={actions}
                onAttachFiles={() => {}}
                onOpenAssets={() => {}}
                onReply={() => {}}
            />,
        );
        expect(markup).toContain("上传参考素材");
        expect(markup).toContain("从资产库选择");
        expect(markup).toContain("先帮我生成定妆图");
        expect(markup).toContain("保留原片原声");
    });

    test("adapts file accept filter for talking-head video requests and skips completed turns with pending proposals", () => {
        const videoActions = deriveAssistantQuickActions({
            reply: "请上传你的口播原片视频，收到后立刻为你免费去气口并补 B-Roll。",
        });
        const uploadAction = videoActions.find((item) => item.kind === "upload");
        expect(uploadAction?.kind === "upload" ? uploadAction.accept : "").toBe("video/*");
        expect(uploadAction?.label).toBe("上传口播视频");

        expect(deriveAssistantQuickActions({
            reply: "请上传主角参考图",
            hasPendingProposals: true,
        })).toEqual([]);

        expect(deriveAssistantQuickActions({
            reply: "已经为你生成好了成片节点，可以直接点击查看。",
        })).toEqual([]);
    });
});
