import { Popover } from "@/components/ui/base/popover";
import { Check, ChevronDown, Eye, ShieldCheck, Zap } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { l as pickLocale, useI18n } from "@/i18n";
import type { AssistantPermissionMode, AssistantProductionMandate, CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { bizCreditsPerCny, isBeefTVCreditsMode, isBeefTVUSDMode, type BeefTVConnectionSummary } from "@/services/api/beeftv-connection";
import { formatMandateCny } from "./canvas-assistant-approval-card";
import { anchorLaunchpadMenu, dismissLaunchpadMenuOnEscape, launchpadMenuAnchorProps, launchpadMenuFade, launchpadMenuStart, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";
import { Tooltip } from "@/components/ui/base/tooltip";

const MIN_CUSTOM_BUDGET_CNY = 1;
const MAX_CUSTOM_BUDGET_CNY = 10_000;
export const MANDATE_PRESET_AMOUNTS = [5, 20, 50, 100] as const;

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
                ? pickLocale(`请输入 ${minCustomBudget}–${maxCustomBudget} 之间的整数积分`, `Enter a whole number between ${minCustomBudget} and ${maxCustomBudget} credits`)
                : pickLocale(`请输入 ${MIN_CUSTOM_BUDGET_CNY}–${MAX_CUSTOM_BUDGET_CNY} 之间的金额`, `Enter an amount between ${MIN_CUSTOM_BUDGET_CNY} and ${MAX_CUSTOM_BUDGET_CNY}`),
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
    const { l } = useI18n();
    const execTrigger = useRef<HTMLButtonElement>(null);
    const execPanel = useAssistantMenuPanel(open && !disabled, execTrigger, studioLaunchpad);
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const creditsMode = isBeefTVCreditsMode(beefConnection);
    const usdMode = isBeefTVUSDMode(beefConnection);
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

    const activeCapText = mandateActive && activeMandate
        ? formatMandateCny(activeMandate.maxAmountCny, beefConnection)
        : hasPendingMandate && pendingMandateDraft
            ? formatMandateCny(pendingMandateDraft.maxAmountCny, beefConnection)
            : "";

    const execMode = isReadOnlyMode ? "read-only" : hasAutoBudget ? "auto" : "ask";

    const execModeTooltip = isReadOnlyMode
        ? l("仅查看分析 · 点击切换", "Read-only · Click to change")
        : hasAutoBudget
            ? l(
                `自动执行（上限 ${activeCapText}）· 点击调整`,
                `Auto-run (cap ${activeCapText}) · Click to adjust`,
            )
            : l("生成前确认 · 点击切换", "Ask before spend · Click to change");

    const activeMandateUsedCny = mandateActive && activeMandate
        ? activeMandate.spentAmountCny + activeMandate.reservedAmountCny
        : 0;
    const budgetSummaryText = mandateActive && activeMandate && activeMandateUsedCny > 0
        ? `${l(
            `本画布生成已用 ${formatMandateCny(activeMandateUsedCny, beefConnection)} / ${formatMandateCny(activeMandate.maxAmountCny, beefConnection)}`,
            `Canvas generation used ${formatMandateCny(activeMandateUsedCny, beefConnection)} / ${formatMandateCny(activeMandate.maxAmountCny, beefConnection)}`,
        )}${activeMandate.maxUnquotedCount > 0 ? l(` · 无报价余 ${activeMandate.remainingUnquoted}/${activeMandate.maxUnquotedCount} 次`, ` · Unquoted ${activeMandate.remainingUnquoted}/${activeMandate.maxUnquotedCount}`) : ""}`
        : mandateActive && activeMandate && activeMandate.maxUnquotedCount > 0
            ? l(
                `单画布自动执行上限 · 无报价余 ${activeMandate.remainingUnquoted}/${activeMandate.maxUnquotedCount} 次`,
                `Per-canvas auto-run cap · Unquoted ${activeMandate.remainingUnquoted}/${activeMandate.maxUnquotedCount}`,
            )
            : l("单画布自动执行上限", "Per-canvas auto-run cap");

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
                    aria-label={l("执行模式", "Execution mode")}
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
                        <span className="canvas-assistant-autoconfirm-option-main">
                            <ShieldCheck size={14} className="canvas-assistant-autoconfirm-option-icon" aria-hidden="true" />
                            <span className="canvas-assistant-autoconfirm-option-text">
                                <span className="canvas-assistant-autoconfirm-option-title">{l("生成前确认", "Ask before spend")}</span>
                                <span className="canvas-assistant-autoconfirm-option-desc">{l("每次生成前先确认", "Confirm before each generation")}</span>
                            </span>
                        </span>
                        {!isReadOnlyMode && !hasAutoBudget ? <Check size={15} aria-hidden="true" /> : null}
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
                                <span className="canvas-assistant-autoconfirm-option-main">
                                    <Zap size={14} className="canvas-assistant-autoconfirm-option-icon" aria-hidden="true" />
                                    <span className="canvas-assistant-autoconfirm-option-text">
                                        <span className="canvas-assistant-autoconfirm-option-title">{l("自动执行", "Auto-run")}</span>
                                        <span className="canvas-assistant-autoconfirm-option-desc">{l("额度内免确认", "Auto-run within cap")}</span>
                                    </span>
                                </span>
                                <span className="canvas-assistant-autoconfirm-option-side">
                                    {hasAutoBudget && activeCapText ? (
                                        <span className="canvas-assistant-autoconfirm-option-meta">{activeCapText}</span>
                                    ) : null}
                                    {hasAutoBudget ? <Check size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
                                </span>
                            </button>

                            {budgetSectionOpen ? (
                                <div className="canvas-assistant-budget-panel">
                                    <span className="canvas-assistant-budget-summary">{budgetSummaryText}</span>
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
                                            aria-label={creditsMode ? l("自定义预算积分", "Custom credit cap") : l("自定义预算金额", "Custom budget cap")}
                                            placeholder={creditsMode ? l("自定义积分", "Custom credits") : usdMode ? l("自定义 $1–10000", "Custom $1–10000") : l("自定义 ¥1–10000", "Custom ¥1–10000")}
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
                                            {l("启用", "Apply")}
                                        </button>
                                    </div>
                                    {customBudgetError ? <p className="canvas-assistant-budget-error" role="alert">{customBudgetError}</p> : null}
                                    {mandateActive && onRevokeMandate ? (
                                        <button type="button" className="canvas-assistant-budget-revoke" disabled={budgetActionDisabled}
                                            onClick={() => {
                                                clearBudgetAuthorizations();
                                                onOpenChange(false);
                                            }}>{l("关闭自动执行", "Disable auto-run")}</button>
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
                                <span className="canvas-assistant-autoconfirm-option-main">
                                    <Eye size={14} className="canvas-assistant-autoconfirm-option-icon" aria-hidden="true" />
                                    <span className="canvas-assistant-autoconfirm-option-text">
                                        <span className="canvas-assistant-autoconfirm-option-title">{l("仅查看分析", "Read-only analysis")}</span>
                                        <span className="canvas-assistant-autoconfirm-option-desc">{l("只看画布不改动", "Inspect without editing")}</span>
                                    </span>
                                </span>
                                {isReadOnlyMode ? <Check size={15} aria-hidden="true" /> : null}
                            </button>
                            <div className="canvas-assistant-edit-scope" role="group" aria-label={l("可修改的画布", "Editable scope")}>
                                <span className="canvas-assistant-edit-scope-label">{l("编辑范围", "Scope")}</span>
                                <div className="canvas-assistant-edit-scope-options">
                                    {EDIT_SCOPE_OPTIONS.map(({ value, label }) => (
                                        <button
                                            key={value}
                                            type="button"
                                            aria-pressed={permissionMode === value}
                                            disabled={execMutationDisabled || isReadOnlyMode}
                                            onClick={() => onPermissionChange(value)}
                                        >
                                            {value === "canvas" ? l("当前画布", "This Canvas") : l("所有画布", "All Canvases")}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {permissionLocked ? (
                                <div className="canvas-assistant-edit-scope-note">{l("本轮权限已固定，结束后可更改", "Permissions are locked until this turn finishes")}</div>
                            ) : null}
                        </>
                    ) : null}
                </div>
            }
        >
            <Tooltip title={open || disabled || mandateBusy ? null : execModeTooltip}>
                <button
                    ref={execTrigger}
                    type="button"
                    className="canvas-assistant-autoconfirm-btn"
                    data-mode={execMode}
                    data-cap={hasAutoBudget && activeCapText ? activeCapText : undefined}
                    data-active={hasAutoBudget ? "true" : undefined}
                    aria-label={l("执行模式", "Execution mode")}
                    aria-description={permissionMode === "full-access" ? l("可修改所有画布", "Can edit all canvases") : undefined}
                    aria-expanded={open && !disabled}
                    onKeyDownCapture={open ? dismissExecOnEscape : undefined}
                    disabled={disabled || mandateBusy}
                >
                    {hasAutoBudget ? (
                        <Zap size={14} aria-hidden="true" />
                    ) : isReadOnlyMode ? (
                        <Eye size={14} aria-hidden="true" />
                    ) : (
                        <ShieldCheck size={14} aria-hidden="true" />
                    )}
                </button>
            </Tooltip>
        </Popover>
    ));
}
