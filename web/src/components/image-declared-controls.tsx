import { l, useI18n } from "@/i18n";
import { useState } from "react";
import { ChevronDown, ChevronRight, Link2, Unlink2 } from "lucide-react";

import { Switch } from "@/components/ui/base/switch";
import type { ImageCapabilityConfig, ImageControlSpec } from "@/lib/model-capabilities";
import type { DeclaredImageSizeSuggestion } from "@/services/api/image-validation";
import type { AiConfig } from "@/stores/use-config-store";

const SEEDREAM_NATIVE_KEYS = new Set(["layer_decomposition", "watermark", "optimize_prompt_options.mode"]);
const OPAQUE_ONLY_FORMATS = new Set(["jpeg", "jpg", "svg"]);

function controlLabel(key: string): string {
    switch (key) {
        case "complexity": return l("画面复杂度", "Complexity");
        case "thinking_level": return l("思考强度", "Thinking level");
        case "frame_count": return l("GIF 帧数", "GIF frames");
        case "frame_duration_ms": return l("单帧时长 (ms)", "Frame duration (ms)");
        case "svg.reasoning.effort": return l("SVG 推理强度", "SVG reasoning");
        case "layer_decomposition": return l("图层拆分", "Layers");
        case "layer_decomposition_options.max_images": return l("最大图层数", "Max layers");
        case "layer_decomposition_options.text_recognition": return l("文字识别拆分", "Text layer split");
        case "watermark": return l("AI 水印", "AI watermark");
        case "optimize_prompt_options.mode": return l("提示词优化", "Prompt optimization");
        case "revise": return l("提示词自动润色", "Prompt revise");
        case "footnote": return l("底部角标", "Footnote");
        case "seed": return l("随机种子", "Seed");
        case "prompt_extend": return l("提示词改写", "Prompt extend");
        case "prompt_extend_mode": return l("改写模式", "Extend mode");
        case "enable_thinking": return l("改写思考", "Extend thinking");
        case "consistent_edit": return l("持续一致编辑", "Consistent edit");
        case "negative_prompt": return l("负向提示词", "Negative prompt");
    }
    const leaf = key.split(".").pop() || key;
    return leaf.replace(/_/g, " ");
}

function enumValueLabel(value: string | number | boolean): string {
    const raw = String(value);
    switch (raw.toLowerCase()) {
        case "minimal": return l("极简", "Minimal");
        case "low": return l("低", "Low");
        case "medium": return l("中", "Medium");
        case "high": return l("高", "High");
        case "standard": return l("标准", "Standard");
        case "fast": return l("快速", "Fast");
        case "auto": return l("自动", "Auto");
        case "direct": return l("直接", "Direct");
        case "agent": return l("智能体", "Agent");
        default: return raw;
    }
}

export function isImageControlVisible(spec: ImageControlSpec, context: Record<string, string | number | boolean>): boolean {
    if (!spec.visible_when || !Object.keys(spec.visible_when).length) return true;
    return Object.entries(spec.visible_when).every(([depKey, expected]) => {
        const actual = context[depKey];
        if (typeof expected === "boolean") return Boolean(actual) === expected;
        return String(actual ?? "").toLowerCase() === String(expected).toLowerCase();
    });
}

export function effectiveImageOutputFormat(profile: ImageCapabilityConfig, config: AiConfig, seedream: string): string {
    const transparent = profile.transparentBackground.supported && config.transparentBackground === "true";
    const fallback = String(profile.outputFormat.default || profile.outputFormat.values?.[0] || "png").trim().toLowerCase() || "png";
    const transparentFallback = profile.outputFormat.values?.map((value) => value.trim().toLowerCase()).find((value) => !OPAQUE_ONLY_FORMATS.has(value)) || "png";
    if (seedream && transparent) return "png";
    const raw = seedream ? config.seedreamOutputFormat : config.outputFormat;
    const candidate = String(raw || "").trim().toLowerCase();
    const resolved = !candidate
        ? fallback
        : seedream && !profile.outputFormat.values?.length
          ? candidate === "jpeg" ? "jpeg" : "png"
          : profile.outputFormat.values?.length
            ? profile.outputFormat.values.includes(candidate) ? candidate : fallback
            : candidate;
    return transparent && OPAQUE_ONLY_FORMATS.has(resolved) ? transparentFallback : resolved;
}

export function ImageOutputFormatOptions({ profile, config, seedream, onChange }: {
    profile: ImageCapabilityConfig;
    config: AiConfig;
    seedream: string;
    onChange: (format: string) => void;
}) {
    useI18n();
    const formatValues = profile.outputFormat.supported
        ? profile.outputFormat.values?.length ? profile.outputFormat.values : seedream ? ["png", "jpeg"] : []
        : [];
    const transparent = profile.transparentBackground.supported && config.transparentBackground === "true";
    const activeFormat = effectiveImageOutputFormat(profile, config, seedream);
    return formatValues.length > 1 ? (
        <div className="image-control-pills" role="group" aria-label={l("图片格式", "Format")}>
            {formatValues.map((value) => {
                const disabled = transparent && OPAQUE_ONLY_FORMATS.has(value);
                return <button key={value} type="button" className="image-control-pill" disabled={disabled}
                    title={disabled ? l("该格式不支持透明背景", "This format does not support transparency") : value.toUpperCase()}
                    aria-pressed={activeFormat === value} onClick={() => onChange(value)}>{value.toUpperCase()}</button>;
            })}
        </div>
    ) : (
        <span className="image-size-hint">{(formatValues[0] || profile.outputFormat.default)?.toUpperCase() || l("由模型决定", "Auto")}</span>
    );
}

export function imageDeclaredSummaryParts(profile: ImageCapabilityConfig, config: AiConfig, seedream: string): string[] {
    const parts: string[] = [];
    if (!seedream && profile.outputFormat.supported && (profile.outputFormat.values?.length || 0) > 1) {
        const format = effectiveImageOutputFormat(profile, config, seedream);
        const defaultFormat = (profile.outputFormat.default || profile.outputFormat.values?.[0] || "png").toLowerCase();
        if (format && format !== defaultFormat) {
            parts.push(format.toUpperCase());
        }
    }
    const controls = profile.controls;
    if (controls) {
        const rawControls = config.imageControls || {};
        const complexity = rawControls.complexity;
        const defaultComplexity = controls.complexity?.default;
        if (typeof complexity === "string" && complexity && complexity !== defaultComplexity) {
            parts.push(l(`复杂度${enumValueLabel(complexity)}`, `Complexity ${enumValueLabel(complexity)}`));
        }
        const thinkingLevel = rawControls.thinking_level;
        const defaultThinkingLevel = controls.thinking_level?.default;
        if (typeof thinkingLevel === "string" && thinkingLevel && thinkingLevel !== defaultThinkingLevel) {
            parts.push(l(`思考${enumValueLabel(thinkingLevel)}`, `Thinking ${enumValueLabel(thinkingLevel)}`));
        }
        const effectivePromptExtend = rawControls.prompt_extend ?? controls.prompt_extend?.default;
        if (rawControls.prompt_extend === true && controls.prompt_extend?.default !== true) {
            const mode = rawControls.prompt_extend_mode ?? controls.prompt_extend_mode?.default;
            parts.push(typeof mode === "string" && mode ? l(`改写·${enumValueLabel(mode)}`, `Extend·${enumValueLabel(mode)}`) : l("改写", "Extend"));
        }
        if (effectivePromptExtend === true && rawControls.enable_thinking === true && controls.enable_thinking?.default !== true) {
            parts.push(l("改写思考", "Extend thinking"));
        }
        if (rawControls.consistent_edit === true && controls.consistent_edit?.default !== true) {
            parts.push(l("一致编辑", "Consistent edit"));
        }
        if (typeof rawControls.negative_prompt === "string" && rawControls.negative_prompt.trim()) {
            parts.push(l("负向提示", "Negative prompt"));
        }
    }
    return parts;
}

export function ImageCustomDimensionsControl({
    activeWidth,
    activeHeight,
    activeCustomBadge,
    dimensionsSupported = true,
    maxEdge = 16384,
    error,
    suggestion,
    previewRatio,
    onApply,
    onApplyRatio,
    onApplySuggestion,
    onClearError,
}: {
    activeWidth?: number;
    activeHeight?: number;
    activeCustomBadge?: string;
    dimensionsSupported?: boolean;
    maxEdge?: number;
    error?: string;
    suggestion?: DeclaredImageSizeSuggestion;
    previewRatio?: (rawRatio: string) => string | undefined;
    onApply?: (width: number, height: number) => void;
    onApplyRatio?: (rawRatio: string) => void;
    onApplySuggestion?: (width: number, height: number) => void;
    onClearError?: () => void;
}) {
    useI18n();
    const [open, setOpen] = useState(false);
    const [locked, setLocked] = useState(false);
    const [lockedRatio, setLockedRatio] = useState(activeWidth && activeHeight ? activeWidth / activeHeight : 1);
    const [widthDraft, setWidthDraft] = useState(String(activeWidth || 1024));
    const [heightDraft, setHeightDraft] = useState(String(activeHeight || 1024));
    const [ratioDraft, setRatioDraft] = useState("");
    const activeDimsKey = activeWidth && activeHeight ? `${activeWidth}x${activeHeight}` : "";
    const [syncedDimsKey, setSyncedDimsKey] = useState(activeDimsKey);

    if (activeDimsKey && activeDimsKey !== syncedDimsKey) {
        setSyncedDimsKey(activeDimsKey);
        setWidthDraft(String(activeWidth));
        setHeightDraft(String(activeHeight));
        setLockedRatio(activeWidth! / activeHeight!);
    }

    const toggleLock = () => {
        if (!locked) {
            const w = Number(widthDraft);
            const h = Number(heightDraft);
            const nextRatio =
                Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0
                    ? w / h
                    : activeWidth && activeHeight
                      ? activeWidth / activeHeight
                      : 1;
            setLockedRatio(nextRatio);
        }
        setLocked((current) => !current);
    };

    const handleWidthChange = (next: string) => {
        setWidthDraft(next);
        onClearError?.();
        if (!locked) return;
        const parsed = Number(next);
        if (Number.isFinite(parsed) && parsed > 0 && lockedRatio > 0) {
            setHeightDraft(String(Math.max(1, Math.round(parsed / lockedRatio))));
        }
    };

    const handleHeightChange = (next: string) => {
        setHeightDraft(next);
        onClearError?.();
        if (!locked) return;
        const parsed = Number(next);
        if (Number.isFinite(parsed) && parsed > 0 && lockedRatio > 0) {
            setWidthDraft(String(Math.max(1, Math.round(parsed * lockedRatio))));
        }
    };

    const submit = () => {
        if (!onApply) return;
        const w = Math.round(Number(widthDraft));
        const h = Math.round(Number(heightDraft));
        onApply(w, h);
    };

    const submitRatio = () => {
        if (!onApplyRatio) return;
        onApplyRatio(ratioDraft);
    };

    const ratioPreview = open && ratioDraft.trim() && previewRatio ? previewRatio(ratioDraft) : undefined;
    const toggleLabel = dimensionsSupported && onApplyRatio
        ? l("自定义比例 / 尺寸", "Custom ratio / size")
        : dimensionsSupported
          ? l("自定义像素尺寸", "Custom dimensions")
          : l("自定义比例", "Custom ratio");

    return (
        <div className="image-custom-wh-disclosure" data-canvas-keyboard-scope data-canvas-no-zoom>
            <button
                type="button"
                className="image-custom-wh-toggle"
                aria-expanded={open}
                onClick={() => setOpen((current) => !current)}
            >
                <span>{toggleLabel}</span>
                <span className="image-custom-wh-toggle-meta">
                    {!open && activeCustomBadge ? <span className="image-custom-wh-badge">{activeCustomBadge}</span> : null}
                    {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                </span>
            </button>
            {open ? (
                <div className="image-custom-wh-body">
                    {onApplyRatio ? (
                        <div
                            className="image-custom-ratio-row"
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    submitRatio();
                                }
                            }}
                        >
                            <label className="image-custom-wh-field image-custom-ratio-field">
                                <span>{l("比例", "Ratio")}</span>
                                <input
                                    aria-label={l("自定义宽高比", "Custom aspect ratio")}
                                    type="text"
                                    placeholder={l("如 5:7、25:35", "e.g. 5:7, 25:35")}
                                    value={ratioDraft}
                                    onChange={(event) => {
                                        setRatioDraft(event.target.value);
                                        onClearError?.();
                                    }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                />
                            </label>
                            <button type="button" className="image-custom-wh-apply" onClick={submitRatio}>
                                {l("套用", "Apply")}
                            </button>
                        </div>
                    ) : null}
                    {ratioPreview ? <p className="image-custom-ratio-preview">{ratioPreview}</p> : null}
                    {dimensionsSupported && onApply ? (
                        <div
                            className="image-custom-wh-row"
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    submit();
                                }
                            }}
                        >
                            <label className="image-custom-wh-field">
                                <span>W</span>
                                <input
                                    aria-label={l("自定义宽度像素", "Custom width (px)")}
                                    type="number"
                                    min={64}
                                    max={maxEdge}
                                    step={16}
                                    value={widthDraft}
                                    onChange={(event) => handleWidthChange(event.target.value)}
                                    onMouseDown={(event) => event.stopPropagation()}
                                />
                            </label>
                            <button
                                type="button"
                                className="image-custom-wh-lock"
                                aria-label={locked ? l("解锁宽高比", "Unlock aspect ratio") : l("锁定宽高比", "Lock aspect ratio")}
                                aria-pressed={locked}
                                title={locked ? l("已锁定比例（点击解锁自由输入）", "Aspect ratio locked (click to unlock)") : l("自由输入宽高（点击锁定当前比例）", "Free dimensions (click to lock aspect ratio)")}
                                onClick={toggleLock}
                            >
                                {locked ? <Link2 size={13} aria-hidden /> : <Unlink2 size={13} aria-hidden />}
                            </button>
                            <label className="image-custom-wh-field">
                                <span>H</span>
                                <input
                                    aria-label={l("自定义高度像素", "Custom height (px)")}
                                    type="number"
                                    min={64}
                                    max={maxEdge}
                                    step={16}
                                    value={heightDraft}
                                    onChange={(event) => handleHeightChange(event.target.value)}
                                    onMouseDown={(event) => event.stopPropagation()}
                                />
                            </label>
                            <button type="button" className="image-custom-wh-apply" onClick={submit}>
                                {l("应用", "Apply")}
                            </button>
                        </div>
                    ) : null}
                </div>
            ) : null}
            {error ? (
                <div className="image-custom-wh-feedback">
                    <p role="alert" className="image-size-error">
                        {error}
                    </p>
                    {suggestion ? (
                        <button
                            type="button"
                            className="image-custom-suggestion-btn"
                            onClick={() => {
                                setWidthDraft(String(suggestion.width));
                                setHeightDraft(String(suggestion.height));
                                setLockedRatio(suggestion.width / suggestion.height);
                                (onApplySuggestion || onApply)?.(suggestion.width, suggestion.height);
                            }}
                        >
                            {suggestion.action === "upscale" ? l("按同比例放大为", "Scale up proportionally to") : l("按同比例缩小为", "Scale down proportionally to")} {suggestion.width} × {suggestion.height}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

export function ImageDeclaredControls({
    profile,
    config,
    seedream,
    onControlsChange,
}: {
    profile: ImageCapabilityConfig;
    config: AiConfig;
    seedream: string;
    onControlsChange: (controls: Record<string, string | number | boolean>) => void;
}) {
    useI18n();
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const activeFormat = effectiveImageOutputFormat(profile, config, seedream);

    const currentValues = config.imageControls || {};
    const defaultValues: Record<string, string | number | boolean> = {};
    for (const [key, spec] of Object.entries(profile.controls || {})) {
        if (spec.default !== undefined && spec.default !== null) {
            defaultValues[key] = spec.default as string | number | boolean;
        }
    }
    const visibilityContext: Record<string, string | number | boolean> = {
        ...defaultValues,
        ...currentValues,
        output_format: activeFormat,
        ...(seedream ? { layer_decomposition: config.seedreamMode === "layers", watermark: config.seedreamWatermark === "true" } : {}),
    };

    const sizePickerOwnsAspectRatio =
        profile.size.parameter === "aspect_ratio" ||
        (profile.size.parameter === "size" && (profile.size.presets?.length || 0) > 0);
    const entries = Object.entries(profile.controls || {}).filter(([key, spec]) => {
        if (seedream && SEEDREAM_NATIVE_KEYS.has(key)) return false;
        if (sizePickerOwnsAspectRatio && key === "aspect_ratio") return false;
        return isImageControlVisible(spec, visibilityContext);
    });

    const contextualEntries = entries.filter(([, spec]) => Boolean(spec.visible_when && Object.keys(spec.visible_when).length));
    const generalEntries = entries.filter(([, spec]) => !spec.visible_when || !Object.keys(spec.visible_when).length);

    if (!entries.length) return null;

    const setControlValue = (key: string, nextValue: string | number | boolean | undefined) => {
        const next = { ...currentValues };
        if (nextValue === undefined || nextValue === "") {
            delete next[key];
        } else {
            next[key] = nextValue;
        }
        onControlsChange(next);
    };

    const renderControl = ([key, spec]: [string, ImageControlSpec]) => {
        const label = controlLabel(key);
        const rawValue = currentValues[key] ?? spec.default;

        if (spec.enum?.length) {
            const active = rawValue !== undefined ? String(rawValue) : String(spec.enum[0]);
            return (
                <div key={key} className="image-setting-inline">
                    <span>{label}</span>
                    <div className="image-control-pills" role="group" aria-label={label}>
                        {spec.enum.map((option) => {
                            const optStr = String(option);
                            return (
                                <button
                                    key={optStr}
                                    type="button"
                                    className="image-control-pill"
                                    aria-pressed={active === optStr}
                                    onClick={() => setControlValue(key, option)}
                                >
                                    {enumValueLabel(option)}
                                </button>
                            );
                        })}
                    </div>
                </div>
            );
        }

        if (spec.type === "boolean") {
            const checked = Boolean(rawValue);
            return (
                <div key={key} className="image-output-row">
                    <span>{label}</span>
                    <Switch
                        size="sm"
                        aria-label={label}
                        checked={checked}
                        onChange={(nextChecked) => setControlValue(key, nextChecked)}
                    />
                </div>
            );
        }

        if (spec.type === "integer" || spec.type === "number") {
            const draft = rawValue === undefined ? "" : String(rawValue);
            return (
                <label key={key} className="image-control-input-row" data-canvas-keyboard-scope data-canvas-no-zoom>
                    <span>{label}</span>
                    <input
                        aria-label={label}
                        type="number"
                        className="image-control-input"
                        min={spec.min}
                        max={spec.max}
                        step={spec.step ?? (spec.type === "integer" ? 1 : 0.1)}
                        placeholder={l("自动", "Auto")}
                        value={draft}
                        onKeyDown={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                        onChange={(event) => {
                            const text = event.target.value.trim();
                            if (!text) {
                                setControlValue(key, undefined);
                                return;
                            }
                            const num = Number(text);
                            if (!Number.isFinite(num)) return;
                            setControlValue(key, spec.type === "integer" ? Math.round(num) : num);
                        }}
                    />
                </label>
            );
        }

        return (
            <label key={key} className="image-control-input-row" data-canvas-keyboard-scope data-canvas-no-zoom>
                <span>{label}</span>
                <input
                    aria-label={label}
                    type="text"
                    className="image-control-input"
                    maxLength={spec.max_chars}
                    placeholder={l("可选", "Optional")}
                    value={rawValue === undefined ? "" : String(rawValue)}
                    onKeyDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onChange={(event) => setControlValue(key, event.target.value)}
                />
            </label>
        );
    };

    const collapseGeneral = generalEntries.length >= 2;
    const advancedSummary = generalEntries
        .map(([key, spec]) => {
            const val = currentValues[key] ?? spec.default;
            if (spec.type === "boolean") return `${controlLabel(key)} ${val ? l("开", "On") : l("关", "Off")}`;
            if (val === undefined || val === "") return `${controlLabel(key)} ${l("自动", "Auto")}`;
            return `${controlLabel(key)} ${enumValueLabel(val)}`;
        })
        .join(" · ");

    return (
        <>
            {contextualEntries.map(renderControl)}
            {collapseGeneral ? (
                <div className="image-advanced-disclosure">
                    <button
                        type="button"
                        className="image-advanced-toggle"
                        aria-expanded={advancedOpen}
                        onClick={() => setAdvancedOpen((current) => !current)}
                    >
                        <span>{l("更多参数", "More parameters")}</span>
                        <span className="image-advanced-summary">{advancedSummary}</span>
                        {advancedOpen ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
                    </button>
                    {advancedOpen ? <div className="image-advanced-body media-output-options">{generalEntries.map(renderControl)}</div> : null}
                </div>
            ) : (
                generalEntries.map(renderControl)
            )}
        </>
    );
}
