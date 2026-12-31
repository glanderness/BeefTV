import { useI18n } from "@/i18n";
import { Popover } from "@/components/ui/base/popover";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";

import { Check, ChevronDown, Layers, List, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useNavigate } from "react-router";

import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import {
    buildCapOptions,
    describeAssistantApproval,
    formatMandateCny,
    resolveSuggestedCap,
} from "@/pages/canvas/canvas-assistant-approval-card";
import type { AssistantPendingApproval, CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import type { BeefTVConnectionSummary } from "@/services/api/beeftv-connection";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { useWorkspaceMultiProjectStore } from "@/stores/use-workspace-multi-project-store";
import "./workspace-active-projects.css";
import "./workspace-approval-triage.css";
import { useFeedback } from "@/components/ui/product/feedback";

export const GLASS_POPOVER_CLASS_NAMES = {
    container: "workspace-glass-popover-container",
} as const;

export const GLASS_POPOVER_STYLES = {
    container: {
        background: "transparent",
        boxShadow: "none",
        padding: 0,
        border: 0,
    },
    content: {
        padding: 0,
    },
} as const;

export type ApprovalViewMode = "stack" | "list";

export function summarizeApprovalsBatch(
    items: readonly AssistantPendingApproval[],
    connection?: BeefTVConnectionSummary | null,
    localize: (zh: string, en: string) => string = (zh) => zh,
) {
    let totalQuotedCny = 0;
    let totalUnquotedCount = 0;
    for (const item of items) {
        if (typeof item.estimatedCny === "number" && Number.isFinite(item.estimatedCny) && item.estimatedCny > 0) {
            totalQuotedCny += item.estimatedCny;
        }
        if (typeof item.unquotedCount === "number" && Number.isFinite(item.unquotedCount) && item.unquotedCount > 0) {
            totalUnquotedCount += item.unquotedCount;
        }
    }
    const baseCost = totalQuotedCny > 0 ? formatMandateCny(totalQuotedCny, connection) : "";
    const compactCost = baseCost
        ? `${baseCost}${totalUnquotedCount > 0 ? "+" : ""}`
        : totalUnquotedCount > 0
            ? localize(`${totalUnquotedCount} 项无报价`, `${totalUnquotedCount} unestimated`)
            : "";
    const costSummary = baseCost
        ? localize(
            `约 ${baseCost}${totalUnquotedCount > 0 ? ` + ${totalUnquotedCount} 项无报价` : ""}`,
            `~${baseCost}${totalUnquotedCount > 0 ? ` + ${totalUnquotedCount} unestimated` : ""}`,
        )
        : totalUnquotedCount > 0
            ? localize(`${totalUnquotedCount} 项无报价`, `${totalUnquotedCount} unestimated`)
            : "";
    return {
        count: items.length,
        totalQuotedCny,
        totalUnquotedCount,
        compactCost,
        costSummary,
    };
}

export function useBatchDropdownDismiss(
    open: boolean,
    enabled: boolean,
    setOpen: (next: boolean) => void,
    menuRef: RefObject<HTMLDivElement | null>,
) {
    useEffect(() => {
        if (!enabled && open) {
            setOpen(false);
            return;
        }
        if (!open || !enabled) return;
        const onPointerDown = (event: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopImmediatePropagation();
                setOpen(false);
            }
        };
        document.addEventListener("mousedown", onPointerDown);
        // 捕获阶段优先拦截 Escape，确保先收起批量下拉菜单再由外层 Popover 响应第二次 Escape
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            document.removeEventListener("mousedown", onPointerDown);
            window.removeEventListener("keydown", onKeyDown, true);
        };
    }, [enabled, menuRef, open, setOpen]);
}

function formatApprovalPrice(
    item: AssistantPendingApproval,
    connection?: BeefTVConnectionSummary | null,
    localize: (zh: string, en: string) => string = (zh) => zh,
): string | null {
    const info = describeAssistantApproval(item, connection, localize);
    if (info.hasQuotedAmount && typeof item.estimatedCny === "number") {
        const base = formatMandateCny(item.estimatedCny, connection);
        return info.unquotedCount > 0 ? `${base}+` : base;
    }
    return info.badgeText;
}

export function useApprovalFeedbackActions() {
    const { message } = useFeedback();
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const decideApprovalInPlace = useWorkspaceMultiProjectStore((state) => state.decideApprovalInPlace);
    const decideAllApprovalsInPlace = useWorkspaceMultiProjectStore((state) => state.decideAllApprovalsInPlace);

    const decideOne = async (
        proposalId: string,
        decision: "approve" | "reject",
        createMandate?: CreateAssistantMandateInput,
    ) => {
        const result = await decideApprovalInPlace(
            proposalId,
            decision,
            createMandate ? { createMandate } : undefined,
        );
        if (!result.ok) {
            message.error("处理待确认项失败，请进入对应项目查看");
            return result;
        }
        if (!result.signaled) {
            message.warning(decision === "approve"
                ? "已记录确认，但后台助手未能自动唤醒，请打开对应项目查看"
                : "已记录拒绝，但后台助手未能自动唤醒，请打开对应项目查看");
            return result;
        }
        message.success(
            decision === "approve"
                ? result.mandate
                    ? `已开启预算内自动放行（上限 ${formatMandateCny(result.mandate.maxAmountCny, beefConnection)}），后台继续执行`
                    : "已放行，后台继续执行"
                : "已拒绝本次请求",
        );
        return result;
    };

    const decideAll = async (decision: "approve" | "reject") => {
        const result = await decideAllApprovalsInPlace(decision);
        if (result.total === 0) return result;
        if (result.failed > 0 && result.succeeded === 0) {
            message.error("批量处理失败，请进入对应项目查看");
            return result;
        }
        if (result.failed > 0) {
            message.warning(`已处理 ${result.succeeded} / ${result.total} 项，剩余项请进入对应项目查看`);
            return result;
        }
        if (result.unsignaled > 0) {
            message.warning(decision === "approve"
                ? `已记录全部 ${result.succeeded} 项确认，部分后台助手未能自动唤醒`
                : `已记录全部 ${result.succeeded} 项拒绝，部分后台助手未能自动唤醒`);
            return result;
        }
        message.success(decision === "approve"
            ? `已全部放行 ${result.succeeded} 项，后台继续执行`
            : `已全部拒绝 ${result.succeeded} 项`);
        return result;
    };

    return { decideOne, decideAll };
}

export function ApprovalAutoBudgetRow({
    approval,
    selectedCap,
    disabled,
    onSelectCap,
    onApproveMandate,
}: {
    approval: AssistantPendingApproval;
    selectedCap?: number;
    disabled?: boolean;
    onSelectCap?: (cap: number) => void;
    onApproveMandate: (mandate: CreateAssistantMandateInput) => void;
}) {
    const { l } = useI18n();
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const info = describeAssistantApproval(approval, beefConnection, l);
    if (info.isSingleCallApproval || approval.opName === "canvas.generation.order") return null;
    const suggestedCap = resolveSuggestedCap(approval.suggestedCapCny);
    const activeCap = selectedCap ?? suggestedCap;
    const capOptions = buildCapOptions(suggestedCap);
    return (
        <div className="workspace-approval-autobudget-row">
            <div className="workspace-approval-autobudget-caps" role="group" aria-label={l("自动放行预算上限", "Auto-approve budget cap")}>
                {capOptions.map((cap) => (
                    <button
                        key={cap}
                        type="button"
                        className="workspace-approval-cap-pill"
                        aria-pressed={activeCap === cap}
                        disabled={disabled}
                        onClick={() => onSelectCap?.(cap)}
                    >
                        {formatMandateCny(cap, beefConnection)}
                    </button>
                ))}
            </div>
            <button
                type="button"
                className="workspace-approval-autobudget-btn"
                disabled={disabled}
                onClick={() =>
                    onApproveMandate({
                        maxAmountCny: activeCap,
                        maxUnquotedCount: info.unquotedCount > 0 ? Math.max(4, info.unquotedCount) : 0,
                    })
                }
            >
                {l(`预算内自动放行（${formatMandateCny(activeCap, beefConnection)}）`, `Auto-approve (${formatMandateCny(activeCap, beefConnection)})`)}
            </button>
        </div>
    );
}

export function ApprovalBatchMenu({
    count,
    compactCost,
    disabled,
    onDecideAll,
}: {
    count: number;
    compactCost: string;
    disabled: boolean;
    onDecideAll: (decision: "approve" | "reject") => void;
}) {
    const { l } = useI18n();
    return (
        <div
            className="workspace-approval-batch-menu app-menu-surface workspace-popup-enter"
            role="menu"
            aria-label={l("批量审批菜单", "Batch approval menu")}
            onClick={(event) => event.stopPropagation()}
        >
            <button
                type="button"
                role="menuitem"
                className="workspace-approval-batch-item app-menu-row"
                disabled={disabled}
                onClick={() => onDecideAll("approve")}
            >
                <span className="workspace-approval-batch-label">{l("全部放行", "Approve all")}</span>
                <span className="workspace-approval-batch-meta">
                    {l(`${count} 项`, `${count} item${count === 1 ? "" : "s"}`)}{compactCost ? ` · ${compactCost}` : ""}
                </span>
            </button>
            <button
                type="button"
                role="menuitem"
                className="workspace-approval-batch-item app-menu-row"
                data-tone="danger"
                disabled={disabled}
                onClick={() => onDecideAll("reject")}
            >
                <span className="workspace-approval-batch-label">{l("全部拒绝", "Decline all")}</span>
                <span className="workspace-approval-batch-meta">{l(`${count} 项`, `${count} item${count === 1 ? "" : "s"}`)}</span>
            </button>
        </div>
    );
}

export function ApprovalBorderlessRows({
    items,
    decidingProposalIds,
    projectTitleOf,
    onOpenCanvas,
    onDecideOne,
}: {
    items: readonly AssistantPendingApproval[];
    decidingProposalIds: Record<string, boolean>;
    projectTitleOf: (canvasId?: string) => string;
    onOpenCanvas: (canvasId: string) => void;
    onDecideOne: (proposalId: string, decision: "approve" | "reject") => void;
}) {
    const { l } = useI18n();
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    return (
        <div className="workspace-approval-list-rows">
            {items.map((item, idx) => {
                const busy = Boolean(decidingProposalIds[item.proposalId]);
                const info = describeAssistantApproval(item, beefConnection, l);
                const kindLabel = info.kindLabels[0] || info.statusHeading;
                const priceText = formatApprovalPrice(item, beefConnection, l);
                const projectTitle = projectTitleOf(item.canvasId);
                return (
                    <div
                        key={item.proposalId}
                        className="workspace-approval-list-row"
                        data-first={idx === 0 ? "true" : "false"}
                        data-divider={idx > 0 ? "true" : "false"}
                    >
                        <div className="workspace-approval-row-top">
                            {item.canvasId ? (
                                <button
                                    type="button"
                                    className="workspace-approval-project-link"
                                    title={l(`打开画布：${projectTitle}`, `Open canvas: ${projectTitle}`)}
                                    onClick={() => onOpenCanvas(item.canvasId!)}
                                >
                                    <span className="workspace-approval-project-name">{projectTitle}</span>
                                    <span className="workspace-approval-kind">{kindLabel}</span>
                                </button>
                            ) : (
                                <span className="workspace-approval-project-link">
                                    <span className="workspace-approval-project-name">{projectTitle}</span>
                                    <span className="workspace-approval-kind">{kindLabel}</span>
                                </span>
                            )}
                            {priceText ? (
                                <span className="workspace-approval-price">{priceText}</span>
                            ) : null}
                        </div>
                        <div className="workspace-approval-row-bottom">
                            <span className="workspace-approval-summary" title={info.summaryLine}>
                                {info.summaryLine}
                            </span>
                            <div className="workspace-approval-row-actions">
                                <button
                                    type="button"
                                    className="workspace-approval-reject-quiet"
                                    disabled={busy}
                                    onClick={() => onDecideOne(item.proposalId, "reject")}
                                >
                                    {l("拒绝", "Decline")}
                                </button>
                                <button
                                    type="button"
                                    className="workspace-approval-approve-soft"
                                    disabled={busy}
                                    onClick={() => onDecideOne(item.proposalId, "approve")}
                                >
                                    {busy ? l("处理中…", "Working…") : l("放行", "Approve")}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

export function WorkspaceApprovalTriageContent({
    onClose,
    initialViewMode = "stack",
}: {
    onClose: () => void;
    initialViewMode?: ApprovalViewMode;
}) {
    const { l } = useI18n();
    const navigate = useNavigate();
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const localProjects = useCanvasStore((state) => state.projects);
    const pendingApprovals = useWorkspaceMultiProjectStore((state) => state.pendingApprovals);
    const decidingProposalIds = useWorkspaceMultiProjectStore((state) => state.decidingProposalIds);
    const { decideOne, decideAll } = useApprovalFeedbackActions();

    const [viewMode, setViewMode] = useState<ApprovalViewMode>(initialViewMode);
    const [focusIndex, setFocusIndex] = useState(0);
    const [batchMenuOpen, setBatchMenuOpen] = useState(false);
    const [selectedCapByProposal, setSelectedCapByProposal] = useState<Record<string, number>>({});
    const [lastOutcome, setLastOutcome] = useState<"approve" | "reject" | "mixed" | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    const count = pendingApprovals.length;
    const safeIndex = count > 0 ? focusIndex % count : 0;
    const switchRef = useWorkspaceSwitchFade(viewMode === "list" ? viewMode : `stack:${safeIndex}`);
    const batchSummary = useMemo(() => summarizeApprovalsBatch(pendingApprovals, beefConnection, l), [pendingApprovals, beefConnection, l]);
    const anyBusy = useMemo(
        () => pendingApprovals.some((item) => Boolean(decidingProposalIds[item.proposalId])),
        [decidingProposalIds, pendingApprovals],
    );

    useBatchDropdownDismiss(batchMenuOpen, count > 1, setBatchMenuOpen, menuRef);

    const projectTitleOf = (canvasId?: string) => {
        if (!canvasId) return "工作区";
        return resolveCanvasProjectDisplayTitle(localProjects.find((p) => p.id === canvasId), localProjects);
    };

    const handleOpenCanvas = (canvasId: string) => {
        setBatchMenuOpen(false);
        onClose();
        void navigate(`/canvas/${encodeURIComponent(canvasId)}`);
    };

    const recordOutcome = (decision: "approve" | "reject") => {
        setLastOutcome((prev) => (prev === null || prev === decision ? decision : "mixed"));
    };

    const handleDecideOne = async (
        proposalId: string,
        decision: "approve" | "reject",
        createMandate?: CreateAssistantMandateInput,
    ) => {
        setBatchMenuOpen(false);
        const result = await decideOne(proposalId, decision, createMandate);
        if (result.ok) {
            recordOutcome(decision);
        }
    };

    const handleDecideAll = async (decision: "approve" | "reject") => {
        setBatchMenuOpen(false);
        const result = await decideAll(decision);
        if (result.succeeded > 0) {
            recordOutcome(decision);
        }
    };

    if (count === 0) {
        return (
            <div className="workspace-glass-sheet workspace-approval-empty">
                <div className="workspace-approval-empty-badge" aria-hidden="true">
                    <Check size={14} strokeWidth={2.5} />
                </div>
                <div className="workspace-approval-empty-title">
                    {lastOutcome === "reject"
                        ? "已全部拒绝"
                        : lastOutcome === "approve"
                            ? "全部已放行"
                            : lastOutcome === "mixed"
                                ? "已处理完毕"
                                : "暂无待确认项"}
                </div>
                <div className="workspace-approval-empty-sub">
                    {lastOutcome === "reject"
                        ? "已取消待执行的生成请求"
                        : lastOutcome === "mixed"
                            ? "已放行项将在后台继续运行"
                            : "对应项目已在后台继续运行"}
                </div>
            </div>
        );
    }

    if (viewMode === "list") {
        return (
            <div className="workspace-glass-sheet workspace-approval-list-sheet" data-approval-view-mode="list">
                <div className="workspace-approval-list-header">
                    <div className="workspace-approval-header-copy">
                        <span className="workspace-approval-header-title">待确认</span>
                        <span className="workspace-approval-header-meta">
                            {count} 项{batchSummary.costSummary ? ` · ${batchSummary.costSummary}` : ""}
                        </span>
                    </div>
                    <div className="workspace-approval-header-actions">
                        {count > 1 ? (
                            <div className="workspace-approval-dropdown-anchor" ref={menuRef}>
                                <button
                                    type="button"
                                    className="workspace-approval-batch-trigger"
                                    aria-label="全部处理"
                                    aria-expanded={batchMenuOpen}
                                    disabled={anyBusy}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        setBatchMenuOpen((prev) => !prev);
                                    }}
                                >
                                    <span>全部处理</span>
                                    <ChevronDown size={11.5} strokeWidth={2.2} aria-hidden="true" />
                                </button>
                                {batchMenuOpen ? (
                                    <ApprovalBatchMenu
                                        count={count}
                                        compactCost={batchSummary.compactCost}
                                        disabled={anyBusy}
                                        onDecideAll={(d) => void handleDecideAll(d)}
                                    />
                                ) : null}
                            </div>
                        ) : null}
                        {count > 1 ? (
                            <button
                                type="button"
                                className="workspace-approval-mode-btn"
                                aria-label="切换为叠卡视图"
                                title="切换为叠卡视图"
                                onClick={() => {
                                    setBatchMenuOpen(false);
                                    setViewMode("stack");
                                }}
                            >
                                <Layers size={12} strokeWidth={1.9} aria-hidden="true" />
                                <span>叠卡</span>
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className="workspace-approval-close-btn"
                            aria-label="关闭待确认浮层"
                            onClick={onClose}
                        >
                            <X size={13} strokeWidth={2} aria-hidden="true" />
                        </button>
                    </div>
                </div>
                <div ref={switchRef} className="workspace-approval-list-scroll">
                    <ApprovalBorderlessRows
                        items={pendingApprovals}
                        decidingProposalIds={decidingProposalIds}
                        projectTitleOf={projectTitleOf}
                        onOpenCanvas={handleOpenCanvas}
                        onDecideOne={(id, d) => void handleDecideOne(id, d)}
                    />
                </div>
            </div>
        );
    }

    const focused = pendingApprovals[safeIndex];
    const focusedBusy = Boolean(decidingProposalIds[focused.proposalId]);
    const info = describeAssistantApproval(focused, beefConnection, l);
    const kindLabel = info.kindLabels.join(" / ") || info.statusHeading;
    const priceText = formatApprovalPrice(focused, beefConnection, l);
    const projectTitle = projectTitleOf(focused.canvasId);
    const suggestedCap = resolveSuggestedCap(focused.suggestedCapCny);
    const selectedCap = selectedCapByProposal[focused.proposalId] ?? suggestedCap;

    return (
        <div className="workspace-approval-stack-wrap" data-approval-view-mode="stack">
            {count >= 3 ? <div className="workspace-approval-stack-layer-3" aria-hidden="true" /> : null}
            {count >= 2 ? <div className="workspace-approval-stack-layer-2" aria-hidden="true" /> : null}
            <div className="workspace-glass-sheet workspace-approval-stack-front">
                <div className="workspace-approval-stack-top">
                    <div className="workspace-approval-stack-meta">
                        <span className="workspace-project-status-dot" data-phase="approval" aria-hidden="true" />
                        <span className="tabular-nums">{l(`待确认 ${safeIndex + 1} / ${count}`, `Pending ${safeIndex + 1} / ${count}`)}</span>
                        {count > 1 && batchSummary.costSummary ? (
                            <span className="tabular-nums">
                                {batchSummary.totalQuotedCny > 0
                                    ? l(`· 共${batchSummary.costSummary}`, `· Total ${batchSummary.costSummary}`)
                                    : `· ${batchSummary.costSummary}`}
                            </span>
                        ) : null}
                    </div>
                    <div className="workspace-approval-header-actions">
                        {count > 1 ? (
                            <button
                                type="button"
                                className="workspace-approval-mode-btn"
                                aria-label={l("展开全部列表", "Show all")}
                                title={l("展开全部列表", "Show all")}
                                onClick={() => {
                                    setBatchMenuOpen(false);
                                    setViewMode("list");
                                }}
                            >
                                <List size={12} strokeWidth={1.9} aria-hidden="true" />
                                <span>{l("列表", "List")}</span>
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className="workspace-approval-close-btn"
                            aria-label={l("关闭待确认浮层", "Close pending approvals")}
                            onClick={onClose}
                        >
                            <X size={13} strokeWidth={2} aria-hidden="true" />
                        </button>
                    </div>
                </div>

                <div ref={switchRef} className="workspace-approval-stack-body">
                    <div className="workspace-approval-stack-title-row">
                        {focused.canvasId ? (
                            <button
                                type="button"
                                className="workspace-approval-stack-title"
                                title={`打开画布：${projectTitle}`}
                                onClick={() => handleOpenCanvas(focused.canvasId!)}
                            >
                                {projectTitle}
                            </button>
                        ) : (
                            <span className="workspace-approval-stack-title">{projectTitle}</span>
                        )}
                        {priceText ? (
                            <span className="workspace-approval-stack-price">{priceText}</span>
                        ) : null}
                    </div>
                    <div className="workspace-approval-stack-summary">
                        {kindLabel} · {info.summaryLine}
                    </div>
                </div>

                <ApprovalAutoBudgetRow
                    approval={focused}
                    selectedCap={selectedCap}
                    disabled={focusedBusy || anyBusy}
                    onSelectCap={(cap) =>
                        setSelectedCapByProposal((prev) => ({ ...prev, [focused.proposalId]: cap }))
                    }
                    onApproveMandate={(mandate) =>
                        void handleDecideOne(focused.proposalId, "approve", mandate)
                    }
                />

                <div className="workspace-approval-stack-footer">
                    {count > 1 ? (
                        <button
                            type="button"
                            className="workspace-approval-skip-btn"
                            onClick={() => {
                                setBatchMenuOpen(false);
                                setFocusIndex((prev) => (prev + 1) % count);
                            }}
                        >
                            下一条 ›
                        </button>
                    ) : <span />}
                    <div className="workspace-approval-stack-actions">
                        <button
                            type="button"
                            className="workspace-approval-reject-quiet"
                            disabled={focusedBusy || anyBusy}
                            onClick={() => void handleDecideOne(focused.proposalId, "reject")}
                        >
                            {l("拒绝", "Decline")}
                        </button>
                        <div className="workspace-approval-dropdown-anchor" ref={menuRef}>
                            <div className="workspace-approval-split-pill">
                                <button
                                    type="button"
                                    className="workspace-approval-split-main"
                                    data-has-more={count > 1 ? "true" : "false"}
                                    disabled={focusedBusy || anyBusy}
                                    onClick={() => void handleDecideOne(focused.proposalId, "approve")}
                                >
                                    {focusedBusy ? l("处理中…", "Working…") : l("确认放行", "Approve")}
                                </button>
                                {count > 1 ? (
                                    <>
                                        <span className="workspace-approval-split-sep" aria-hidden="true" />
                                        <button
                                            type="button"
                                            className="workspace-approval-split-more"
                                            aria-label="批量审批选项"
                                            aria-expanded={batchMenuOpen}
                                            disabled={anyBusy}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                setBatchMenuOpen((prev) => !prev);
                                            }}
                                        >
                                            <ChevronDown size={12} strokeWidth={2.4} aria-hidden="true" />
                                        </button>
                                    </>
                                ) : null}
                            </div>
                            {count > 1 && batchMenuOpen ? (
                                <ApprovalBatchMenu
                                    count={count}
                                    compactCost={batchSummary.compactCost}
                                    disabled={anyBusy}
                                    onDecideAll={(d) => void handleDecideAll(d)}
                                />
                            ) : null}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

export function WorkspaceSidebarApprovalTrigger({
    count,
    currentCanvasId,
}: {
    count: number;
    currentCanvasId?: string;
}) {
    const { l } = useI18n();
    const [open, setOpen] = useState(false);
    const refreshSummary = useWorkspaceMultiProjectStore((state) => state.refreshSummary);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setOpen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open]);

    if (count <= 0 && !open) return null;

    const handleOpenChange = (nextOpen: boolean) => {
        setOpen(nextOpen);
        if (nextOpen) {
            void refreshSummary({ activeCanvasId: currentCanvasId });
        }
    };

    return (
        <Popover
            open={open}
            onOpenChange={handleOpenChange}
            trigger="click"
            placement="rightTop"
            align={{ offset: [10, 0] }}
            arrow={false}
            destroyOnHidden
            classNames={GLASS_POPOVER_CLASS_NAMES}
            styles={GLASS_POPOVER_STYLES}
            content={<WorkspaceApprovalTriageContent onClose={() => setOpen(false)} />}
        >
            <button
                type="button"
                className="workspace-sidebar-inbox-row"
                data-open={open ? "true" : "false"}
                aria-label={l(`待确认 ${count} 项`, `${count} pending approval${count === 1 ? "" : "s"}`)}
                aria-expanded={open}
            >
                <span className="workspace-sidebar-inbox-left">
                    <span className="workspace-project-status-dot" data-phase="approval" aria-hidden="true" />
                    <span className="workspace-sidebar-inbox-label">{l("待确认", "Pending")}</span>
                </span>
                <span className="workspace-sidebar-inbox-count">{count}</span>
            </button>
        </Popover>
    );
}
