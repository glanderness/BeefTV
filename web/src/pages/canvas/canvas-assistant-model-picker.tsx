import { Popover } from "@/components/ui/base/popover";
import { Select } from "@/components/ui/base/select";
import { Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ModelProviderMenu } from "@/components/model-provider-menu";
import { useI18n } from "@/i18n";
import { assistantModelOptions, resolveAssistantModel, resolveAssistantSupportedThinkingLevels } from "@/lib/assistant-model";
import { canvasMenuClass, canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { groupModelsByDisplayName, type DisplayModelGroup } from "@/lib/model-selection";
import { filterVisibleModels, isModelPinned } from "@/lib/user-model-preferences";
import { clampAssistantThinkingLevel, type AssistantModelInfo, type AssistantThinkingLevel } from "@/services/api/agent-assistant";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { modelDisplayName, resolveModelChannel, useConfigStore } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { anchorLaunchpadMenu, dismissLaunchpadMenuOnEscape, getLaunchpadMenuContainer, launchpadMenuAlign, launchpadMenuAnchorProps, launchpadMenuEnd, launchpadMenuFade, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";

const THINKING_LABELS: Record<AssistantThinkingLevel, string> = {
    off: "关闭", minimal: "极简", low: "轻量", medium: "标准", high: "深度",
};

export function CanvasAssistantModelPicker({ busy, hideWhenEmpty = false, studio = false, launchpad = false, thinkingLevel = "low", onThinkingLevelChange, thinkingLocked = false, hostModel }: { busy: boolean; hideWhenEmpty?: boolean; studio?: boolean; launchpad?: boolean; thinkingLevel?: AssistantThinkingLevel; onThinkingLevelChange?: (level: AssistantThinkingLevel) => void; thinkingLocked?: boolean; hostModel?: AssistantModelInfo | null }) {
    const { l } = useI18n();
    const [open, setOpen] = useState(false);
    const [view, setView] = useState<"effort" | "models">("effort");
    const trigger = useRef<HTMLButtonElement>(null);
    const menuPanel = useAssistantMenuPanel(open && !busy, trigger, launchpad, view);
    const dismissOnEscape = (event: KeyboardEvent) =>
        dismissLaunchpadMenuOnEscape(event, () => setOpen(false), trigger.current);
    const rawTheme = useActiveTheme();
    const theme = (canvasThemes[rawTheme as keyof typeof canvasThemes] ?? canvasThemes.dark) as CanvasTheme;
    const config = useConfigStore((state) => state.config);
    const selected = resolveAssistantModel(config);
    const allOptions = useMemo(() => assistantModelOptions(config), [config]);
    const visibleOptions = useMemo(
        () => filterVisibleModels(config, allOptions, selected),
        [allOptions, config, selected],
    );
    const optionGroups = useMemo(() => (
        config.channels
            .map((channel) => {
                const models = visibleOptions.filter((model) => resolveModelChannel(config, model).id === channel.id);
                return {
                    key: channel.id,
                    label: channel.name || "未命名渠道",
                    models: groupModelsByDisplayName(config, models),
                };
            })
            .filter((group) => group.models.length > 0)
    ), [config, visibleOptions]);
    const pinnedModelGroups = useMemo(() => {
        const pinned: DisplayModelGroup[] = [];
        for (const group of optionGroups) {
            for (const modelGroup of group.models) {
                if (modelGroup.models.some((modelKey) => isModelPinned(config, modelKey))) {
                    pinned.push(modelGroup);
                }
            }
        }
        return pinned;
    }, [config, optionGroups]);
    const options = useMemo(() => visibleOptions.map((value) => {
        const channel = resolveModelChannel(config, value);
        const label = modelDisplayName(config, value);
        return { value, label, channel: channel.name, title: `${label} · ${channel.name}` };
    }), [config, visibleOptions]);
    if (hideWhenEmpty && options.length === 0) {
        return null;
    }
    const nameCounts = new Map<string, number>();
    if (studio) {
        for (const { label } of options) nameCounts.set(label, (nameCounts.get(label) ?? 0) + 1);
    }
    const menuOptions = studio && !launchpad
        ? Array.from(new Set(options.map((option) => option.channel)), (label) => ({ label, options: options.filter((option) => option.channel === label) }))
        : options.map((option) => (nameCounts.get(option.label) ?? 0) > 1 ? { ...option, label: option.title } : option);
    const setModel = (value: string) => {
        const latest = useConfigStore.getState().config;
        if (!busy && assistantModelOptions(latest).includes(value)) {
            const channelId = resolveModelChannel(latest, value).id;
            if (channelId) {
                useCreationPreferencesStore.getState().rememberModelProvider("assistant", channelId);
            }
            useConfigStore.getState().updateConfig("assistantModel", value);
            if (isWebWorkspaceMode()) {
                void import("@/services/web-default-models").then(({ saveWebDefaultModelOverride }) => {
                    saveWebDefaultModelOverride("assistantModel", value);
                });
            }
        }
    };
    if (studio) {
        const selectedOption = options.find((option) => option.value === selected);
        const selectedLabel = selectedOption?.label ?? l("选择模型", "Select Model");
        const supportedLevels = resolveAssistantSupportedThinkingLevels(config, selected, hostModel);
        const canAdjustThinking = Boolean(onThinkingLevelChange) && supportedLevels.length > 1;
        const effectiveLevel = clampAssistantThinkingLevel(thinkingLevel, supportedLevels);
        const lastEffortIndex = Math.max(1, supportedLevels.length - 1);
        const effortIndex = Math.max(0, supportedLevels.indexOf(effectiveLevel));
        const effortLabels: Record<AssistantThinkingLevel, string> = {
            off: l("关闭", "Off"),
            minimal: l("极简", "Minimal"),
            low: l("轻量", "Low"),
            medium: l("标准", "Medium"),
            high: l("深度", "High"),
        };
        const effortLabel = effortLabels[effectiveLevel] ?? THINKING_LABELS[effectiveLevel];
        const menu = (
            <Popover
                open={open && !busy}
                onOpenChange={(next) => { setOpen(next && !busy); if (next) setView("effort"); }}
                trigger="click"
                placement={launchpad ? "bottomRight" : "topRight"}
                {...(launchpad ? launchpadMenuAnchorProps : undefined)}
                motion={launchpad ? { motionName: launchpadMenuFade } : undefined}
                arrow={false}
                classNames={{ root: "app-menu-popup", container: launchpad ? "app-menu-surface" : canvasMenuClass(theme) }}
                styles={{ root: launchpad ? launchpadMenuEnd : undefined }}
                content={<div ref={menuPanel} className="canvas-assistant-model-effort-menu" data-view={view} data-canvas-keyboard-scope onKeyDown={(event) => { dismissOnEscape(event); event.stopPropagation(); }}>
                    {view === "effort" ? <>
                        {canAdjustThinking ? <div className="canvas-assistant-effort-level">{effortLabel}</div> : null}
                        <button type="button" className="canvas-assistant-model-effort-forward" onClick={() => setView("models")} aria-label={l("选择模型", "Select Model")}>
                            <span className="canvas-assistant-model-effort-name">{selectedLabel}</span>
                            <ChevronRight size={13} aria-hidden="true" />
                        </button>
                        {canAdjustThinking ? (
                            <div className="canvas-assistant-effort-scale"
                                style={{ "--effort-progress": `${effortIndex / lastEffortIndex * 100}%` } as CSSProperties}>
                                <input type="range" min={0} max={lastEffortIndex} step={1} value={effortIndex}
                                    aria-label={l("思考强度", "Thinking effort")} aria-valuetext={effortLabel}
                                    disabled={busy || thinkingLocked}
                                    onChange={(event) => onThinkingLevelChange?.(supportedLevels[event.currentTarget.valueAsNumber]!)} />
                                <span className="canvas-assistant-effort-track" aria-hidden="true">
                                    <span className="canvas-assistant-effort-steps">
                                        <span className="canvas-assistant-effort-indicator" />
                                        {supportedLevels.map((level) => <span className="canvas-assistant-effort-tick" key={level} />)}
                                    </span>
                                </span>
                            </div>
                        ) : null}
                        {canAdjustThinking && thinkingLocked ? <span className="canvas-assistant-effort-locked">{l("处理中暂不可调整思考强度", "Cannot adjust thinking while running")}</span> : null}
                    </> : <>
                        <button type="button" className="canvas-assistant-model-list-back" onClick={() => setView("effort")}>
                            <ChevronLeft size={16} aria-hidden="true" />{l("选择模型", "Select Model")}
                        </button>
                        {optionGroups.length > 0 ? (
                            <ModelProviderMenu
                                groups={optionGroups}
                                pinnedModels={pinnedModelGroups}
                                current={selected}
                                capability="text"
                                preferenceKey="assistant"
                                theme={theme}
                                renderOption={(modelGroup, scope) => {
                                    const targetModel = modelGroup.models.includes(selected) ? selected : modelGroup.models[0]!;
                                    const isSelected = modelGroup.models.includes(selected);
                                    const channelName = resolveModelChannel(config, targetModel).name || "";
                                    const title = channelName ? `${modelGroup.label} · ${channelName}` : modelGroup.label;
                                    return (
                                        <button
                                            key={`${scope || "provider"}:${modelGroup.key}:${targetModel}`}
                                            type="button"
                                            role="option"
                                            aria-selected={isSelected}
                                            className="provider-model-menu-row"
                                            title={title}
                                            onClick={() => {
                                                setModel(targetModel);
                                                setView("effort");
                                            }}
                                        >
                                            <span className="truncate">{modelGroup.label}</span>
                                            {isSelected ? <Check aria-hidden="true" /> : null}
                                        </button>
                                    );
                                }}
                            />
                        ) : (
                            <div className="px-2 py-2 text-xs text-foreground/55">{l("暂无可用模型", "No available models")}</div>
                        )}
                    </>}
                </div>}
            >
                <button ref={trigger} type="button" className="canvas-assistant-model-effort-trigger" aria-label={l("模型与思考强度", "Model & thinking effort")}
                    aria-expanded={open && !busy} title={selectedLabel}
                    onKeyDownCapture={open ? dismissOnEscape : undefined}
                    disabled={busy || options.length === 0}>
                    <span className="canvas-assistant-model-effort-name">{selectedLabel}</span>
                    {launchpad ? <ChevronDown className="launchpad-chevron" size={13} aria-hidden="true" /> : null}
                </button>
            </Popover>
        );
        return anchorLaunchpadMenu(launchpad, menu);
    }
    return (
        <Select<string>
            className="canvas-assistant-model"
            aria-label={l("助手模型", "Agent model")}
            title={launchpad ? "" : selected ? modelDisplayName(config, selected) : undefined}
            size="small"
            variant="borderless"
            prefix={undefined}
            value={selected || undefined}
            placeholder={options.length ? l("选择助手模型", "Select model") : l("暂无可用模型", "No models available")}
            options={menuOptions}
            showSearch={false}
            disabled={busy || options.length === 0}
            placement={launchpad ? "bottomRight" : "topLeft"}
            popupAlign={launchpad ? launchpadMenuAlign : undefined}
            getPopupContainer={launchpad ? getLaunchpadMenuContainer : undefined}
            popupMatchSelectWidth={false}
            onChange={setModel}
        />
    );
}
