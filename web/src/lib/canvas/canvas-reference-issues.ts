import { canvasGenerationMentionMatches, canonicalizeCanvasMediaSlotKind, canvasResourceMentionToken, type CanvasResourceReference } from "./canvas-resource-references";

export type CanvasReferenceIssue = {
    token: string;
    title: string;
    reason: string;
    nodeId?: string;
};

export type CanvasReferenceAction = { type: "locate" | "replace"; token: string; key: number };

export function canvasReferenceIssues(
    unresolvedTokens: string[],
    references: CanvasResourceReference[],
    nodes: { id: string; title: string }[] = [],
    connectedNodeIds?: ReadonlySet<string>,
) {
    const issues: CanvasReferenceIssue[] = [];
    for (const token of new Set(unresolvedTokens)) {
        const match = canvasGenerationMentionMatches(token)[0];
        if (!match) continue;
        const node = match[1] === "node" ? nodes.find((item) => item.id === match[2]) : undefined;
        const reference = references.find((item) => canvasResourceMentionToken(item) === token);
        const connectedWithoutOutput = Boolean(node && (reference?.active || connectedNodeIds?.has(node.id)));
        issues.push({
            token,
            title: node?.title || reference?.title || (match[3]
                ? `${canonicalizeCanvasMediaSlotKind(match[3])}${match[4]}`
                : match[1] === "asset"
                  ? `素材库引用 ${issues.filter((item) => item.token.startsWith("@[asset:")).length + 1}`
                  : match[1] === "external"
                    ? `外部素材引用 ${issues.filter((item) => item.token.startsWith("@[external:")).length + 1}`
                    : "已失效的节点引用"),
            reason: node
                ? connectedWithoutOutput
                    ? "上游节点尚未生成内容，请先生成该节点"
                    : "未连接到当前生成节点"
                : "引用的素材不可用，请重新选择",
            ...(node ? { nodeId: node.id } : {}),
        });
    }
    return issues;
}

/** Replace only this explicit binding, including repeated uses, preserving all other text. */
export function replaceCanvasReferenceToken(prompt: string, token: string, replacement: string) {
    let next = prompt;
    for (const match of canvasGenerationMentionMatches(prompt).reverse()) {
        if (match[0] !== token) continue;
        next = next.slice(0, match.index) + replacement + next.slice((match.index || 0) + token.length);
    }
    return next;
}

/** Remove specified mention tokens while preserving surrounding prose, indentation, and line breaks. */
export function removeCanvasReferenceTokens(prompt: string, tokens: readonly string[]) {
    if (!tokens.length) return prompt;
    const targets = new Set(tokens);
    let next = prompt;
    let changed = false;
    for (const match of canvasGenerationMentionMatches(prompt).reverse()) {
        if (!targets.has(match[0])) continue;
        let start = match.index || 0;
        let end = start + match[0].length;
        // Trim only horizontal whitespace adjacent to the removed token so unrelated lines stay untouched.
        while (start > 0 && (next[start - 1] === " " || next[start - 1] === "\t") && end < next.length && (next[end] === " " || next[end] === "\t")) {
            end += 1;
        }
        if (end < next.length && /[，。！？；：、,.!?;:]/.test(next[end])) {
            while (start > 0 && (next[start - 1] === " " || next[start - 1] === "\t")) start -= 1;
        } else if (start === 0 || next[start - 1] === "\n") {
            while (end < next.length && (next[end] === " " || next[end] === "\t")) end += 1;
        } else if (end === next.length || next[end] === "\n") {
            while (start > 0 && (next[start - 1] === " " || next[start - 1] === "\t")) start -= 1;
        }
        next = next.slice(0, start) + next.slice(end);
        changed = true;
    }
    return changed ? next : prompt;
}
