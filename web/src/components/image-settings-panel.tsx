import { l, useI18n } from "@/i18n";
import { ImageSizePicker } from "./image-size-picker";
import { imageResolutionUsesQuality } from "@/lib/image-size-presets";
import { type CSSProperties, type ReactNode } from "react";
import { Switch } from "@/components/ui/base/switch";
import { GenerationCountInput } from "@/components/generation/generation-count-input";
import { GenerationSettingsOption as OptionPill } from "@/components/generation/generation-settings-option";

import { type CanvasTheme } from "@/lib/canvas-theme";
import { buildImageResolutionOptions, formatImageResolutionSize } from "@/lib/image-resolution-tiers";
import { imageCapabilityAllowsEmptyPrompt, normalizeImageValue, type ImageCapabilityConfig } from "@/lib/model-capabilities";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import { mergedImageCapabilityConfig } from "@/lib/model-selection";
import { type AiConfig } from "@/stores/use-config-store";
import { seedreamFamily, seedreamResolutionTiers } from "@/lib/seedream-image";
import { isMidjourneyImageModel, type MidjourneySettingKey } from "@/lib/midjourney-image";
import { SeedreamSizePicker } from "./seedream-size-picker";
import { SeedreamSettings } from "./seedream-settings";
import { MidjourneySettings } from "./midjourney-settings";
import { ImageDeclaredControls, ImageOutputFormatOptions } from "./image-declared-controls";

const qualityOptions = [
    { value: "auto", get label() { return l("自动", "Auto"); } },
    { value: "high", get label() { return l("高", "High"); } },
    { value: "xhigh", get label() { return l("超高", "Extra High"); } },
    { value: "max", get label() { return l("最高", "Max"); } },
    { value: "medium", get label() { return l("中", "Medium"); } },
    { value: "low", get label() { return l("低", "Low"); } },
    { value: "1k", label: "1K" },
    { value: "2k", label: "2K" },
    { value: "4k", label: "4K" },
    { value: "8k", label: "8K" },
];

type AspectOption = { value: string; label: string; width: number; height: number; icon: string; size?: string };

const aspectOptions: AspectOption[] = [
    { value: "1:1", label: "1:1", width: 1024, height: 1024, icon: "square" },
    { value: "3:2", label: "3:2", width: 1536, height: 1024, icon: "landscape" },
    { value: "2:3", label: "2:3", width: 1024, height: 1536, icon: "portrait" },
    { value: "4:3", label: "4:3", width: 1360, height: 1024, icon: "landscape" },
    { value: "3:4", label: "3:4", width: 1024, height: 1360, icon: "portrait" },
    { value: "16:9", label: "16:9", width: 1824, height: 1024, icon: "landscape" },
    { value: "2:1", label: "2:1", size: "2048x1024", width: 2048, height: 1024, icon: "landscape" },
    { value: "1:2", label: "1:2", size: "1024x2048", width: 1024, height: 2048, icon: "portrait" },
    { value: "21:9", label: "21:9", size: "2352x1008", width: 2352, height: 1008, icon: "landscape" },
    { value: "9:16", label: "9:16", width: 1024, height: 1824, icon: "portrait" },
    { value: "1:1-2k", label: "1:1(2k)", size: "2048x2048", width: 2048, height: 2048, icon: "square" },
    { value: "16:9-2k", label: "16:9(2k)", size: "2048x1152", width: 2048, height: 1152, icon: "landscape" },
    { value: "9:16-2k", label: "9:16(2k)", size: "1152x2048", width: 1152, height: 2048, icon: "portrait" },
    { value: "16:9-4k", label: "16:9(4k)", size: "3840x2160", width: 3840, height: 2160, icon: "landscape" },
    { value: "9:16-4k", label: "9:16(4k)", size: "2160x3840", width: 2160, height: 3840, icon: "portrait" },
    { value: "auto", label: "auto", width: 0, height: 0, icon: "auto" },
];

type ImageSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: "quality" | "size" | "transparentBackground" | "count" | "outputFormat" | "seedreamMode" | "seedreamMaxImages" | "seedreamOutputFormat" | "seedreamOptimize" | "seedreamWatermark" | MidjourneySettingKey, value: string) => void;
    onImageControlsChange?: (controls: Record<string, string | number | boolean>) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    showQuality?: boolean;
    showTransparent?: boolean;
    showSize?: boolean;
    showCount?: boolean;
    className?: string;
    maxCount?: number;
    quickCount?: number;
};

export function ImageSettingsPanel({ config, onConfigChange, onImageControlsChange, theme, showTitle = true, showQuality = true, showTransparent = true, showSize = true, showCount = true, className = "w-[304px] space-y-3 rounded-2xl px-1 py-0.5", maxCount = 15, quickCount = 3 }: ImageSettingsPanelProps) {
    useI18n();
    useRuntimeProtocolCatalogVersion();
    const activeModel = config.model || config.imageModel;
    const profile = mergedImageCapabilityConfig(config, activeModel);
    const seedream = seedreamFamily(activeModel);
    const isMidjourney = isMidjourneyImageModel(activeModel);
    const normalized = normalizeImageValue(profile, config);
    const quality = normalized.quality;
    const transparentBackground = normalized.transparentBackground === "true";
    const countDisplay = imageCountDisplay(config, profile, seedream);
    const batchCounts = profile.generationOutputs?.filter((value) => value <= maxCount);
    const effectiveMaxCount = Math.min(maxCount, batchCounts?.length ? Math.max(...batchCounts) : profile.maxOutputs);
    const count = Math.max(1, Math.min(effectiveMaxCount, Number(normalized.count)));
    const activeSize = normalized.size;
    const isReferenceOnlyTransform = imageCapabilityAllowsEmptyPrompt(profile);
    const activeQualityOptions = profile.quality.values.map((value) => qualityOptions.find((item) => item.value === value) || { value, label: value });
    const hasDeclaredControls = Boolean(profile.controls && Object.keys(profile.controls).length);
    const hasConsistentEditMutex = Boolean(profile.transparentBackground.supported && profile.controls?.consistent_edit);

    return (
        <ImageSettingsTheme theme={theme}>
            <div
                className={`image-settings-panel generation-settings-typography ${className}`}
                style={{ color: theme.node.text, "--image-active": theme.toolbar.activeBg, "--image-hover": theme.toolbar.itemHover, "--image-muted": theme.node.muted } as CSSProperties}
                onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.target instanceof HTMLInputElement) return;
                    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) document.activeElement.blur();
                }}
            >
                {showTitle ? <div className="text-base font-semibold">{l("图像设置", "Image Settings")}</div> : null}
                {showSize && (seedream && profile.size.parameter !== "none" && seedreamResolutionTiers(profile).length > 0
                    ? <SeedreamSizePicker key={config.model} profile={profile} size={activeSize} layers={config.seedreamMode === "layers"} onChange={value => onConfigChange("size", value)} />
                    : <ImageSizePicker compact key={config.model} profile={profile} size={activeSize} quality={quality} onChange={(size, nextQuality) => applyImageSizeSelection(onConfigChange, size, nextQuality)} />)}
                {showCount && profile.fixedOutputs ? (
                    <div className="space-y-2">
                        <SettingTitle color={theme.node.muted}>{l("生成张数", "Outputs")}</SettingTitle>
                        <div className="grid grid-cols-3 gap-1.5">
                            {(batchCounts?.length ? batchCounts : [profile.fixedOutputs]).map((value) => <OptionPill key={value} selected={count === value} theme={theme} onClick={() => onConfigChange("count", String(value))}>{value}</OptionPill>)}
                        </div>
                        <div style={{ color: theme.node.muted }}>{l(`每批 ${profile.fixedOutputs} 张，共 ${count / profile.fixedOutputs} 批；按实际批次计费`, `${profile.fixedOutputs}/batch, ${count / profile.fixedOutputs} batch(es); billed per batch`)}</div>
                    </div>
                ) : showCount && (!isReferenceOnlyTransform || effectiveMaxCount > 1) ? (
                    <div className="space-y-2">
                        <SettingTitle color={theme.node.muted}>{l("生成张数", "Outputs")}</SettingTitle>
                        {countDisplay.titleKey !== "outputs" ? <div className="image-size-hint">{countDisplay.title}</div> : null}
                        <div className="grid grid-cols-4 gap-1.5">
                            {Array.from({ length: Math.min(quickCount, effectiveMaxCount) }, (_, index) => index + 1).map((value) => (
                                <OptionPill key={value} selected={count === value} theme={theme} onClick={() => onConfigChange("count", String(value))}>
                                    {value}
                                </OptionPill>
                            ))}
                            {effectiveMaxCount > quickCount ? <GenerationCountInput label={l(`自定义${countDisplay.title}`, `Custom ${countDisplay.title.toLowerCase()}`)} value={count} quickCount={quickCount} max={effectiveMaxCount} theme={theme} onChange={(value) => onConfigChange("count", String(value))} /> : null}
                        </div>
                    </div>
                ) : null}
                {showQuality && profile.quality.supported && !imageResolutionUsesQuality(profile) ? <div className="space-y-2">
                    <SettingTitle color={theme.node.muted}>{l("质量", "Quality")}</SettingTitle>
                    <div className="image-quality-grid">
						{activeQualityOptions.map((item) => (
                            <OptionPill key={item.value} selected={quality === item.value} theme={theme} onClick={() => onConfigChange("quality", item.value)}>
                                {item.label}
                            </OptionPill>
                        ))}
                    </div>
                </div> : null}
                {countDisplay.supportsGroups ? (
                    <label className="block space-y-1.5 text-xs">
                        <span>{l("关联组图上限", "Max images per set")}</span>
                        <input
                            aria-label={l("关联组图上限", "Max images per set")}
                            type="number"
                            min={1}
                            max={15}
                            className="h-8 w-full rounded-lg border px-2"
                            style={{ background: theme.canvas.background, color: theme.node.text, borderColor: theme.node.stroke }}
                            value={config.seedreamMaxImages || "1"}
                            onChange={(event) => onConfigChange("seedreamMaxImages", event.target.value)}
                        />
                        <span className="block leading-relaxed" style={{ color: theme.node.muted }}>
                            {l("同一次生成中的关联图片，按实际出图收费；参考图与输出图合计最多 15 张。", "Related images in one generation, billed per image produced; max 15 combined reference + output images.")}
                        </span>
                    </label>
                ) : null}
                {(seedream || (showTransparent && profile.transparentBackground.supported) || hasDeclaredControls) && <section className="space-y-1.5">
                    <SettingTitle color={theme.node.muted}>{l("输出设置", "Output")}</SettingTitle>
                    <div className="media-output-options">
                        {showTransparent && profile.transparentBackground.supported && !(seedream && config.seedreamMode === "layers") && <>
                            <div className="image-output-row"><span>{l("透明背景", "Transparent")}</span>
                                <Switch size="sm" aria-label={l("透明背景", "Transparent background")} checked={transparentBackground} onChange={checked => {
                                    onConfigChange("transparentBackground", String(checked));
                                    if (checked && config.imageControls?.consistent_edit === true) {
                                        onImageControlsChange?.({ ...config.imageControls, consistent_edit: false });
                                    }
                                    if (checked && seedream) onConfigChange("seedreamOutputFormat", "png");
                                    else if (checked && !seedream && profile.outputFormat.values?.length && ["jpeg", "jpg", "svg"].includes((config.outputFormat || "").toLowerCase())) {
                                        onConfigChange("outputFormat", "png");
                                    }
                                }} />
                            </div>
                            {transparentBackground && seedream && seedream !== "5.5" && <p className="image-size-hint">{l("需要连接一张带透明区域的参考图。", "Requires a reference image with transparency.")}</p>}
                            {hasConsistentEditMutex && <p className="image-size-hint">{l("持续一致编辑与透明背景互斥，开启一项会自动关闭另一项。", "Consistent editing and transparent background are mutually exclusive.")}</p>}
                        </>}
                        {seedream && <SeedreamSettings family={seedream} profile={profile} config={config} onChange={onConfigChange} />}
                        {hasDeclaredControls && (
                            <ImageDeclaredControls
                                profile={profile}
                                config={config}
                                seedream={seedream}
                                onControlsChange={(controls) => {
                                    if (controls.consistent_edit === true && transparentBackground) {
                                        onConfigChange("transparentBackground", "false");
                                    }
                                    onImageControlsChange?.(controls);
                                }}
                            />
                        )}
                    </div>
                </section>}
                {isMidjourney ? <MidjourneySettings config={config} onChange={onConfigChange} /> : null}
                {!isReferenceOnlyTransform || profile.outputFormat.supported ? (
                    <div className="image-setting-inline">
                        <SettingTitle color={theme.node.muted}>{l("图片格式", "Format")}</SettingTitle>
                        <ImageOutputFormatOptions profile={profile} config={config} seedream={seedream}
                            onChange={(format) => onConfigChange(seedream ? "seedreamOutputFormat" : "outputFormat", format)} />
                    </div>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

export function applyImageSizeSelection(onConfigChange: ImageSettingsPanelProps["onConfigChange"], size: string, quality?: string) {
    onConfigChange("size", size);
    if (quality) onConfigChange("quality", quality);
}

export function ImageSettingsTheme({ children }: { theme: CanvasTheme; children: ReactNode }) {
    return <>{children}</>;
}

export function imageQualityLabel(value: string) {
    return ({
        auto: l("自动", "Auto"),
        standard: l("标准", "Standard"),
        high: l("高", "High"),
        xhigh: l("超高", "Extra High"),
        max: l("最高", "Max"),
        medium: l("中", "Medium"),
        low: l("低", "Low"),
        "1k": "1K",
        "2k": "2K",
        "4k": "4K",
        "8k": "8K",
    } as Record<string, string>)[value.toLowerCase()] || value || l("默认", "Default");
}

export function imageCountDisplay(config: AiConfig, profile: ImageCapabilityConfig, seedream: string) {
    const supportsGroups = profile.sequentialGeneration?.supported ?? Boolean(seedream && !["5.5", "pro", "flash"].includes(seedream));
    if (seedream && config.seedreamMode === "layers") return { titleKey: "layers" as const, title: l("拆分次数", "Layer runs"), unit: l("次", "runs"), supportsGroups: false };
    if (supportsGroups && Number(config.seedreamMaxImages) > 1) {
        return { titleKey: "groups" as const, title: l("生成组数", "Sets"), unit: l("组", "sets"), supportsGroups, groupLimit: config.seedreamMaxImages };
    }
    return { titleKey: "outputs" as const, title: l("生成张数", "Outputs"), unit: l("张", "imgs"), supportsGroups };
}

export function imageSizeLabel(size: string, profile?: ImageCapabilityConfig) {
    const resolutionLabel = formatImageResolutionSize(size, profile?.size.presets || buildImageResolutionOptions([size]));
    return resolutionLabel !== size ? resolutionLabel : aspectOptions.find((item) => (item.size || item.value) === size || item.value === size)?.label || size;
}

function SettingTitle({ children, color }: { children: string; color: string }) {
    return (
        <div className="text-xs font-medium" style={{ color }}>
            {children}
        </div>
    );
}
