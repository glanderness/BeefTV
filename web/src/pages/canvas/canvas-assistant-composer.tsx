import { Button, Popover, Select, Tooltip } from "antd";
import { ArrowUp, Check, Eye, ImagePlus, LockKeyhole, Minimize2, Paperclip, ShieldCheck, SlidersHorizontal, Sparkles, Square, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import { CANVAS_OUTLINE_NODE_DND_TYPE, parseCanvasNodeDragPayload } from "@/lib/canvas/canvas-node-dnd";
import type { CanvasReferenceInsertRequest } from "@/components/canvas/canvas-resource-mention-textarea";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { ProviderExternalAssetSnapshot } from "@/lib/provider-external-assets";
import type { AssistantContextUsage, AssistantPermissionMode, AssistantProductionMandate, AssistantSkillSelection, AssistantThinkingLevel, CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import type { Skill } from "@/services/api/skills";
import { formatMandateCny } from "./canvas-assistant-approval-card";
import { CanvasAssistantLaunchpadPlaceholder } from "./canvas-assistant-launchpad-placeholder";
import { CanvasAssistantModelPicker } from "./canvas-assistant-model-picker";
import { CanvasAssistantSlashMenu, useAssistantSlashSkill } from "./canvas-assistant-slash-menu";
import { CanvasAssistantStudioAdd } from "./canvas-assistant-studio-add";
import { CanvasAssistantSkillPicker } from "./canvas-assistant-skill-picker";
import { anchorLaunchpadMenu, dismissLaunchpadMenuOnEscape, getLaunchpadMenuContainer, launchpadMenuAlign, launchpadMenuAnchorProps, launchpadMenuFade, launchpadMenuStart, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";
import "./canvas-assistant-composer.css";

const LINE_HEIGHT = 21;
const MIN_LINES = 2;
const MAX_LINES = 7;
const MIN_CUSTOM_BUDGET_CNY = 1;
const MAX_CUSTOM_BUDGET_CNY = 10_000;

const MANDATE_PRESET_AMOUNTS = [20, 50, 100, 200] as const;

const THINKING_SHORT_LABEL: Record<AssistantThinkingLevel, string> = {
    off: "关闭",
    minimal: "极简",
    low: "轻量",
    medium: "标准",
    high: "深度",
};

const EDIT_SCOPE_OPTIONS = [
    { value: "canvas", label: "当前画布" },
    { value: "full-access", label: "所有画布" },
] as const;

const PASSIVE_TOOLTIP_STYLES = {
    root: { pointerEvents: "none" as const },
    container: { pointerEvents: "none" as const },
};

function formatUsageCount(count: number): string {
    if (!Number.isFinite(count) || count <= 0) return "0";
    if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(count));
}

function formatContextTooltip(usage: AssistantContextUsage): string {
    const parts: string[] = [];
    if (usage.contextWindow > 0) {
        parts.push(`当前上下文约 ${formatUsageCount(usage.estimatedTokens)} / ${formatUsageCount(usage.contextWindow)}`);
    } else {
        parts.push(`当前上下文约 ${formatUsageCount(usage.estimatedTokens)}`);
    }
    if (usage.cacheRead > 0) {
        parts.push(`本会话已复用缓存 ${formatUsageCount(usage.cacheRead)}`);
    }
    return parts.join(" · ");
}

function ContextRing({ percent }: { percent: number }) {
    const clamped = Math.max(0, Math.min(100, percent));
    const r = 4.5;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - clamped / 100);
    return (
        <svg className="canvas-assistant-context-ring" viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r={r} fill="none" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
            <circle
                cx="6"
                cy="6"
                r={r}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeDasharray={c}
                strokeDashoffset={offset}
                transform="rotate(-90 6 6)"
            />
        </svg>
    );
}

type Props = {
    value: string;
    onChange: (value: string) => void;
    onSend: () => void;
    onStop: () => void;
    streaming: boolean;
    disabled: boolean;
    disabledReason?: string;
    references: CanvasResourceReference[];
    persistedExternalReferences?: Record<string, ProviderExternalAssetSnapshot>;
    onSelectExternalReference?: (reference: CanvasResourceReference) => void;
    selectedCount: number;
    selectionAttached: boolean;
    onDetachSelection: () => void;
    modelBusy?: boolean;
    canSupplement?: boolean;
    supplementBusy?: boolean;
    hasAttachments?: boolean;
    inputBusy?: boolean;
    sendBlocked?: boolean;
    onFiles?: (files: File[]) => void;
    onOpenSkills?: () => void;
    onCreateSkill?: () => void;
    onOpenReferences?: () => void;
    onOpenAssetLibrary?: () => void;
    skillsActive?: boolean;
    referencesActive?: boolean;
    inputContent?: React.ReactNode;
    skillChips?: React.ReactNode;
    permissionMode?: AssistantPermissionMode;
    permissionLocked?: boolean;
    onPermissionChange?: (mode: AssistantPermissionMode) => void;
    thinkingLevel?: AssistantThinkingLevel;
    onThinkingLevelChange?: (level: AssistantThinkingLevel) => void;
    activeMandate?: AssistantProductionMandate | null;
    pendingMandateDraft?: CreateAssistantMandateInput | null;
    mandateBusy?: boolean;
    onCreateMandate?: (input: CreateAssistantMandateInput) => void;
    onSetPendingMandate?: (input: CreateAssistantMandateInput | null) => void;
    onRevokeMandate?: () => void;
    contextUsage?: AssistantContextUsage | null;
    canCompact?: boolean;
    compacting?: boolean;
    compactNotice?: string | null;
    onCompact?: () => void;
    availableSkills?: Skill[];
    selectedSkills?: AssistantSkillSelection[];
    skillsLoading?: boolean;
    skillsError?: string;
    onSelectSlashSkill?: (skill: Skill) => void;
    onRequestSkills?: () => void;
    onInstallSkill?: () => void;
    onDropNodes?: (nodeIds: string[]) => void;
    nodeDropActive?: boolean;
    attachmentReferenceRequest?: CanvasReferenceInsertRequest | null;
    externalCaretRequest?: { offset: number; key: number } | null;
    variant?: "compact" | "studio";
    studioLaunchpad?: boolean;
    studioSidebar?: boolean;
    studioNotice?: React.ReactNode;
};

export function CanvasAssistantComposer({
    value,
    onChange,
    onSend,
    onStop,
    streaming,
    disabled,
    disabledReason,
    references,
    persistedExternalReferences,
    onSelectExternalReference,
    selectedCount,
    selectionAttached,
    onDetachSelection,
    modelBusy,
    canSupplement,
    supplementBusy,
    hasAttachments,
    inputBusy,
    sendBlocked,
    onFiles,
    onOpenSkills,
    onCreateSkill,
    onOpenReferences,
    onOpenAssetLibrary,
    skillsActive,
    referencesActive,
    inputContent,
    skillChips,
    permissionMode = "canvas",
    permissionLocked,
    onPermissionChange,
    thinkingLevel = "low",
    onThinkingLevelChange,
    activeMandate = null,
    pendingMandateDraft = null,
    mandateBusy = false,
    onCreateMandate,
    onSetPendingMandate,
    onRevokeMandate,
    contextUsage,
    canCompact,
    compacting,
    compactNotice,
    onCompact,
    availableSkills = [],
    selectedSkills = [],
    skillsLoading = false,
    skillsError = "",
    onSelectSlashSkill,
    onRequestSkills,
    onInstallSkill,
    onDropNodes,
    nodeDropActive = false,
    attachmentReferenceRequest,
    externalCaretRequest = null,
    variant = "compact",
    studioLaunchpad = false,
    studioSidebar = false,
    studioNotice,
}: Props) {
    const isStudio = variant === "studio";
    const [contentHeight, setContentHeight] = useState(LINE_HEIGHT);
    const [editorFocused, setEditorFocused] = useState(false);
    const [execMenuOpen, setExecMenuOpen] = useState(false);
    const execTrigger = useRef<HTMLButtonElement>(null);
    const execPanel = useAssistantMenuPanel(execMenuOpen && !disabled, execTrigger, studioLaunchpad);
    const dismissExecOnEscape = (event: React.KeyboardEvent) =>
        dismissLaunchpadMenuOnEscape(event, () => setExecMenuOpen(false), execTrigger.current);
    const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
    const [budgetSectionOpen, setBudgetSectionOpen] = useState(false);
    const [customBudgetText, setCustomBudgetText] = useState("");
    const [customBudgetError, setCustomBudgetError] = useState("");
    const [selectionRange, setSelectionRange] = useState({ start: 0, end: 0 });
    const caretSeqRef = useRef(0);
    const [caretRequest, setCaretRequest] = useState<{ offset: number; key: number } | null>(null);
    const [htmlNodeDragOver, setHtmlNodeDragOver] = useState(false);
    const inputHostRef = useRef<HTMLDivElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);

    const requestCaretOffset = (offset: number) => {
        setSelectionRange({ start: offset, end: offset });
        setCaretRequest({ offset, key: ++caretSeqRef.current });
    };

    useEffect(() => {
        if (!externalCaretRequest) return;
        requestCaretOffset(externalCaretRequest.offset);
    }, [externalCaretRequest]);

    const effectiveSelectionStart = Math.min(selectionRange.start, value.length);
    const effectiveSelectionEnd = Math.min(selectionRange.end, value.length);
    const slash = useAssistantSlashSkill({
        value,
        selectionStart: effectiveSelectionStart,
        selectionEnd: effectiveSelectionEnd,
        disabled: disabled || streaming,
        availableSkills,
        skillsLoading,
        skillsError,
        onChange,
        onSelectSkill: onSelectSlashSkill,
        onRequestSkills,
        onCaretMove: requestCaretOffset,
    });
    const isNodeDropHighlighted = !disabled && (nodeDropActive || htmlNodeDragOver);
    const height = Math.min(MAX_LINES * LINE_HEIGHT, Math.max(MIN_LINES * LINE_HEIGHT, contentHeight));
    const placeholder = streaming ? "补充这次创作的要求…" : "描述你的想法，输入 @ 引用素材，/ 选择技能";
    const canSend = !disabled && !compacting && (!streaming || canSupplement) && !supplementBusy && !inputBusy && !sendBlocked && (Boolean(value.trim()) || Boolean(hasAttachments));
    const showContext = Boolean(contextUsage && (contextUsage.estimatedTokens > 0 || canCompact));
    const contextLabel = contextUsage
        ? (typeof contextUsage.percent === "number" ? `上下文 ${contextUsage.percent}%` : `上下文 ${formatUsageCount(contextUsage.estimatedTokens)}`)
        : "";
    const thinkingOptions = [
        { value: "off" as const, label: "关闭思考", title: "直接回答，不展开思考过程" },
        ...(thinkingLevel === "minimal" ? [{ value: "minimal" as const, label: "极简思考", title: "仅做简短思考" }] : []),
        { value: "low" as const, label: "轻量思考", title: "默认强度，兼顾速度与规划质量" },
        { value: "medium" as const, label: "标准思考", title: "适合分镜拆解和多步修改" },
        { value: "high" as const, label: "深度思考", title: "适合复杂整片策划与排查" },
    ];
    const mandateActive = Boolean(activeMandate && activeMandate.status === "active");
    const isReadOnlyMode = permissionMode === "read-only";
    const hasPendingMandate = Boolean(!mandateActive && pendingMandateDraft && pendingMandateDraft.maxAmountCny > 0);
    const hasAutoBudget = !isReadOnlyMode && (mandateActive || hasPendingMandate);
    const canConfigureBudget = Boolean(onCreateMandate || onSetPendingMandate);
    const canSwitchFromReadOnly = !permissionLocked && Boolean(onPermissionChange);
    const showExecModeControl = Boolean(onPermissionChange || canConfigureBudget);
    const showThinkingSettings = !isStudio && Boolean(onThinkingLevelChange);
    const settingsModified = thinkingLevel !== "low";

    const execModeLabel = isReadOnlyMode
        ? "仅查看"
        : mandateActive && activeMandate
            ? `自动 · 余 ${formatMandateCny(activeMandate.remainingCny)}`
            : hasPendingMandate && pendingMandateDraft
                ? `自动 · ${formatMandateCny(pendingMandateDraft.maxAmountCny)}`
                : "生成前询问";

    const execModeTooltip = isReadOnlyMode
        ? "当前为仅查看分析模式，点击切换执行方式"
        : hasAutoBudget
            ? "已启用本片制作预算包：额度内连续出片，超额自动暂停询问"
            : "当前为生成前询问模式：点击可开启预算包免打断或切为仅查看";

    const execMutationDisabled = disabled || mandateBusy || Boolean(permissionLocked);

    const clearBudgetAuthorizations = () => {
        if (mandateActive) onRevokeMandate?.();
        if (pendingMandateDraft) onSetPendingMandate?.(null);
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
        setExecMenuOpen(false);
    };

    const applyCustomBudget = () => {
        if (execMutationDisabled) return;
        const parsed = Number(customBudgetText.trim());
        if (!Number.isFinite(parsed) || parsed < MIN_CUSTOM_BUDGET_CNY || parsed > MAX_CUSTOM_BUDGET_CNY) {
            setCustomBudgetError(`请输入 ${MIN_CUSTOM_BUDGET_CNY}–${MAX_CUSTOM_BUDGET_CNY} 之间的金额`);
            return;
        }
        const rounded = Math.round(parsed * 100) / 100;
        setCustomBudgetText("");
        applyBudgetAmount(rounded);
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
        setExecMenuOpen(false);
    };

    const studioAdd = isStudio ? (
        <CanvasAssistantStudioAdd
            launchpad={studioLaunchpad}
            stackSkills={studioSidebar}
            disabled={disabled}
            filesDisabled={Boolean(inputBusy)}
            onFiles={onFiles ? () => fileInput.current?.click() : undefined}
            onFolder={onFiles ? () => folderInput.current?.click() : undefined}
            onLibrary={onOpenAssetLibrary}
            onSkills={onOpenSkills}
            renderSkills={onSelectSlashSkill && onRequestSkills ? (close) => (
                <CanvasAssistantSkillPicker
                    skills={availableSkills}
                    selected={selectedSkills}
                    loading={skillsLoading}
                    error={skillsError}
                    searchable
                    onToggle={(skill) => { onSelectSlashSkill(skill); close(); }}
                    onRetry={onRequestSkills}
                    onInstall={onInstallSkill ? () => { close(); onInstallSkill(); } : undefined}
                    onCreate={onCreateSkill ? () => { close(); onCreateSkill(); } : undefined}
                />
            ) : undefined}
            onCanvas={onOpenReferences}
        />
    ) : null;
    const selectReadOnlyMode = () => {
        if (execMutationDisabled || !onPermissionChange) return;
        clearBudgetAuthorizations();
        onPermissionChange("read-only");
        setBudgetSectionOpen(false);
        setCustomBudgetError("");
        setExecMenuOpen(false);
    };

    const runtimeControls = (part: "execution" | "assistant" | "all") => (
        <>
            {part !== "execution" ? <CanvasAssistantModelPicker
                studio={isStudio}
                launchpad={studioLaunchpad}
                busy={disabled || streaming || Boolean(modelBusy)}
                hideWhenEmpty={isStudio && Boolean(studioNotice)}
                thinkingLevel={thinkingLevel}
                onThinkingLevelChange={onThinkingLevelChange}
                thinkingLocked={Boolean(permissionLocked)}
            /> : null}

            {part !== "assistant" && showExecModeControl ? anchorLaunchpadMenu(studioLaunchpad, (
                <Popover
                    open={execMenuOpen && !disabled}
                    onOpenChange={(next) => {
                        const willOpen = next && !disabled;
                        setExecMenuOpen(willOpen);
                        if (willOpen) {
                            setBudgetSectionOpen(hasAutoBudget);
                            setCustomBudgetError("");
                            setSettingsMenuOpen(false);
                        }
                    }}
                    trigger="click"
                    placement={studioLaunchpad ? "bottomLeft" : isStudio ? "topLeft" : "topRight"}
                    {...(studioLaunchpad ? launchpadMenuAnchorProps : undefined)}
                    styles={studioLaunchpad ? { root: launchpadMenuStart } : undefined}
                    motion={studioLaunchpad ? { motionName: launchpadMenuFade } : undefined}
                    arrow={studioLaunchpad ? false : undefined}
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
                                className="canvas-assistant-autoconfirm-option"
                                aria-pressed={!isReadOnlyMode && !hasAutoBudget}
                                disabled={execMutationDisabled || (isReadOnlyMode && !canSwitchFromReadOnly)}
                                onClick={selectAskBeforeSpend}
                            >
                                <span className="canvas-assistant-mode-copy">
                                    <span className="canvas-assistant-mode-title">生成前询问</span>
                                    <span className="canvas-assistant-autoconfirm-option-desc">画布可直接搭建，付费前先确认</span>
                                </span>
                                {!isReadOnlyMode && !hasAutoBudget ? <Check size={13} aria-hidden="true" /> : null}
                            </button>

                            {canConfigureBudget ? (
                                <div className="canvas-assistant-budget-tier">
                                    <button
                                        type="button"
                                        className="canvas-assistant-autoconfirm-option"
                                        aria-pressed={hasAutoBudget}
                                        aria-expanded={budgetSectionOpen}
                                        disabled={execMutationDisabled || (isReadOnlyMode && !canSwitchFromReadOnly)}
                                        onClick={() => setBudgetSectionOpen((open) => !open)}
                                    >
                                        <span className="canvas-assistant-mode-copy">
                                            <span className="canvas-assistant-mode-title">预算内自动执行</span>
                                            <span className="canvas-assistant-autoconfirm-option-desc">额度内连续出片，超额自动暂停</span>
                                            {mandateActive && activeMandate ? (
                                                <span className="canvas-assistant-autoconfirm-option-desc">上限 {formatMandateCny(activeMandate.maxAmountCny)} · 已用 {formatMandateCny(activeMandate.spentAmountCny)} · 预留 {formatMandateCny(activeMandate.reservedAmountCny)}</span>
                                            ) : hasPendingMandate && pendingMandateDraft ? (
                                                <span className="canvas-assistant-autoconfirm-option-desc">首条发送后自动按 {formatMandateCny(pendingMandateDraft.maxAmountCny)} 启用预算包</span>
                                            ) : null}
                                        </span>
                                        {hasAutoBudget ? <Check size={13} aria-hidden="true" /> : <Zap size={13} aria-hidden="true" />}
                                    </button>

                                    {budgetSectionOpen ? (
                                        <div className="canvas-assistant-budget-panel">
                                            <div className="canvas-assistant-budget-presets">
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
                                                            {formatMandateCny(amount)}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            <div className="canvas-assistant-budget-custom">
                                                <input
                                                    type="number"
                                                    min={MIN_CUSTOM_BUDGET_CNY}
                                                    max={MAX_CUSTOM_BUDGET_CNY}
                                                    step="1"
                                                    inputMode="decimal"
                                                    aria-label="自定义预算金额"
                                                    placeholder="自定义 ¥1–10000"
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
                                        </div>
                                    ) : null}
                                </div>
                            ) : null}

                            {onPermissionChange ? (
                                <>
                                    <button
                                        type="button"
                                        className="canvas-assistant-autoconfirm-option"
                                        aria-pressed={isReadOnlyMode}
                                        disabled={execMutationDisabled}
                                        onClick={selectReadOnlyMode}
                                    >
                                        <span className="canvas-assistant-mode-copy">
                                            <span className="canvas-assistant-mode-title">仅查看分析</span>
                                            <span className="canvas-assistant-autoconfirm-option-desc">只读画布与素材，不做任何修改</span>
                                        </span>
                                        {isReadOnlyMode ? <Check size={13} aria-hidden="true" /> : null}
                                    </button>
                                    <div className="canvas-assistant-edit-scope" role="group" aria-label="可修改的画布">
                                        <span className="canvas-assistant-edit-scope-label">可修改</span>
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
                    <Tooltip styles={PASSIVE_TOOLTIP_STYLES} title={studioLaunchpad || execMenuOpen ? null : execModeTooltip}>
                        <button
                            ref={execTrigger}
                            type="button"
                            className="canvas-assistant-autoconfirm-btn"
                            aria-label="执行模式"
                            aria-description={permissionMode === "full-access" ? "可修改所有画布" : undefined}
                            aria-expanded={execMenuOpen && !disabled}
                            onKeyDownCapture={execMenuOpen ? dismissExecOnEscape : undefined}
                            disabled={disabled || mandateBusy}
                        >
                            {isReadOnlyMode ? (
                                <Eye size={12} aria-hidden="true" />
                            ) : isStudio ? (
                                <LockKeyhole size={14} aria-hidden="true" />
                            ) : (
                                <ShieldCheck size={12} aria-hidden="true" />
                            )}
                            <span>{execModeLabel}</span>
                        </button>
                    </Tooltip>
                </Popover>
            )) : null}

            {part !== "execution" && showThinkingSettings ? (
                <Popover
                    open={settingsMenuOpen && !disabled}
                    onOpenChange={(next) => {
                        const willOpen = next && !disabled;
                        setSettingsMenuOpen(willOpen);
                        if (willOpen) setExecMenuOpen(false);
                    }}
                    trigger="click"
                    placement={studioLaunchpad ? "bottomRight" : "topRight"}
                    align={studioLaunchpad ? launchpadMenuAlign : undefined}
                    getPopupContainer={studioLaunchpad ? getLaunchpadMenuContainer : undefined}
                    content={
                        <div
                            className="canvas-assistant-settings-menu"
                            role="group"
                            aria-label="高级运行设置"
                            data-canvas-keyboard-scope
                            onKeyDown={(event) => event.stopPropagation()}
                        >
                            {onThinkingLevelChange ? (
                                <div className="canvas-assistant-settings-row">
                                    <span className="canvas-assistant-settings-label">思考深度</span>
                                    <Tooltip styles={PASSIVE_TOOLTIP_STYLES} title={permissionLocked ? "处理中暂不可切换思考深度" : "调节当前对话的思考深度"}>
                                        <Select
                                            className="canvas-assistant-thinking"
                                            size="small"
                                            variant="outlined"
                                            aria-label="思考深度"
                                            value={thinkingLevel}
                                            disabled={disabled || permissionLocked}
                                            placement={studioLaunchpad ? "bottomRight" : "topRight"}
                                            popupAlign={studioLaunchpad ? launchpadMenuAlign : undefined}
                                            popupMatchSelectWidth={false}
                                            getPopupContainer={(trigger) => trigger.parentElement || document.body}
                                            onChange={onThinkingLevelChange}
                                            labelRender={({ value: current }) => THINKING_SHORT_LABEL[current as AssistantThinkingLevel] || String(current ?? "")}
                                            options={thinkingOptions}
                                        />
                                    </Tooltip>
                                </div>
                            ) : null}

                        </div>
                    }
                >
                    <Tooltip styles={PASSIVE_TOOLTIP_STYLES} title={settingsMenuOpen ? null : "思考深度"}>
                        <button
                            type="button"
                            className="canvas-assistant-settings-btn"
                            aria-label="运行设置"
                            aria-expanded={settingsMenuOpen && !disabled}
                            data-modified={settingsModified ? "true" : undefined}
                            disabled={disabled}
                        >
                            <SlidersHorizontal size={13} aria-hidden="true" />
                            {settingsModified ? <span className="canvas-assistant-settings-dot" aria-hidden="true" /> : null}
                        </button>
                    </Tooltip>
                </Popover>
            ) : null}
        </>
    );

    const contextControls = showContext || (canCompact && onCompact) ? (
        <div className="canvas-assistant-context">
            {showContext && contextUsage ? (
                <Tooltip title={studioLaunchpad ? null : formatContextTooltip(contextUsage)}>
                    <span className="inline-flex items-center gap-1.5">
                        <ContextRing percent={contextUsage.percent ?? 0} />
                        <span className={`canvas-assistant-context-usage${(contextUsage.percent ?? 0) >= 80 ? " canvas-assistant-context-usage-high" : ""}`}>
                            {contextLabel}
                        </span>
                    </span>
                </Tooltip>
            ) : null}
            {canCompact && onCompact ? (
                <Tooltip title={studioLaunchpad ? null : "压缩较早对话上下文，释放更多空间"}>
                    <button
                        type="button"
                        className="canvas-assistant-compact-btn"
                        aria-label="压缩上下文"
                        disabled={disabled || streaming || permissionLocked || compacting}
                        onClick={onCompact}
                    >
                        <Minimize2 size={12} aria-hidden="true" />
                    </button>
                </Tooltip>
            ) : null}
        </div>
    ) : null;

    return (
        <div className="canvas-assistant-composer-wrap" data-variant={variant}>
            <footer
                className="canvas-assistant-composer"
                data-variant={variant}
                data-studio-launchpad={studioLaunchpad ? "true" : undefined}
                data-has-notice={isStudio && studioNotice ? "true" : undefined}
                data-assistant-node-dropzone={!disabled && onDropNodes ? "true" : undefined}
                data-node-drop-active={isNodeDropHighlighted ? "true" : undefined}
                onDragOver={event => {
                    if (disabled) return;
                    const types = event.dataTransfer.types;
                    if (onDropNodes && types.includes(CANVAS_OUTLINE_NODE_DND_TYPE)) {
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "copy";
                        if (!htmlNodeDragOver) setHtmlNodeDragOver(true);
                        return;
                    }
                    if (onFiles && types.includes("Files")) {
                        event.preventDefault();
                        event.stopPropagation();
                        event.dataTransfer.dropEffect = "copy";
                        if (!htmlNodeDragOver) setHtmlNodeDragOver(true);
                    }
                }}
                onDragLeave={event => {
                    if (htmlNodeDragOver && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setHtmlNodeDragOver(false);
                    }
                }}
                onDrop={event => {
                    setHtmlNodeDragOver(false);
                    if (disabled) return;
                    const rawNodePayload = event.dataTransfer.getData(CANVAS_OUTLINE_NODE_DND_TYPE);
                    if (onDropNodes && rawNodePayload) {
                        event.preventDefault();
                        event.stopPropagation();
                        const ids = parseCanvasNodeDragPayload(rawNodePayload);
                        if (ids.length) onDropNodes(ids);
                        return;
                    }
                    if (onFiles && event.dataTransfer.files.length) {
                        event.preventDefault();
                        event.stopPropagation();
                        onFiles([...event.dataTransfer.files]);
                    }
                }}
                onPasteCapture={event => { const files = [...event.clipboardData.files]; if (onFiles && !disabled && files.length) { event.preventDefault(); event.stopPropagation(); onFiles(files); const text = event.clipboardData.getData("text/plain"); if (text) onChange(value + text); } }}
            >
                <input ref={fileInput} type="file" multiple hidden aria-label="添加文件或素材" onChange={event => { onFiles?.([...event.target.files || []]); event.target.value = ""; }} />
                {isStudio && onFiles ? <input ref={input => { folderInput.current = input; input?.setAttribute("webkitdirectory", ""); }} type="file" multiple hidden aria-label="添加文件夹" onChange={event => { onFiles([...event.target.files || []]); event.target.value = ""; }} /> : null}
                <div className="canvas-assistant-composer-main">
                    {isNodeDropHighlighted ? (
                        <div className="canvas-assistant-drop-banner" role="status">松开添加到对话</div>
                    ) : null}
                    {!streaming && selectionAttached && selectedCount > 0 ? (
                        <div className="canvas-assistant-chips">
                            <span className="canvas-assistant-chip">
                                已选 {selectedCount} 个节点
                                <button type="button" aria-label="这条消息不带已选节点" onClick={onDetachSelection}>
                                    <X className="size-3" />
                                </button>
                            </span>
                        </div>
                    ) : null}

                    {inputContent}

                    <div ref={inputHostRef} className="canvas-assistant-input" style={{ height: height + 10 }}>
                        <CanvasResourceMentionTextarea
                            value={value}
                            references={references}
                            onChange={onChange}
                            onSelectionRangeChange={setSelectionRange}
                            caretRequest={caretRequest}
                            insertReferenceRequest={attachmentReferenceRequest}
                            fallbackSelection={selectionRange}
                            nodeSectionLabel="当前参考"
                            onBeforeKeyDown={slash.handleBeforeKeyDown}
                            onBlur={() => {
                                setEditorFocused(false);
                                slash.dismiss();
                            }}
                            onFocus={() => {
                                if (studioLaunchpad) setEditorFocused(true);
                                if (execMenuOpen) setExecMenuOpen(false);
                                if (settingsMenuOpen) setSettingsMenuOpen(false);
                            }}
                            onSubmit={() => { if (canSend) onSend(); }}
                            includeAssetLibrary
                            includeExternalAssets
                            persistedExternalReferences={persistedExternalReferences}
                            onSelectExternalReference={onSelectExternalReference}
                            containerClassName="h-full min-h-0"
                            className="thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent px-1.5 py-1 text-[var(--fs-caption)] leading-[21px] !shadow-none !outline-none !ring-0 focus:!shadow-none focus:!outline-none focus:!ring-0 placeholder:text-[var(--muted-foreground)]"
                            onContentSizeChange={setContentHeight}
                            disabled={disabled}
                            placeholder={placeholder}
                            richPlaceholder={studioLaunchpad && !disabled && !streaming
                                ? <CanvasAssistantLaunchpadPlaceholder active={!editorFocused} fallback={placeholder} />
                                : undefined}
                            aria-label="给助手的消息"
                        />
                        <CanvasAssistantSlashMenu
                            open={slash.open}
                            anchor={inputHostRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea') || inputHostRef.current}
                            cursorOffset={effectiveSelectionEnd}
                            query={slash.query}
                            skills={slash.skills}
                            selectedSkills={selectedSkills}
                            loading={skillsLoading}
                            error={skillsError}
                            activeIndex={slash.activeIndex}
                            onActiveIndexChange={slash.setActiveIndex}
                            onSelect={slash.selectSkill}
                            onClose={slash.dismiss}
                            onInstall={onInstallSkill}
                            onRetry={onRequestSkills}
                        />
                    </div>
                    {disabled && disabledReason ? <span className="canvas-assistant-meta">{disabledReason}</span> : null}
                    {compactNotice ? <span className="canvas-assistant-meta" role="status">{compactNotice}</span> : null}

                    {skillChips}
                    <div className="canvas-assistant-composer-bar">
                        <div className="canvas-assistant-composer-tools">
                            {studioAdd}
                            {isStudio ? runtimeControls("execution") : null}
                            {!isStudio && onFiles ? (
                                <Tooltip title="添加文件或素材">
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label="添加文件或素材"
                                        disabled={disabled || inputBusy}
                                        onClick={() => fileInput.current?.click()}
                                    >
                                        <Paperclip size={15} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            ) : null}
                            {!isStudio && onOpenReferences ? (
                                <Tooltip title="引用画布素材">
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label="画布素材"
                                        aria-expanded={Boolean(referencesActive)}
                                        data-active={referencesActive ? "true" : undefined}
                                        disabled={disabled}
                                        onClick={onOpenReferences}
                                    >
                                        <ImagePlus size={15} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            ) : null}
                            {!isStudio && onOpenSkills ? (
                                <Tooltip title="选择技能">
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label="选择技能"
                                        aria-expanded={Boolean(skillsActive)}
                                        data-active={skillsActive ? "true" : undefined}
                                        disabled={disabled}
                                        onClick={onOpenSkills}
                                    >
                                        <Sparkles size={15} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            ) : null}

                            {!studioSidebar ? contextControls : null}
                        </div>

                        <div className="canvas-assistant-composer-actions">
                            {isStudio ? (
                                <div className="canvas-assistant-studio-controls" aria-label="助手运行设置">
                                    {runtimeControls("assistant")}
                                </div>
                            ) : null}
                            {streaming ? (
                                <>
                                    <Button size="small" disabled={!canSend} loading={supplementBusy} onClick={onSend}>补充</Button>
                                    <Tooltip title={studioLaunchpad ? null : "停止当前处理"}>
                                        <Button size="small" shape="circle" aria-label="停止" icon={<Square className="size-3" />} onClick={onStop} />
                                    </Tooltip>
                                </>
                            ) : (
                                <Tooltip title={studioLaunchpad ? null : "Enter 发送 · Shift + Enter 换行"} placement="topRight">
                                    <Button
                                        className="canvas-assistant-send"
                                        shape="circle"
                                        type="primary"
                                        aria-label="发送"
                                        disabled={!canSend}
                                        icon={<ArrowUp className="size-4" aria-hidden="true" />}
                                        onClick={onSend}
                                    />
                                </Tooltip>
                            )}
                        </div>
                    </div>
                    {studioSidebar ? contextControls : null}
                </div>
                {isStudio && studioNotice ? (
                    <div className="canvas-assistant-composer-notice-lip">{studioNotice}</div>
                ) : null}
            </footer>

            {!isStudio ? (
                <div className="canvas-assistant-control-rail" aria-label="助手运行设置">
                    {runtimeControls("all")}
                </div>
            ) : null}
        </div>
    );
}
