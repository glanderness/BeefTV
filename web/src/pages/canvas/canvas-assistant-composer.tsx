import { Popover } from "@/components/ui/base/popover";
import { Select } from "@/components/ui/base/select";
import { ArrowUp, ImagePlus, Maximize2, Minimize2, Paperclip, Scan, SlidersHorizontal, Sparkles, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatShortcutLabel, useShortcutCombo } from "@/stores/use-shortcuts-store";

import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import { l as pickLocale, useI18n } from "@/i18n";
import { CANVAS_OUTLINE_NODE_DND_TYPE, parseCanvasNodeDragPayload } from "@/lib/canvas/canvas-node-dnd";
import type { CanvasReferenceInsertRequest } from "@/components/canvas/canvas-resource-mention-textarea";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { ProviderExternalAssetSnapshot } from "@/lib/provider-external-assets";
import { resolveAssistantModel, resolveAssistantSupportedThinkingLevels } from "@/lib/assistant-model";
import { clampAssistantThinkingLevel, type AssistantContextUsage, type AssistantModelInfo, type AssistantPermissionMode, type AssistantProductionMandate, type AssistantSkillSelection, type AssistantThinkingLevel, type CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { useConfigStore } from "@/stores/use-config-store";
import type { AssistantPromptTemplate } from "@/services/api/assistant-personalization";
import type { Skill } from "@/services/api/skills";
import { CanvasAssistantExecutionMenu } from "./canvas-assistant-execution-menu";
import { CanvasAssistantLaunchpadPlaceholder } from "./canvas-assistant-launchpad-placeholder";
import { CanvasAssistantModelPicker } from "./canvas-assistant-model-picker";
import { CanvasAssistantSlashMenu, useAssistantSlashSkill } from "./canvas-assistant-slash-menu";
import { CanvasAssistantStudioAdd } from "./canvas-assistant-studio-add";
import { CanvasAssistantSkillPicker } from "./canvas-assistant-skill-picker";
import { getLaunchpadMenuContainer, launchpadMenuAlign } from "./canvas-assistant-launchpad-menu";
import "./canvas-assistant-composer.css";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";
import "./canvas-assistant-studio.css";

const LINE_HEIGHT = 21;
const MIN_LINES = 2;
const MAX_LINES = 7;
const MAX_LINES_LAUNCHPAD = 12;
const INPUT_VERTICAL_PADDING = 8;

const THINKING_SHORT_LABEL: Record<AssistantThinkingLevel, string> = {
    off: "关闭",
    minimal: "极简",
    low: "轻量",
    medium: "标准",
    high: "深度",
};

const PASSIVE_TOOLTIP_STYLES = {
    root: { pointerEvents: "none" as const },
    container: { pointerEvents: "none" as const },
};

function formatUsageCount(count: number): string {
    if (!Number.isFinite(count) || count <= 0) return "0";
    if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(count));
}

function formatContextTooltip(usage: AssistantContextUsage, showCompactHint: boolean): string {
    const parts: string[] = [];
    if (usage.contextWindow > 0) {
        parts.push(pickLocale(
            `当前对话占用约 ${formatUsageCount(usage.estimatedTokens)} / ${formatUsageCount(usage.contextWindow)}`,
            `Context usage: ~${formatUsageCount(usage.estimatedTokens)} / ${formatUsageCount(usage.contextWindow)}`,
        ));
    } else {
        parts.push(pickLocale(
            `当前对话占用约 ${formatUsageCount(usage.estimatedTokens)}`,
            `Context usage: ~${formatUsageCount(usage.estimatedTokens)}`,
        ));
    }
    if (usage.cacheRead > 0) {
        parts.push(pickLocale(`已复用缓存 ${formatUsageCount(usage.cacheRead)}`, `${formatUsageCount(usage.cacheRead)} cached`));
    }
    const percent = usage.percent ?? 0;
    const hint = percent >= 80
        ? (showCompactHint
            ? pickLocale("接近上限时会自动压缩较早对话，也可点击右侧按钮立即压缩或新开对话。", "Older turns auto-compact near the limit, or click Compact / start a new chat.")
            : pickLocale("接近上限时会自动压缩较早对话，也可以新开对话释放空间。", "Older turns auto-compact near the limit, or start a new chat."))
        : pickLocale("对话较长接近上限时会自动压缩较早内容，保持回复稳定。", "Long chats auto-compact near the limit to stay fast.");
    return `${parts.join(" · ")}${pickLocale("。", ". ")}${hint}`;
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
    selectedAssetReferences?: CanvasResourceReference[];
    persistedExternalReferences?: Record<string, ProviderExternalAssetSnapshot>;
    onSelectExternalReference?: (reference: CanvasResourceReference) => void;
    onLocateReferenceNode?: (nodeId: string) => void;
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
    onOpenTemplates?: () => void;
    renderTemplates?: (close: () => void) => React.ReactNode;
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
    hostModel?: AssistantModelInfo | null;
    activeMandate?: AssistantProductionMandate | null;
    pendingMandateDraft?: CreateAssistantMandateInput | null;
    mandateBusy?: boolean;
    onCreateMandate?: (input: CreateAssistantMandateInput) => void;
    onSetPendingMandate?: (input: CreateAssistantMandateInput | null) => void;
    onRevokeMandate?: () => void;
    onOptOutMandate?: () => void;
    contextUsage?: AssistantContextUsage | null;
    canCompact?: boolean;
    compacting?: boolean;
    compactNotice?: string | null;
    onCompact?: () => void;
    availableSkills?: Skill[];
    suggestedSkillId?: string;
    availablePrompts?: AssistantPromptTemplate[];
    selectedSkills?: AssistantSkillSelection[];
    skillsLoading?: boolean;
    skillsError?: string;
    onSelectSlashSkill?: (skill: Skill) => void;
    onRequestSkills?: () => void;
    onRequestPrompts?: () => void;
    onInstallSkill?: () => void;
    onDropNodes?: (nodeIds: string[]) => void;
    nodeDropActive?: boolean;
    attachmentReferenceRequest?: CanvasReferenceInsertRequest | null;
    externalCaretRequest?: { offset: number; key: number } | null;
    variant?: "compact" | "studio";
    studioLaunchpad?: boolean;
    studioSidebar?: boolean;
    studioNotice?: React.ReactNode;
    stageCaptureActive?: boolean;
    onToggleStageCapture?: () => void;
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
    selectedAssetReferences,
    persistedExternalReferences,
    onSelectExternalReference,
    onLocateReferenceNode,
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
    onOpenTemplates,
    renderTemplates,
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
    hostModel = null,
    activeMandate = null,
    pendingMandateDraft = null,
    mandateBusy = false,
    onCreateMandate,
    onSetPendingMandate,
    onRevokeMandate,
    onOptOutMandate,
    contextUsage,
    canCompact,
    compacting,
    compactNotice,
    onCompact,
    availableSkills = [],
    suggestedSkillId,
    availablePrompts = [],
    selectedSkills = [],
    skillsLoading = false,
    skillsError = "",
    onSelectSlashSkill,
    onRequestSkills,
    onRequestPrompts,
    onInstallSkill,
    onDropNodes,
    nodeDropActive = false,
    attachmentReferenceRequest,
    externalCaretRequest = null,
    variant = "compact",
    studioLaunchpad = false,
    studioSidebar = false,
    studioNotice,
    stageCaptureActive = false,
    onToggleStageCapture,
}: Props) {
    const { l } = useI18n();
    const regionShortcutLabel = formatShortcutLabel(useShortcutCombo("assistant-region"));
    const isStudio = variant === "studio";
    const [contentHeight, setContentHeight] = useState(LINE_HEIGHT);
    const [composerExpanded, setComposerExpanded] = useState(false);
    const [inputScrolled, setInputScrolled] = useState(false);
    const [editorFocused, setEditorFocused] = useState(false);
    const [execMenuOpen, setExecMenuOpen] = useState(false);
    const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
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
        availablePrompts,
        skillsLoading,
        skillsError,
        onChange,
        onSelectSkill: onSelectSlashSkill,
        onRequestSkills,
        onRequestPrompts,
        onCaretMove: requestCaretOffset,
    });
    const isNodeDropHighlighted = !disabled && (nodeDropActive || htmlNodeDragOver);
    const maxLines = studioLaunchpad ? MAX_LINES_LAUNCHPAD : MAX_LINES;
    const maxDefaultHeight = maxLines * LINE_HEIGHT;
    const isContentOverflowing = contentHeight > maxDefaultHeight + 2;
    const showExpandToggle = isContentOverflowing || composerExpanded;
    const height = Math.min(maxDefaultHeight, Math.max(MIN_LINES * LINE_HEIGHT, contentHeight));
    useEffect(() => {
        if (!value.trim() && composerExpanded) {
            setComposerExpanded(false);
        }
    }, [value, composerExpanded]);
    useEffect(() => {
        const host = inputHostRef.current;
        if (!host) return;
        const syncScrolled = (event?: Event) => {
            if (event?.target instanceof HTMLElement && !event.target.matches('[role="textbox"], textarea')) {
                return;
            }
            const target = event?.target instanceof HTMLElement
                ? event.target
                : host.querySelector<HTMLElement>('[role="textbox"], textarea');
            const next = Boolean(target && target.scrollTop > 2);
            setInputScrolled((prev) => (prev === next ? prev : next));
        };
        syncScrolled();
        host.addEventListener("scroll", syncScrolled, { passive: true, capture: true });
        return () => host.removeEventListener("scroll", syncScrolled, { capture: true });
    }, [composerExpanded, isContentOverflowing]);
    const shortcutHint = availablePrompts.length > 0
        ? l("输入 @ 引用素材，/ 选择指令或技能", "Type @ to reference media, / for prompts or skills")
        : l("输入 @ 引用素材，/ 选择技能", "Type @ to reference media, / for skills");
    const placeholder = streaming
        ? l("补充这次创作的要求…", "Add a follow-up instruction…")
        : studioLaunchpad && disabled && !disabledReason
            ? l("登录后即可输入创意开始创作", "Sign in to start creating")
            : studioLaunchpad ? shortcutHint : l(`描述你的想法，${shortcutHint}`, `Describe your idea — ${shortcutHint}`);
    const canSend = !disabled && !compacting && (!streaming || canSupplement) && !supplementBusy && !inputBusy && !sendBlocked && (Boolean(value.trim()) || Boolean(hasAttachments));
    const showContext = Boolean(contextUsage && (contextUsage.estimatedTokens > 0 || canCompact));
    const contextLabel = contextUsage
        ? (typeof contextUsage.percent === "number" ? l(`上下文 ${contextUsage.percent}%`, `Context ${contextUsage.percent}%`) : l(`上下文 ${formatUsageCount(contextUsage.estimatedTokens)}`, `Context ${formatUsageCount(contextUsage.estimatedTokens)}`))
        : "";
    const config = useConfigStore((state) => state.config);
    const supportedThinkingLevels = resolveAssistantSupportedThinkingLevels(config, resolveAssistantModel(config), hostModel);
    const effectiveThinkingLevel = clampAssistantThinkingLevel(thinkingLevel, supportedThinkingLevels);
    const thinkingShortLabels: Record<AssistantThinkingLevel, string> = {
        off: l("关闭", "Off"),
        minimal: l("极简", "Min"),
        low: l("轻量", "Low"),
        medium: l("标准", "Med"),
        high: l("深度", "High"),
    };
    const allThinkingOptions: Array<{ value: AssistantThinkingLevel; label: string; title: string }> = [
        { value: "off", label: l("关闭思考", "Off"), title: l("直接回答，不展开思考过程", "Answer directly without reasoning") },
        { value: "minimal", label: l("极简思考", "Minimal"), title: l("仅做简短思考", "Brief reasoning") },
        { value: "low", label: l("轻量思考", "Low"), title: l("默认强度，兼顾速度与规划质量", "Default balance of speed and planning") },
        { value: "medium", label: l("标准思考", "Medium"), title: l("适合分镜拆解和多步修改", "Great for storyboards and multi-step edits") },
        { value: "high", label: l("深度思考", "High"), title: l("适合复杂整片策划与排查", "Best for complex productions and debugging") },
    ];
    const thinkingOptions = allThinkingOptions.filter((option) => supportedThinkingLevels.includes(option.value));
    const showExecModeControl = Boolean(onPermissionChange || onCreateMandate || onSetPendingMandate);
    const showThinkingSettings = !isStudio && Boolean(onThinkingLevelChange) && supportedThinkingLevels.length > 1;
    const settingsModified = effectiveThinkingLevel !== clampAssistantThinkingLevel("low", supportedThinkingLevels);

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
            onTemplates={onOpenTemplates}
            renderTemplates={renderTemplates}
            renderSkills={onSelectSlashSkill && onRequestSkills ? (close) => (
                <CanvasAssistantSkillPicker
                    skills={availableSkills}
                    suggestedId={suggestedSkillId}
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
                hostModel={hostModel}
            /> : null}

            {part !== "assistant" && showExecModeControl ? (
                <CanvasAssistantExecutionMenu
                    open={execMenuOpen}
                    onOpenChange={(willOpen) => {
                        setExecMenuOpen(willOpen);
                        if (willOpen) setSettingsMenuOpen(false);
                    }}
                    disabled={disabled}
                    isStudio={isStudio}
                    studioLaunchpad={studioLaunchpad}
                    permissionMode={permissionMode}
                    permissionLocked={permissionLocked}
                    onPermissionChange={onPermissionChange}
                    activeMandate={activeMandate}
                    pendingMandateDraft={pendingMandateDraft}
                    mandateBusy={mandateBusy}
                    onCreateMandate={onCreateMandate}
                    onSetPendingMandate={onSetPendingMandate}
                    onRevokeMandate={onRevokeMandate}
                    onOptOutMandate={onOptOutMandate}
                />
            ) : null}

            {part !== "execution" && showThinkingSettings ? (
                <Popover
                    classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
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
                                    <span className="canvas-assistant-settings-label">{l("思考深度", "Thinking")}</span>
                                    <Tooltip title={permissionLocked ? l("处理中暂不可切换思考深度", "Cannot change thinking depth while running") : l("调节当前对话的思考深度", "Adjust reasoning depth for this chat")}>
                                        <Select
                                            className="canvas-assistant-thinking"
                                            size="small"
                                            variant="outlined"
                                            aria-label={l("思考深度", "Thinking depth")}
                                            value={effectiveThinkingLevel}
                                            disabled={disabled || permissionLocked}
                                            placement={studioLaunchpad ? "bottomRight" : "topRight"}
                                            popupAlign={studioLaunchpad ? launchpadMenuAlign : undefined}
                                            popupMatchSelectWidth={false}
                                            getPopupContainer={(trigger) => trigger.parentElement || document.body}
                                            onChange={onThinkingLevelChange}
                                            labelRender={({ value: current }) => thinkingShortLabels[current as AssistantThinkingLevel] || String(current ?? "")}
                                            options={thinkingOptions}
                                        />
                                    </Tooltip>
                                </div>
                            ) : null}

                        </div>
                    }
                >
                    <Tooltip title={settingsMenuOpen ? null : l("思考深度", "Thinking depth")}>
                        <button
                            type="button"
                            className="canvas-assistant-settings-btn"
                            aria-label={l("运行设置", "Runtime settings")}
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
                <Tooltip title={studioLaunchpad ? null : formatContextTooltip(contextUsage, Boolean(canCompact && onCompact))}>
                    <span className="inline-flex items-center gap-1.5">
                        <ContextRing percent={contextUsage.percent ?? 0} />
                        <span className={`canvas-assistant-context-usage${(contextUsage.percent ?? 0) >= 80 ? " canvas-assistant-context-usage-high" : ""}`}>
                            {contextLabel}
                        </span>
                    </span>
                </Tooltip>
            ) : null}
            {canCompact && onCompact ? (
                <Tooltip

                    title={studioLaunchpad ? null : ((contextUsage?.percent ?? 0) >= 80 ? l("对话空间快满了，点此立即压缩较早内容", "Context almost full — click to compact earlier turns") : l("压缩较早对话内容，释放更多空间", "Compact earlier turns to free up context"))}
                >
                    <button
                        type="button"
                        className={`canvas-assistant-compact-btn${(contextUsage?.percent ?? 0) >= 80 ? " canvas-assistant-context-usage-high" : ""}`}
                        aria-label={l("压缩上下文", "Compact context")}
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
                data-studio-sidebar={studioSidebar ? "true" : undefined}
                data-streaming={streaming ? "true" : undefined}
                data-disabled={disabled ? "true" : undefined}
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
                <input ref={fileInput} type="file" multiple hidden aria-label={l("添加文件或素材", "Attach files or media")} onChange={event => { onFiles?.([...event.target.files || []]); event.target.value = ""; }} />
                {isStudio && onFiles ? <input ref={input => { folderInput.current = input; input?.setAttribute("webkitdirectory", ""); }} type="file" multiple hidden aria-label={l("添加文件夹", "Attach folder")} onChange={event => { onFiles([...event.target.files || []]); event.target.value = ""; }} /> : null}
                <div className="canvas-assistant-composer-main" data-assistant-composer-root="true">
                    {isNodeDropHighlighted ? (
                        <div className="canvas-assistant-drop-banner" role="status">{l("松开添加到对话", "Drop to attach to chat")}</div>
                    ) : null}
                    {!streaming && selectionAttached && selectedCount > 0 ? (
                        <div className="canvas-assistant-chips">
                            <span className="canvas-assistant-chip">
                                {l(`已选 ${selectedCount} 个节点`, `${selectedCount} ${selectedCount === 1 ? "node" : "nodes"} selected`)}
                                <button type="button" aria-label={l("这条消息不带已选节点", "Detach selected nodes")} onClick={onDetachSelection}>
                                    <X className="size-3" />
                                </button>
                            </span>
                        </div>
                    ) : null}

                    {inputContent}

                    <div
                        ref={inputHostRef}
                        className="canvas-assistant-input"
                        data-expanded={composerExpanded ? "true" : undefined}
                        data-has-expand={showExpandToggle ? "true" : undefined}
                        data-scrolled={inputScrolled ? "true" : undefined}
                        style={
                            composerExpanded
                                ? ({ "--assistant-composer-expanded-h": `${Math.max(contentHeight, maxDefaultHeight) + INPUT_VERTICAL_PADDING}px` } as React.CSSProperties)
                                : { height: height + INPUT_VERTICAL_PADDING }
                        }
                    >
                        {showExpandToggle ? (
                            <Tooltip title={composerExpanded ? l("收起输入框", "Collapse input") : l("展开输入框", "Expand input")}>
                                <button
                                    type="button"
                                    data-testid="assistant-composer-expand-btn"
                                    className="canvas-assistant-input-expand"
                                    aria-label={composerExpanded ? l("收起输入框", "Collapse input") : l("展开输入框", "Expand input")}
                                    aria-pressed={composerExpanded}
                                    onClick={() => setComposerExpanded((prev) => !prev)}
                                >
                                    {composerExpanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                                </button>
                            </Tooltip>
                        ) : null}
                        <CanvasResourceMentionTextarea
                            value={value}
                            references={references}
                            selectedAssetReferences={selectedAssetReferences}
                            onChange={onChange}
                            onSelectionRangeChange={setSelectionRange}
                            onLocateReferenceNode={onLocateReferenceNode}
                            caretRequest={caretRequest}
                            insertReferenceRequest={attachmentReferenceRequest}
                            fallbackSelection={selectionRange}
                            nodeSectionLabel={l("当前参考", "References")}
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
                            aria-label={l("给助手的消息", "Message to Agent")}
                        />
                        <CanvasAssistantSlashMenu
                            open={slash.open}
                            anchor={inputHostRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea') || inputHostRef.current}
                            cursorOffset={effectiveSelectionEnd}
                            query={slash.query}
                            prompts={slash.prompts}
                            skills={slash.skills}
                            selectedSkills={selectedSkills}
                            loading={skillsLoading}
                            error={skillsError}
                            activeIndex={slash.activeIndex}
                            onActiveIndexChange={slash.setActiveIndex}
                            onSelectPrompt={slash.selectPrompt}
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
                            {onToggleStageCapture ? (
                                <Tooltip title={l(`框选画布或画面任意区域问助手（${regionShortcutLabel}）`, `Capture a region of the canvas to ask the agent (${regionShortcutLabel})`)}>
                                    <button
                                        type="button"
                                        data-testid="assistant-stage-region-capture-btn"
                                        className={isStudio ? "canvas-assistant-studio-add" : "canvas-assistant-icon-btn"}
                                        aria-label={l("框选画面问助手", "Capture region for agent")}
                                        aria-pressed={Boolean(stageCaptureActive)}
                                        data-active={stageCaptureActive ? "true" : undefined}
                                        disabled={disabled}
                                        onClick={onToggleStageCapture}
                                    >
                                        <Scan size={14} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            ) : null}
                            {isStudio ? runtimeControls("execution") : null}
                            {!isStudio && onFiles ? (
                                <Tooltip title={l("添加文件或素材", "Attach files or media")}>
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label={l("添加文件或素材", "Attach files or media")}
                                        disabled={disabled || inputBusy}
                                        onClick={() => fileInput.current?.click()}
                                    >
                                        <Paperclip size={15} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            ) : null}
                            {!isStudio && onOpenReferences ? (
                                <Tooltip title={l("引用画布素材", "Reference canvas media")}>
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label={l("画布素材", "Canvas media")}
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
                                <Tooltip title={l("选择技能", "Choose skills")}>
                                    <button
                                        type="button"
                                        className="canvas-assistant-icon-btn"
                                        aria-label={l("选择技能", "Choose skills")}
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
                                <div className="canvas-assistant-studio-controls" aria-label={l("助手运行设置", "Agent settings")}>
                                    {runtimeControls("assistant")}
                                </div>
                            ) : null}
                            {streaming ? (
                                <>
                                    <Tooltip title={studioLaunchpad ? null : l("运行中补充新要求，不会打断当前任务", "Send a follow-up instruction without stopping the current run")}>
                                        <Button size="sm" disabled={!canSend} loading={supplementBusy} onClick={onSend}>{l("补充", "Steer")}</Button>
                                    </Tooltip>
                                    <Tooltip title={studioLaunchpad ? null : l("停止当前处理", "Stop current task")}>
                                        <Button size="sm" shape="circle" aria-label={l("停止", "Stop")} icon={<Square className="size-3" />} onClick={onStop} />
                                    </Tooltip>
                                </>
                            ) : (
                                <Tooltip title={studioLaunchpad ? null : l("Enter 发送 · Shift + Enter 换行", "Enter to send · Shift + Enter for newline")} placement="topRight">
                                    <Button
                                        className="canvas-assistant-send"
                                        shape="circle"
                                        variant="primary"
                                        aria-label={l("发送", "Send")}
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
                <div className="canvas-assistant-control-rail" aria-label={l("助手运行设置", "Agent settings")}>
                    {runtimeControls("all")}
                </div>
            ) : null}
        </div>
    );
}
