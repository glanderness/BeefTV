import { Popover } from "@/components/ui/base/popover";
import { Check, ChevronDown, Eye, LockKeyhole, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import type { AssistantPermissionMode, AssistantProductionMandate, CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { bizCreditsPerCny, isBeefTVCreditsMode, type BeefTVConnectionSummary } from "@/services/api/beeftv-connection";
import { formatMandateCny } from "./canvas-assistant-approval-card";
import { anchorLaunchpadMenu, dismissLaunchpadMenuOnEscape, launchpadMenuAnchorProps, launchpadMenuFade, launchpadMenuStart, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";
import { Tooltip } from "@/components/ui/base/tooltip";

const MIN_CUSTOM_BUDGET_CNY = 1;
const MAX_CUSTOM_BUDGET_CNY = 10_000;
const MANDATE_PRESET_AMOUNTS = [20, 50, 100, 200] as const;

export function parseCustomBudgetCny(
    rawText: string,
    connection?: BeefTVConnectionSummary | null,
): { ok: true; amountCny: number } | { ok: false; error: string } {
    const creditsMode = isBeefTVCreditsMode(connection);
    const creditsPerCny = bizCreditsPerCny(connection);
    const minCustomBudget = creditsMode ? MIN_CUSTOM_BUDGET_CNY * creditsPerCny : MIN_CUSTOM_BUDGET_CNY;
    const maxCustomBudget = creditsMode ? MAX_CUSTOM_BUDGET_CNY * creditsPerCny : MAX_CUSTOM_BUDGET_CNY;
    const parsed = Number(rawText.trim());
    if (!Number.isFinite(parsed) || (creditsMode && !Number.isInteger(parsed)) || parsed < minCustomBudget || parsed > maxCustomBudget) {
        return {
            ok: false,
            error: creditsMode
                ? `请输入 ${minCustomBudget}–${maxCustomBudget} 之间的整数积分`
                : `请输入 ${MIN_CUSTOM_BUDGET_CNY}–${MAX_CUSTOM_BUDGET_CNY} 之间的金额`,
        };
    }
    const amountCny = creditsMode ? parsed / creditsPerCny : parsed;
    const scale = creditsMode ? 10_000 : 100;
    return { ok: true, amountCny: Math.round(amountCny * scale) / scale };
}

const EDIT_SCOPE_OPTIONS = [
    { value: "canvas", label: "当前画布" },
    { value: "full-access", label: "所有画布" },
] as const;

const PASSIVE_TOOLTIP_STYLES = {
    root: { pointerEvents: "none" as const },
    container: { pointerEvents: "none" as const },
};

export function resolveEffectivePendingMandate({
    pendingMandateDraft,
    fallbackPendingMandate,
    defaultAutoBudgetCny,
    canAutoArmDefaultMandate,
    permissionMode,
}: {
    pendingMandateDraft: CreateAssistantMandateInput | null | undefined;
    fallbackPendingMandate: CreateAssistantMandateInput | null;
    defaultAutoBudgetCny: number;
    canAutoArmDefaultMandate: boolean;
    permissionMode: string | undefined;
}): CreateAssistantMandateInput | null {
    if (permissionMode === "read-only") return null;
    if (fallbackPendingMandate) return fallbackPendingMandate;
    if (pendingMandateDraft !== undefined) return pendingMandateDraft;
    if (!canAutoArmDefaultMandate) return null;
    return defaultAutoBudgetCny > 0 ? { maxAmountCny: defaultAutoBudgetCny, maxUnquotedCount: 0 } : null;
}

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    disabled: boolean;
    isStudio: boolean;
    studioLaunchpad: boolean;
    permissionMode: AssistantPermissionMode;
    permissionLocked?: boolean;
    onPermissionChange?: (mode: AssistantPermissionMode) => void;
    activeMandate: AssistantProductionMandate | null;
    pendingMandateDraft: CreateAssistantMandateInput | null;
    mandateBusy: boolean;
    onCreateMandate?: (input: CreateAssistantMandateInput) => void;
    onSetPendingMandate?: (input: CreateAssistantMandateInput | null) => void;
    onRevokeMandate?: () => void;
    onOptOutMandate?: () => void;
};

export function CanvasAssistantExecutionMenu({
    open,
    onOpenChange,
    disabled,
    isStudio,
    studioLaunchpad,
    permissionMode,
    permissionLocked,
    onPermissionChange,
    activeMandate,
    pendingMandateDraft,
    mandateBusy,
    onCreateMandate,
    onSetPendingMandate,
    onRevokeMandate,
    onOptOutMandate,
}: Props) {
    const execTrigger = useRef<HTMLButtonElement>(null);
    const execPanel = useAssistantMenuPanel(open && !disabled, execTrigger, studioLaunchpad);
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const creditsMode = isBeefTVCreditsMode(beefConnection);
    const creditsPerCny = bizCreditsPerCny(beefConnection);
    const minCustomBudget = creditsMode ? MIN_CUSTOM_BUDGET_CNY * creditsPerCny : MIN_CUSTOM_BUDGET_CNY;
    const maxCustomBudget = creditsMode ? MAX_CUSTOM_BUDGET_CNY * creditsPerCny : MAX_CUSTOM_BUDGET_CNY;
    const [budgetSectionOpen, setBudgetSectionOpen] = useState(false);
    const [customBudgetText, setCustomBudgetText] = useState("");
    const [customBudgetError, setCustomBudgetError] = useState("");

    useEffect(() => {
        setCustomBudgetText("");
        setCustomBudgetError("");
    }, [creditsMode, creditsPerCny]);

    const dismissExecOnEscape = (event: KeyboardEvent) =>
        dismissLaunchpadMenuOnEscape(event, () => onOpenChange(false), execTrigger.current);

    const mandateActive = Boolean(activeMandate && activeMandate.status === "active");
    const isReadOnlyMode = permissionMode === "read-only";
    const hasPendingMandate = Boolean(!mandateActive && pendingMandateDraft && pendingMandateDraft.maxAmountCny > 0);
    const hasAutoBudget = !isReadOnlyMode && (mandateActive || hasPendingMandate);
    const canConfigureBudget = Boolean(onCreateMandate || onSetPendingMandate);
    const canSwitchFromReadOnly = !permissionLocked && Boolean(onPermissionChange);
    const budgetActionDisabled = disabled || mandateBusy;
    const execMutationDisabled = budgetActionDisabled || Boolean(permissionLocked);

    const execModeLabel = isReadOnlyMode
        ? "仅查看"
        : mandateActive && activeMandate
            ? `免确认上限 ${formatMandateCny(activeMandate.maxAmountCny, beefConnection)}`
            : hasPendingMandate && pendingMandateDraft
                ? `免确认上限 ${formatMandateCny(pendingMandateDraft.maxAmountCny, beefConnection)}`
                : "生成前确认";

    const execModeTooltip = isReadOnlyMode
        ? "当前为仅查看分析模式，点击切换执行方式"
        : mandateActive && activeMandate
            ? `本画布免确认上限 ${formatMandateCny(activeMandate.maxAmountCny, beefConnection)}（当前可用额度 ${formatMandateCny(activeMandate.remainingCny, beefConnection)}，非账户余额）：图片/视频生成预估在额度内自动执行，超额会暂停确认`
            : hasPendingMandate && pendingMandateDraft
                ? `本画布免确认上限 ${formatMandateCny(pendingMandateDraft.maxAmountCny, beefConnection)}（非账户余额）：图片/视频生成预估在额度内自动执行，超额会暂停确认`
                : "当前为生成前确认模式：点击可开启免确认额度或切为仅查看";

    const clearBudgetAuthorizations = () => {
        if (mandateActive) {
            onRevokeMandate?.();
        } else if (onOptOutMandate) {
            onOptOutMandate();
        } else if (pendingMandateDraft !== null) {
            onSetPendingMandate?.(null);
        }
    };

    const applyBudgetAmount = (amountCny: number) => {
        if (execMutationDisabled) return;
        if (isReadOnlyMode) {
            if (!canSwitchFromReadOnly) return;
            onPermissionChange?.("canvas");
        }
        const payload: CreateAssistantMandateInput = {
            maxAmountCny: amountCny,
            maxUnquotedCount: 0,
        };
        if (onCreateMandate) {
            onCreateMandate(payload);
        } else if (onSetPendingMandate) {
            onSetPendingMandate(payload);
        }
        setCustomBudgetError("");
        onOpenChange(false);
    };

    const applyCustomBudget = () => {
        if (execMutationDisabled) return;
        const result = parseCustomBudgetCny(customBudgetText, beefConnection);
        if (!result.ok) {
            setCustomBudgetError(result.error);
            return;
        }
        setCustomBudgetText("");
        applyBudgetAmount(result.amountCny);
    };

    const selectAskBeforeSpend = () => {
        if (execMutationDisabled) return;
        if (isReadOnlyMode) {
            if (!canSwitchFromReadOnly) return;
            onPermissionChange?.("canvas");
        }
        clearBudgetAuthorizations();
        setBudgetSectionOpen(false);
        setCustomBudgetError("");
        onOpenChange(false);
    };

    const selectReadOnlyMode = () => {
        if (execMutationDisabled || !onPermissionChange) return;
        clearBudgetAuthorizations();
        onPermissionChange("read-only");
        setBudgetSectionOpen(false);
        setCustomBudgetError("");
        onOpenChange(false);
    };

    return anchorLaunchpadMenu(studioLaunchpad, (
        <Popover
            open={open && !disabled}
            onOpenChange={(next) => {
                const willOpen = next && !disabled;
                onOpenChange(willOpen);
                if (willOpen) {
                    setBudgetSectionOpen(mandateActive || hasPendingMandate);
                    setCustomBudgetError("");
                } else {
                    setCustomBudgetText("");
                    setCustomBudgetError("");
                }
            }}
            trigger="click"
            placement={studioLaunchpad ? "bottomLeft" : isStudio ? "topLeft" : "topRight"}
            {...(studioLaunchpad ? launchpadMenuAnchorProps : undefined)}
            styles={studioLaunchpad ? { root: launchpadMenuStart } : undefined}
            motion={studioLaunchpad ? { motionName: launchpadMenuFade } : undefined}
            classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
            arrow={false}
            content={
                <div
                    ref={execPanel}
                    className="canvas-assistant-autoconfirm-menu"
                    role="group"
                    aria-label="执行模式"
                    data-canvas-keyboard-scope
                    onKeyDownCapture={dismissExecOnEscape}
                    onKeyDown={(event) => event.stopPropagation()}
                >
                    <button
                        type="button"
                        className="canvas-assistant-autoconfirm-option app-menu-row"
                        aria-pressed={!isReadOnlyMode && !hasAutoBudget}
                        disabled={execMutationDisabled || (isReadOnlyMode && !canSwitchFromReadOnly)}
                        onClick={selectAskBeforeSpend}
                    >
                        生成前确认
                        {!isReadOnlyMode && !hasAutoBudget ? <Check size={16} aria-hidden="true" /> : null}
                    </button>

                    {canConfigureBudget ? (
                        <div className="canvas-assistant-budget-tier">
                            <button
                                type="button"
                                className="canvas-assistant-autoconfirm-option app-menu-row"
                                aria-pressed={hasAutoBudget}
                                aria-expanded={budgetSectionOpen}
                                disabled={budgetActionDisabled || (!mandateActive && (permissionLocked || (isReadOnlyMode && !canSwitchFromReadOnly)))}
                                onClick={() => setBudgetSectionOpen((current) => !current)}
                            >
                                设置免确认额度
                                {hasAutoBudget ? <Check size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                            </button>

                            {budgetSectionOpen ? (
                                <div className="canvas-assistant-budget-panel">
                                    <span className="canvas-assistant-budget-summary">仅限制本画布免确认上限，不等于账户可用余额</span>
                                    {mandateActive && activeMandate ? (
                                        <span className="canvas-assistant-budget-summary">
                                            上限 {formatMandateCny(activeMandate.maxAmountCny, beefConnection)} · 已用 {formatMandateCny(activeMandate.spentAmountCny, beefConnection)} · 预留 {formatMandateCny(activeMandate.reservedAmountCny, beefConnection)} · 剩余 {formatMandateCny(activeMandate.remainingCny, beefConnection)}
                                            {activeMandate.maxUnquotedCount > 0 ? ` · 无报价余 ${activeMandate.remainingUnquoted}/${activeMandate.maxUnquotedCount} 次` : null}
                                        </span>
                                    ) : hasPendingMandate && pendingMandateDraft ? (
                                        <span className="canvas-assistant-budget-summary">按实际生成扣费，本画布累计不超 {formatMandateCny(pendingMandateDraft.maxAmountCny, beefConnection)} 无需逐次确认，超额自动暂停询问</span>
                                    ) : null}
                                    <div className="canvas-assistant-budget-presets" data-billing-unit={creditsMode ? "credits" : undefined}>
                                        {MANDATE_PRESET_AMOUNTS.map((amount) => {
                                            const selected = (mandateActive && activeMandate?.maxAmountCny === amount)
                                                || (hasPendingMandate && pendingMandateDraft?.maxAmountCny === amount);
                                            return (
                                                <button
                                                    key={amount}
                                                    type="button"
                                                    className="canvas-assistant-budget-preset"
                                                    aria-pressed={selected}
                                                    disabled={execMutationDisabled}
                                                    onClick={() => applyBudgetAmount(amount)}
                                                >
                                                    {formatMandateCny(amount, beefConnection)}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="canvas-assistant-budget-custom">
                                        <input
                                            type="number"
                                            min={minCustomBudget}
                                            max={maxCustomBudget}
                                            step="1"
                                            inputMode={creditsMode ? "numeric" : "decimal"}
                                            aria-label={creditsMode ? "自定义预算积分" : "自定义预算金额"}
                                            placeholder={creditsMode ? "自定义积分" : "自定义 ¥1–10000"}
                                            value={customBudgetText}
                                            disabled={execMutationDisabled}
                                            onChange={(event) => {
                                                setCustomBudgetText(event.target.value);
                                                if (customBudgetError) setCustomBudgetError("");
                                            }}
                                            onKeyDown={(event) => {
                                                event.stopPropagation();
                                                if (event.key === "Enter") {
                                                    event.preventDefault();
                                                    applyCustomBudget();
                                                }
                                            }}
                                        />
                                        <button
                                            type="button"
                                            className="canvas-assistant-budget-apply"
                                            disabled={execMutationDisabled || !customBudgetText.trim()}
                                            onClick={applyCustomBudget}
                                        >
                                            启用
                                        </button>
                                    </div>
                                    {customBudgetError ? <p className="canvas-assistant-budget-error" role="alert">{customBudgetError}</p> : null}
                                    {mandateActive && onRevokeMandate ? (
                                        <button type="button" className="canvas-assistant-budget-revoke" disabled={budgetActionDisabled}
                                            onClick={() => {
                                                clearBudgetAuthorizations();
                                                onOpenChange(false);
                                            }}>关闭免确认额度</button>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                    ) : null}

                    {onPermissionChange ? (
                        <>
                            <button
                                type="button"
                                className="canvas-assistant-autoconfirm-option app-menu-row"
                                aria-pressed={isReadOnlyMode}
                                disabled={execMutationDisabled}
                                onClick={selectReadOnlyMode}
                            >
                                仅查看分析
                                {isReadOnlyMode ? <Check size={16} aria-hidden="true" /> : null}
                            </button>
                            <div className="canvas-assistant-edit-scope" role="group" aria-label="可修改的画布">
                                <span className="canvas-assistant-edit-scope-label">编辑范围</span>
                                <div className="canvas-assistant-edit-scope-options">
                                    {EDIT_SCOPE_OPTIONS.map(({ value, label }) => (
                                        <button
                                            key={value}
                                            type="button"
                                            aria-pressed={permissionMode === value}
                                            disabled={execMutationDisabled || isReadOnlyMode}
                                            onClick={() => onPermissionChange(value)}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {permissionLocked ? (
                                <div className="canvas-assistant-edit-scope-note">本轮权限已固定，结束后可更改</div>
                            ) : null}
                        </>
                    ) : null}
                </div>
            }
        >
            <Tooltip title={studioLaunchpad || open ? null : execModeTooltip}>
                <button
                    ref={execTrigger}
                    type="button"
                    className="canvas-assistant-autoconfirm-btn"
                    data-active={hasAutoBudget ? "true" : undefined}
                    aria-label="执行模式"
                    aria-description={permissionMode === "full-access" ? "可修改所有画布" : undefined}
                    aria-expanded={open && !disabled}
                    onKeyDownCapture={open ? dismissExecOnEscape : undefined}
                    disabled={disabled || mandateBusy}
                >
                    {hasAutoBudget ? (
                        <span className="canvas-assistant-autoconfirm-dot" aria-hidden="true" />
                    ) : isReadOnlyMode ? (
                        <Eye size={12} aria-hidden="true" />
                    ) : isStudio ? (
                        <LockKeyhole size={14} aria-hidden="true" />
                    ) : (
                        <ShieldCheck size={12} aria-hidden="true" />
                    )}
                    <span>{execModeLabel}</span>
                    {studioLaunchpad ? <ChevronDown className="launchpad-chevron" size={13} aria-hidden="true" /> : null}
                </button>
            </Tooltip>
        </Popover>
    ));
}
