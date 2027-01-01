import { l, useI18n } from "@/i18n";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { AlertCircle, ChevronDown, LoaderCircle } from "lucide-react";
import { buildAssetMentionReferences, getBatchInheritedRootId, referencedAssetIdsInPrompt, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { canvasReferenceIssues, type CanvasReferenceIssue } from "@/lib/canvas/canvas-reference-issues";
import { loadWorkspaceAssetsForUse, WorkspaceAssetUnavailableError } from "@/services/workspace-asset-read";
import { useAssetStore } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { inspectNodeGenerationMentions } from "./canvas-node-generation";
import "./canvas-reference-feedback.css";

const EMPTY_REFERENCES: CanvasResourceReference[] = [];
const EMPTY_ISSUES: CanvasReferenceIssue[] = [];
const DEFAULT_EXPANDED_ISSUE_LIMIT = 2;

export function useCanvasReferenceCheck(nodeId: string, prompt: string, references: CanvasResourceReference[], nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const assets = useAssetStore((state) => state.assets);
    const selectedIdsKey = referencedAssetIdsInPrompt(prompt).join("\x00");
    const selectedIds = useMemo(() => selectedIdsKey ? selectedIdsKey.split("\x00") : [], [selectedIdsKey]);
    const missingIds = useMemo(() => selectedIds.filter((id) => !assets.some((asset) => asset.id === id)), [assets, selectedIds]);
    const lookup = useQuery({
        queryKey: ["canvas-explicit-reference-check", missingIds],
        enabled: missingIds.length > 0,
        retry: false,
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        queryFn: async () => {
            const unavailable: string[] = [];
            let remaining = missingIds;
            while (remaining.length) {
                try { await loadWorkspaceAssetsForUse(remaining); break; }
                catch (error) {
                    if (!(error instanceof WorkspaceAssetUnavailableError)) throw error;
                    unavailable.push(...error.assetIds);
                    const next = remaining.filter((id) => !error.assetIds.includes(id));
                    if (next.length === remaining.length) throw error;
                    remaining = next;
                }
            }
            return unavailable;
        },
    });
    const pending = missingIds.length > 0 && lookup.isPending;
    const selectedReferences = useMemo(
        () => selectedIds.length ? buildAssetMentionReferences(assets.filter((asset) => selectedIds.includes(asset.id))) : EMPTY_REFERENCES,
        [assets, selectedIds],
    );
    const connectedNodeIds = useMemo(() => {
        const incoming = new Map<string, string[]>();
        for (const c of connections) {
            const list = incoming.get(c.toNodeId) || [];
            list.push(c.fromNodeId);
            incoming.set(c.toNodeId, list);
        }
        const direct = new Set(incoming.get(nodeId) || []);
        const nodeById = new Map(nodes.map((item) => [item.id, item]));
        const batchRootId = getBatchInheritedRootId(nodeId, nodes, connections);
        if (batchRootId) {
            const rootUpstream = incoming.get(batchRootId) || [];
            for (const upstreamId of rootUpstream) {
                if (upstreamId !== nodeId) direct.add(upstreamId);
                if (nodeById.get(upstreamId)?.type === CanvasNodeType.Config) {
                    for (const configUpstreamId of incoming.get(upstreamId) || []) {
                        if (configUpstreamId !== nodeId) direct.add(configUpstreamId);
                    }
                }
            }
        }
        for (const id of [...direct]) {
            if (nodeById.get(id)?.type === CanvasNodeType.Config) {
                for (const upstreamId of incoming.get(id) || []) {
                    if (upstreamId !== nodeId) direct.add(upstreamId);
                }
            }
        }
        return direct;
    }, [connections, nodeId, nodes]);
    const unresolvedTokens = useMemo(() => inspectNodeGenerationMentions(nodeId, nodes, connections, prompt, assets).unresolved, [nodeId, nodes, connections, prompt, assets]);
    const issues = useMemo(() => {
        const unchecked = missingIds.filter((id) => !lookup.data?.includes(id));
        const unresolved = unresolvedTokens.filter((token) => !unchecked.some((id) => token === `@[asset:${id}]`));
        if (!unresolved.length) return EMPTY_ISSUES;
        return canvasReferenceIssues(unresolved, [...references, ...selectedReferences], nodes, connectedNodeIds);
    }, [connectedNodeIds, lookup.data, missingIds, nodes, references, selectedReferences, unresolvedTokens]);
    return {
        issues,
        selectedReferences,
        pending,
        checkFailed: missingIds.length > 0 && lookup.isError,
        retry: () => void lookup.refetch(),
    };
}

export function CanvasReferenceFeedback({ issues, pending, checkFailed, onRetry, onLocate, onReplace, onLocateNode, onRemoveInvalid }: {
    issues: CanvasReferenceIssue[];
    pending: boolean;
    checkFailed: boolean;
    onRetry: () => void;
    onLocate: (issue: CanvasReferenceIssue) => void;
    onReplace: (issue: CanvasReferenceIssue) => void;
    onLocateNode?: (nodeId: string) => void;
    onRemoveInvalid?: (tokens: string[]) => void;
}) {
    useI18n();
    const collapsible = issues.length > DEFAULT_EXPANDED_ISSUE_LIMIT;
    const [expanded, setExpanded] = useState(false);
    useEffect(() => {
        if (!collapsible) setExpanded(false);
    }, [collapsible]);
    const invalidTokens = useMemo(() => issues.filter((issue) => !issue.nodeId).map((issue) => issue.token), [issues]);
    const disconnectedCount = issues.length - invalidTokens.length;
    const summaryLabel = invalidTokens.length && disconnectedCount
        ? l(`${issues.length} 处引用待处理（${invalidTokens.length} 处失效，${disconnectedCount} 处未连线）`, `${issues.length} references need attention (${invalidTokens.length} broken, ${disconnectedCount} unlinked)`)
        : l(`生成前请修正 ${issues.length} 处引用`, `Fix ${issues.length} reference${issues.length === 1 ? "" : "s"} before generating`);
    const showList = !collapsible || expanded;

    return <div className="canvas-reference-feedback" data-canvas-no-drag data-canvas-no-zoom>
        {pending ? <p role="status"><LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />{l("正在检查参考素材…", "Checking references…")}</p> : null}
        {checkFailed ? <p role="status">{l("暂时无法检查素材。", "Unable to check references right now. ")}<button type="button" onClick={onRetry}>{l("重新检查", "Retry")}</button></p> : null}
        {issues.length ? <section aria-label={l("需要修正的引用", "References to fix")}>
            <div className="canvas-reference-feedback-header">
                <p role="alert"><AlertCircle className="size-3 shrink-0" aria-hidden />{summaryLabel}</p>
                <div className="canvas-reference-feedback-header-actions">
                    {invalidTokens.length && onRemoveInvalid ? (
                        <button type="button" onClick={() => onRemoveInvalid(invalidTokens)}>
                            {l(`删除 ${invalidTokens.length} 处失效引用`, `Remove ${invalidTokens.length} broken`)}
                        </button>
                    ) : null}
                    {collapsible ? (
                        <button
                            type="button"
                            className="canvas-reference-feedback-toggle"
                            aria-expanded={expanded}
                            onClick={() => setExpanded((current) => !current)}
                        >
                            <span>{expanded ? l("收起", "Collapse") : l("展开查看", "Show all")}</span>
                            <ChevronDown className={`size-3 transition-transform duration-150 ${expanded ? "rotate-180" : ""}`} aria-hidden />
                        </button>
                    ) : null}
                </div>
            </div>
            {showList ? <ul className="thin-scrollbar">{issues.map((issue) => <li key={issue.token}>
                <div className="min-w-0 flex-1"><strong>{issue.title}</strong><span>{issue.reason}</span></div>
                <div className="canvas-reference-feedback-actions">
                    <button type="button" onClick={() => onLocate(issue)}>{l("定位引用", "Locate ref")}</button>
                    {issue.nodeId && onLocateNode ? <button type="button" onClick={() => onLocateNode(issue.nodeId!)}>{l("定位节点", "Locate node")}</button> : null}
                    <button type="button" onClick={() => onReplace(issue)}>{l("重新选择", "Reselect")}</button>
                    {!issue.nodeId && onRemoveInvalid ? <button type="button" onClick={() => onRemoveInvalid([issue.token])}>{l("移除", "Remove")}</button> : null}
                </div>
            </li>)}</ul> : null}
        </section> : null}
    </div>;
}
