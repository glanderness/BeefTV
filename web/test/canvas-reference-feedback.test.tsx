import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CanvasReferenceFeedback } from "../src/components/canvas/canvas-reference-feedback";
import type { CanvasReferenceIssue } from "../src/lib/canvas/canvas-reference-issues";

function makeIssues(count: number, invalidCount = 0): CanvasReferenceIssue[] {
    return Array.from({ length: count }, (_, idx) => {
        const missing = idx < invalidCount;
        return {
            token: missing ? `@[node:missing-${idx + 1}]` : `@[node:ref-${idx + 1}]`,
            title: missing ? "已失效的节点引用" : `参考图 ${idx + 1}`,
            reason: missing ? "引用的素材不可用，请重新选择" : "未连接到当前生成节点",
            ...(missing ? {} : { nodeId: `ref-${idx + 1}` }),
        };
    });
}

describe("CanvasReferenceFeedback", () => {
    test("renders list expanded when there are 2 or fewer issues", () => {
        const html = renderToStaticMarkup(
            <CanvasReferenceFeedback
                issues={makeIssues(2, 1)}
                pending={false}
                checkFailed={false}
                onRetry={() => {}}
                onLocate={() => {}}
                onReplace={() => {}}
                onRemoveInvalid={() => {}}
            />,
        );
        expect(html).toContain("2 处引用待处理（1 处失效，1 处未连线）");
        expect(html).toContain("删除 1 处失效引用");
        expect(html).toContain("<ul");
        expect(html).toContain("thin-scrollbar");
        expect(html).not.toContain("展开查看");
    });

    test("collapses list by default when there are more than 2 issues and offers one-click cleanup", () => {
        const html = renderToStaticMarkup(
            <CanvasReferenceFeedback
                issues={makeIssues(10, 4)}
                pending={false}
                checkFailed={false}
                onRetry={() => {}}
                onLocate={() => {}}
                onReplace={() => {}}
                onRemoveInvalid={() => {}}
            />,
        );
        expect(html).toContain("10 处引用待处理（4 处失效，6 处未连线）");
        expect(html).toContain("删除 4 处失效引用");
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain("展开查看");
        expect(html).not.toContain("<ul");
    });
});
