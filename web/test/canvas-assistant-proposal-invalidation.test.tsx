import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasAssistantTurnView } from "@/pages/canvas/canvas-assistant-turn";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { AssistantTurn } from "@/services/api/agent-assistant";

const turn: AssistantTurn = { turnId: "source", userText: "制作首帧", selectedNodeIds: [], reply: "方案已准备好", toolCalls: [], change: null,
    proposals: [{ proposalId: "p1", kind: "image", nodeIds: ["source"], model: "图片模型" }], error: null, cancelled: false, createdAt: "2026-10-18" };
const startedNodes: CanvasNodeData[] = [{ id: "result", type: CanvasNodeType.Image, title: "首帧", position: { x: 0, y: 0 }, width: 100, height: 100,
    metadata: { taskClientOperationId: "proposal:p1:source", taskStatus: "running", status: "loading" } }];
function render(proposalsInvalidated: boolean, started = false, generationDisabled = false) {
    return renderToStaticMarkup(<CanvasAssistantTurnView turn={{ ...turn, proposalsInvalidated }} dismissedScriptProposals={new Set()}
        nodes={started ? startedNodes : undefined} generationDisabled={generationDisabled} onLocate={() => {}} onDismissScriptProposal={() => {}} />);
}
test("historical unstarted cards are read-only archived, while existing outputs remain available", () => {
    const expired = render(true);
    expect(expired).toContain("已失效，请让助手重新提出生成方案。");
    expect(expired).not.toContain("确认后开始，按所选渠道计费");
    expect(expired).not.toMatch(/<button\b[^>]*>[\s\S]*?生成<\/span>/);
    const started = render(true, true);
    expect(started).toContain("生成中");
    expect(started).not.toContain("已失效");
});
test("unstarted legacy cards show neutral archived copy when valid and never render generate or dismiss buttons", () => {
    const archived = render(false);
    expect(archived).toContain("已归档");
    expect(archived).toContain("旧版生成方案已归档，不再提供确认按钮；如需生成请在对话中重新发起。");
    expect(archived).not.toContain("已失效，请让助手重新提出生成方案。");
    expect(archived).not.toContain("确认后开始，按所选渠道计费");
    expect(archived).not.toContain(">生成<");
    expect(archived).not.toContain(">先不用<");
});
