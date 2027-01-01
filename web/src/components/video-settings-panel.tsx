import { l, useI18n } from "@/i18n";
import { type CSSProperties, type ReactNode } from "react";
import type { VideoSettingsConstraints } from "@/lib/video-settings-constraints";
import { Switch } from "@/components/ui/base/switch";
import { GenerationCountInput } from "@/components/generation/generation-count-input";

import { orderCanvasGenerationRatios } from "@/lib/canvas/canvas-generation-aspect-ratio";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { boolConfig, isSeedanceVideoConfig, normalizeSeedanceRatio, normalizeSeedanceResolution, seedanceRatioOptions } from "@/lib/seedance-video";
import { isVolcengineArkVideoProtocol, useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { formatVideoResolutionLabel, isVideoResolutionMatch, MAX_VIDEO_GENERATION_COUNT, normalizeVideoDuration, normalizeVideoGenerationCount, sortVideoResolutionOptions, VIDEO_GENERATION_COUNTS } from "@/lib/video-generation-options";
import { modelCapabilityConfigFor, normalizeVideoValue, resolveVideoDynamicRange, resolveVideoRatioValue, resolveVideoResolutionValue, resolveVideoScenePreset, standaloneVideoRatioOperation, videoDefaultHDRResolution, videoDurationAllowed, videoDurationOptions, videoEffectiveRatios, videoSupportsDynamicRange, videoSupportsHDR, videoSupportsTaskTypeConstraints, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { videoEditModeHelpText } from "@/lib/video-edit-operations";
import { modelOptionName, resolveModelChannel, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";

const sizeOptions = [
    { value: "1280x720", get label() { return l("横屏", "Landscape"); }, width: 1280, height: 720 },
    { value: "720x1280", get label() { return l("竖屏", "Portrait"); }, width: 720, height: 1280 },
    { value: "1024x1024", get label() { return l("方形", "Square"); }, width: 1024, height: 1024 },
    { value: "1792x1024", get label() { return l("宽屏", "Wide"); }, width: 1792, height: 1024 },
    { value: "1024x1792", get label() { return l("长图", "Tall"); }, width: 1024, height: 1792 },
    { value: "auto", label: "auto", width: 0, height: 0 },
];

type VideoSettingsPanelProps = {
    taskConstraints?: VideoSettingsConstraints;
    hasReferenceMedia?: boolean;
    config: AiConfig;
    onConfigChange: (key: "vquality" | "size" | "count" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark" | "videoDraft" | "videoReturnLastFrame" | "videoWebSearch" | "videoScenePreset" | "videoDynamicRange" | "videoArkPrivateAssetUpload", value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
};

export function VideoSettingsPanel({ config, onConfigChange, theme, showTitle = true, className = "w-[292px] space-y-3", taskConstraints, hasReferenceMedia = false }: VideoSettingsPanelProps) {
    useI18n();
    useRuntimeProtocolCatalogVersion();
    const capabilityConfig = modelCapabilityConfigFor(config, config.model);
    const profile = capabilityConfig.video!;
    const serverOwned = Boolean(resolveModelChannel(config, config.model).modelProfiles?.find((item) => item.model === modelOptionName(config.model))?.videoCapabilitiesVersion?.trim());
    if (!serverOwned && resolveModelRequestConfig(config, config.model).interfaceType === "volcengine-jimeng-video") {
        return <JiMengVideoSettingsPanel config={config} profile={profile} onConfigChange={onConfigChange} theme={theme} showTitle={showTitle} className={className} />;
    }
    if (!serverOwned && isSeedanceVideoConfig(config)) {
        return <SeedanceVideoSettingsPanel config={config} profile={profile} onConfigChange={onConfigChange} theme={theme} showTitle={showTitle} className={className} taskConstraints={taskConstraints} hasReferenceMedia={hasReferenceMedia} />;
    }

    const seconds = normalizeVideoValue(profile, { seconds: config.videoSeconds }).seconds;
    const resolution = resolveVideoResolutionValue(profile, config.vquality);
    const allowFourKRatios = !taskConstraints?.disallowFourKRatios && !taskConstraints?.ratioLabel;
    const ratioOperation = standaloneVideoRatioOperation(hasReferenceMedia, Boolean(taskConstraints?.ratioLabel));
    const effectiveRatios = videoEffectiveRatios(profile, resolution, { allowFourKRatios, operation: ratioOperation });
    const ratio = resolveVideoRatioValue(profile, config.size, { resolution, allowFourKRatios, operation: ratioOperation });
    const sizeSupported = effectiveRatios.length > 0;
    const configuredResolutions = sortVideoResolutionOptions(profile.resolutions).map((value) => ({ value, label: formatVideoResolutionLabel(value) }));
    const generateAudio = boolConfig(config.videoGenerateAudio, profile.generateAudio.default);
    const watermark = boolConfig(config.videoWatermark, profile.watermark.default);
    const draftSupported = Boolean(profile.draft?.supported);
    const draft = draftSupported && boolConfig(config.videoDraft, profile.draft?.default ?? false) && (!resolution || isVideoResolutionMatch(resolution, "480p"));
    const dynamicRangeSupported = videoSupportsDynamicRange(profile);
    const dynamicRange = resolveVideoDynamicRange(profile, resolution, config.videoDynamicRange);
    const hdrResolutions = profile.controls?.dynamicRangeResolutions ?? [];
    const hdrLabel = hdrResolutions.length === 1
        ? `HDR (${formatVideoResolutionLabel(hdrResolutions[0])})`
        : l("HDR 画质", "HDR");
    const returnLastFrameSupported = Boolean(profile.returnLastFrame?.supported);
    const returnLastFrame = returnLastFrameSupported && boolConfig(config.videoReturnLastFrame, profile.returnLastFrame?.default ?? false);
    const webSearchSupported = Boolean(profile.webSearch?.supported);
    const webSearch = webSearchSupported && boolConfig(config.videoWebSearch, profile.webSearch?.default ?? false);
    const scenePresets = profile.scenePresets ?? [];
    const scenePreset = resolveVideoScenePreset(profile, config.videoScenePreset);
    const autoScenePreset = scenePresets.find((item) => item.id === "auto");
    const manualScenePresets = scenePresets.filter((item) => item.id !== "auto");
    const activeScenePreset = scenePreset !== "none" ? scenePresets.find((item) => item.id === scenePreset) : undefined;

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div>{l("视频设置", "Video Settings")}</div> : null}
                {configuredResolutions.length ? (
                    <SettingGroup title={l("分辨率", "Resolution")} color={theme.node.muted}>
                        <div className={configuredResolutions.length === 4 ? "grid grid-cols-4 gap-1.5" : "grid grid-cols-3 gap-1.5"}>
                            {configuredResolutions.map((item) => (
                                <OptionPill key={item.value} selected={isVideoResolutionMatch(resolution, item.value)} theme={theme} onClick={() => {
                                    onConfigChange("vquality", item.value);
                                    if (draft && !isVideoResolutionMatch(item.value, "480p")) onConfigChange("videoDraft", "false");
                                    if (dynamicRange === "hdr" && !videoSupportsHDR(profile, item.value)) onConfigChange("videoDynamicRange", "sdr");
                                    if (!isVideoResolutionMatch(item.value, "4k") && profile.controls?.fourKRatios?.some((candidate) => candidate.trim().toLowerCase() === String(config.size || "").trim().toLowerCase())) {
                                        onConfigChange("size", profile.defaultRatio || "16:9");
                                    }
                                }}>
                                    {item.label}
                                </OptionPill>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {sizeSupported ? (
                    <SettingGroup title={l("画面比例", "Aspect ratio")} color={theme.node.muted}>
                        {taskConstraints?.ratioLabel ? (
                            <div className="rounded-md px-2.5 py-2" style={{ background: theme.toolbar.itemHover }}>
                                <p>{taskConstraints.ratioLabel}</p>
                                {taskConstraints.ratioHelp ? <p className="mt-1 leading-relaxed" style={{ color: theme.node.muted }}>{taskConstraints.ratioHelp}</p> : null}
                            </div>
                        ) : <>
                        {taskConstraints?.ratioHelp ? <p className="leading-relaxed" style={{ color: theme.node.muted }}>{taskConstraints.ratioHelp}</p> : null}
                        <div className="grid grid-cols-4 gap-1.5">
                            {orderCanvasGenerationRatios(effectiveRatios, (value) => value).map((value) => (
                                <button
                                    key={value}
                                    type="button"
                                    aria-pressed={ratio === value}
                                    className="flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1"
                                    style={{ background: ratio === value ? theme.toolbar.activeBg : "transparent", color: theme.node.text, outlineColor: theme.node.muted }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => onConfigChange("size", value)}
                                >
                                    <SizePreview width={ratioPreview(value).width} height={ratioPreview(value).height} color={theme.node.text} />
                                    <span>{videoSizeLabel(value)}</span>
                                </button>
                            ))}
                        </div>
                        </>}
                    </SettingGroup>
                ) : null}
                {profile.durationSupported !== false ? <VideoDurationControl profile={profile} value={Number(seconds)} locked={taskConstraints?.durationLocked} theme={theme} onChange={(value) => onConfigChange("videoSeconds", String(value))} /> : null}
                <VideoCountControl config={config} theme={theme} onConfigChange={onConfigChange} />
                {scenePresets.length ? (
                    <SettingGroup title={l("场景增强", "Scene preset")} color={theme.node.muted}>
                        <div className="space-y-1.5" role="group" aria-label={l("场景增强", "Scene preset")}>
                            <div className={autoScenePreset ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-1 gap-1.5"}>
                                <OptionPill selected={scenePreset === "none"} theme={theme} onClick={() => onConfigChange("videoScenePreset", "none")}>
                                    {l("原味", "None")}
                                </OptionPill>
                                {autoScenePreset ? (
                                    <OptionPill
                                        selected={scenePreset === "auto"}
                                        title={autoScenePreset.description ? `${autoScenePreset.label}：${autoScenePreset.description}` : autoScenePreset.label}
                                        theme={theme}
                                        onClick={() => onConfigChange("videoScenePreset", "auto")}
                                    >
                                        {autoScenePreset.label}
                                    </OptionPill>
                                ) : null}
                            </div>
                            {manualScenePresets.length ? (
                                <div className="grid grid-cols-3 gap-1.5">
                                    {manualScenePresets.map((item) => (
                                        <OptionPill
                                            key={item.id}
                                            selected={scenePreset === item.id}
                                            title={item.description ? `${item.label}：${item.description}` : item.label}
                                            theme={theme}
                                            onClick={() => onConfigChange("videoScenePreset", item.id)}
                                        >
                                            {item.label}
                                        </OptionPill>
                                    ))}
                                </div>
                            ) : null}
                        </div>
                        {activeScenePreset?.description ? (
                            <p className="leading-relaxed" style={{ color: theme.node.muted }}>
                                {activeScenePreset.description}
                            </p>
                        ) : null}
                    </SettingGroup>
                ) : null}
                {profile.generateAudio.supported || profile.watermark.supported || draftSupported || dynamicRangeSupported || returnLastFrameSupported || webSearchSupported ? (
                    <SettingGroup title={l("输出设置", "Output")} color={theme.node.muted}>
                        <div className="media-output-options rounded-md px-2.5 py-1" style={{ background: theme.toolbar.itemHover }}>
                            {profile.generateAudio.supported ? <SwitchRow label={l("生成声音", "Generate audio")} checked={generateAudio} theme={theme} onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))} /> : null}
                            {profile.watermark.supported ? <SwitchRow label={l("添加水印", "Watermark")} checked={watermark} theme={theme} onChange={(checked) => onConfigChange("videoWatermark", String(checked))} /> : null}
                            {draftSupported ? <SwitchRow label={l("样片预览 (480P)", "Draft preview (480P)")} checked={draft} theme={theme} onChange={(checked) => {
                                onConfigChange("videoDraft", String(checked));
                                if (checked && !isVideoResolutionMatch(resolution, "480p")) onConfigChange("vquality", "480p");
                                if (checked && dynamicRange === "hdr" && !videoSupportsHDR(profile, "480p")) onConfigChange("videoDynamicRange", "sdr");
                                if (checked && profile.controls?.fourKRatios?.some((candidate) => candidate.trim().toLowerCase() === String(config.size || "").trim().toLowerCase())) {
                                    onConfigChange("size", profile.defaultRatio || "16:9");
                                }
                            }} /> : null}
                            {dynamicRangeSupported ? <SwitchRow label={hdrLabel} checked={dynamicRange === "hdr"} theme={theme} onChange={(checked) => {
                                onConfigChange("videoDynamicRange", checked ? "hdr" : "sdr");
                                if (checked && !videoSupportsHDR(profile, resolution)) {
                                    const targetRes = videoDefaultHDRResolution(profile);
                                    if (targetRes) onConfigChange("vquality", targetRes);
                                    if (draft) onConfigChange("videoDraft", "false");
                                }
                            }} /> : null}
                            {returnLastFrameSupported ? <SwitchRow label={l("返回无损尾帧", "Return last frame")} checked={returnLastFrame} theme={theme} onChange={(checked) => onConfigChange("videoReturnLastFrame", String(checked))} /> : null}
                            {webSearchSupported ? <SwitchRow label={l("联网搜索", "Web search")} checked={webSearch} theme={theme} onChange={(checked) => onConfigChange("videoWebSearch", String(checked))} /> : null}
                        </div>
                        {webSearchSupported && webSearch && hasReferenceMedia ? (
                            <p className="leading-relaxed" style={{ color: theme.node.muted }}>
                                {l("联网搜索仅在纯文生视频时生效，当前已连接参考素材将自动忽略。", "Web search only applies to text-to-video and is ignored when reference media is connected.")}
                            </p>
                        ) : null}
                    </SettingGroup>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

function JiMengVideoSettingsPanel({ config, profile, onConfigChange, theme, showTitle, className }: VideoSettingsPanelProps & { profile: VideoCapabilityConfig }) {
    const seconds = normalizeVideoValue(profile, { seconds: config.videoSeconds }).seconds;
    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div>{l("视频设置", "Video Settings")}</div> : null}
                <SettingGroup title={l("画面比例", "Aspect ratio")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-1.5">
                        {orderCanvasGenerationRatios(profile.ratios, (value) => value).map((value) => (
                            <OptionPill key={value} selected={config.size === value} theme={theme} onClick={() => onConfigChange("size", value)}>
                                {videoSizeLabel(value)}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup>
                {profile.durationSupported !== false ? <VideoDurationControl profile={profile} value={Number(seconds)} theme={theme} onChange={(value) => onConfigChange("videoSeconds", String(value))} /> : null}
                <VideoCountControl config={config} theme={theme} onConfigChange={onConfigChange} />
            </div>
        </ImageSettingsTheme>
    );
}

function SeedanceVideoSettingsPanel({ config, profile, onConfigChange, theme, showTitle, className, taskConstraints, hasReferenceMedia = false }: VideoSettingsPanelProps & { profile: VideoCapabilityConfig }) {
    const model = modelOptionName(config.model || config.videoModel);
    const resolution = normalizeSeedanceResolution(config.vquality, model);
    const ratio = taskConstraints?.ratioLabel ? "adaptive" : normalizeSeedanceRatio(config.size);
    const duration = Number(normalizeVideoValue(profile, { seconds: config.videoSeconds }).seconds);
    const generateAudio = boolConfig(config.videoGenerateAudio, profile.generateAudio.default);
    const watermark = boolConfig(config.videoWatermark, profile.watermark.default);
    const draftSupported = Boolean(profile.draft?.supported);
    const draft = draftSupported && boolConfig(config.videoDraft, profile.draft?.default ?? false) && (!resolution || isVideoResolutionMatch(resolution, "480p"));
    const returnLastFrameSupported = Boolean(profile.returnLastFrame?.supported);
    const returnLastFrame = returnLastFrameSupported && boolConfig(config.videoReturnLastFrame, profile.returnLastFrame?.default ?? false);
    const webSearchSupported = Boolean(profile.webSearch?.supported);
    const webSearch = webSearchSupported && boolConfig(config.videoWebSearch, profile.webSearch?.default ?? false);
    const useArkPrivateAssets = boolConfig(config.videoArkPrivateAssetUpload, true);
    const isArkSeedance = isVolcengineArkVideoProtocol(resolveModelRequestConfig(config, config.model).interfaceType);
    const modeHelpText = videoSupportsTaskTypeConstraints(profile) ? videoEditModeHelpText(profile) : "";

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div>{l("视频设置", "Video Settings")}</div> : null}
                {modeHelpText ? (
                    <p className="leading-relaxed" style={{ color: theme.node.muted }}>
                        {modeHelpText}
                    </p>
                ) : null}
                <SettingGroup title={l("分辨率", "Resolution")} color={theme.node.muted}>
                    <div className="grid grid-cols-3 gap-1.5">
                        {sortVideoResolutionOptions(profile.resolutions).map((value) => {
                            const item = { value, label: value.toUpperCase() };
                            return (
                                <OptionPill key={item.value} selected={resolution === item.value} theme={theme} onClick={() => {
                                    onConfigChange("vquality", item.value);
                                    if (draft && !isVideoResolutionMatch(item.value, "480p")) onConfigChange("videoDraft", "false");
                                }}>
                                    {item.label}
                                </OptionPill>
                            );
                        })}
                    </div>
                </SettingGroup>
                <SettingGroup title={l("画面比例", "Aspect ratio")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-1.5">
                        {(taskConstraints?.ratioLabel ? ["adaptive"] : orderCanvasGenerationRatios(profile.ratios, (value) => value)).map((value) => {
                            const item = { value, label: taskConstraints?.ratioLabel || videoSizeLabel(value) };
                            return (
                                <button
                                    key={item.value}
                                    type="button"
                                    disabled={Boolean(taskConstraints?.ratioLabel)}
                                    aria-pressed={ratio === item.value}
                                    className="flex h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-md px-1 leading-none transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1"
                                    style={{ background: ratio === item.value ? theme.toolbar.activeBg : "transparent", color: theme.node.text, outlineColor: theme.node.muted }}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={() => onConfigChange("size", item.value)}
                                >
                                    <span className="grid h-4 place-items-center">
                                        <SizePreview width={ratioPreview(item.value).width} height={ratioPreview(item.value).height} color={theme.node.text} />
                                    </span>
                                    <span className="whitespace-nowrap">{item.label}</span>
                                </button>
                            );
                        })}
                    </div>
                </SettingGroup>
                {profile.durationSupported !== false ? <VideoDurationControl profile={profile} value={duration} locked={taskConstraints?.durationLocked} theme={theme} onChange={(value) => onConfigChange("videoSeconds", String(value))} /> : null}
                <VideoCountControl config={config} theme={theme} onConfigChange={onConfigChange} />
                {profile.generateAudio.supported || profile.watermark.supported || draftSupported || returnLastFrameSupported || webSearchSupported ? (
                    <SettingGroup title={l("输出设置", "Output")} color={theme.node.muted}>
                        <div className="media-output-options rounded-md px-2.5 py-1" style={{ background: theme.toolbar.itemHover }}>
                            {profile.generateAudio.supported ? <SwitchRow label={l("生成声音", "Generate audio")} checked={generateAudio} theme={theme} onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))} /> : null}
                            {profile.watermark.supported ? <SwitchRow label={l("添加水印", "Watermark")} checked={watermark} theme={theme} onChange={(checked) => onConfigChange("videoWatermark", String(checked))} /> : null}
                            {draftSupported ? <SwitchRow label={l("样片预览 (480P)", "Draft preview (480P)")} checked={draft} theme={theme} onChange={(checked) => {
                                onConfigChange("videoDraft", String(checked));
                                if (checked && !isVideoResolutionMatch(resolution, "480p")) onConfigChange("vquality", "480p");
                            }} /> : null}
                            {returnLastFrameSupported ? <SwitchRow label={l("返回无损尾帧", "Return last frame")} checked={returnLastFrame} theme={theme} onChange={(checked) => onConfigChange("videoReturnLastFrame", String(checked))} /> : null}
                            {webSearchSupported ? <SwitchRow label={l("联网搜索", "Web search")} checked={webSearch} theme={theme} onChange={(checked) => onConfigChange("videoWebSearch", String(checked))} /> : null}
                        </div>
                        {webSearchSupported && webSearch && hasReferenceMedia ? (
                            <p className="leading-relaxed" style={{ color: theme.node.muted }}>
                                {l("联网搜索仅在纯文生视频时生效，当前已连接参考素材将自动忽略。", "Web search only applies to text-to-video and is ignored when reference media is connected.")}
                            </p>
                        ) : null}
                    </SettingGroup>
                ) : null}
                {isArkSeedance ? (
                    <SettingGroup title={l("参考图", "Reference")} color={theme.node.muted}>
                        <div className="rounded-md px-2" style={{ background: theme.toolbar.itemHover }}>
                            <SwitchRow label={l("自动同步可信素材（确认拥有使用权）", "Auto-sync trusted assets (confirm rights)")} checked={useArkPrivateAssets} theme={theme} onChange={(checked) => onConfigChange("videoArkPrivateAssetUpload", String(checked))} />
                        </div>
                    </SettingGroup>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

export function videoResolutionLabel(value: string) {
    return formatVideoResolutionLabel(value);
}

export function videoSizeLabel(value: string) {
    if (value === "adaptive" || value === "auto") return l("自适应", "Adaptive");
    const trimmed = value.trim();
    if (/^(?:UHD|DCI)$/i.test(trimmed)) return trimmed.toUpperCase();
    if (/^\d+:\d+$/.test(trimmed)) return trimmed;
    const ratio = normalizeSeedanceRatio(value);
    if (ratio === value) return ratio;
    const size = normalizeVideoSizeValue(value);
    return sizeOptions.find((item) => item.value === size)?.label || size;
}

export function videoSecondsLabel(value: string, profile?: VideoCapabilityConfig) {
    const normalized = profile ? normalizeVideoValue(profile, { seconds: value }).seconds : normalizeVideoDuration(value);
    return normalized === "-1" ? l("自动", "Auto") : `${normalized}s`;
}

export function normalizeVideoSizeValue(value: string) {
    if (value === "auto") return "auto";
    if (/^\d+x\d+$/.test(value || "")) return value;
    return ["9:16", "2:3", "3:4"].includes(value) ? "720x1280" : "1280x720";
}

function OptionPill({ selected, disabled = false, title, theme, onClick, children }: { selected: boolean; disabled?: boolean; title?: string; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button
            type="button"
            disabled={disabled}
            title={title}
            aria-pressed={selected}
            className="h-8 min-w-0 cursor-pointer truncate whitespace-nowrap rounded-md px-1.5 leading-none transition-colors hover:brightness-110 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-35"
            style={{ background: selected ? theme.toolbar.activeBg : "transparent", color: theme.node.text, outlineColor: theme.node.muted }}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    return (
        <div className="space-y-1.5">
            <div style={{ color }}>
                {title}
            </div>
            {children}
        </div>
    );
}

function VideoCountControl({ config, theme, onConfigChange }: Pick<VideoSettingsPanelProps, "config" | "theme" | "onConfigChange">) {
    const current = normalizeVideoGenerationCount(config.count);
    const setCount = (count: number) => onConfigChange("count", String(count));
    return (
        <SettingGroup title={l("生成条数", "Clips")} color={theme.node.muted}>
            <div role="group" aria-label={l("生成条数", "Clips")} className="grid grid-cols-4 gap-1.5">
                {VIDEO_GENERATION_COUNTS.map((count) => (
                    <OptionPill key={count} selected={count === current} theme={theme} onClick={() => setCount(count)}>
                        {count}
                    </OptionPill>
                ))}
                <GenerationCountInput label={l("自定义生成条数", "Custom clip count")} value={current} quickCount={VIDEO_GENERATION_COUNTS.length} max={MAX_VIDEO_GENERATION_COUNT} theme={theme} onChange={setCount} />
            </div>
        </SettingGroup>
    );
}

function VideoDurationControl({ profile, value, locked, theme, onChange }: { profile: VideoCapabilityConfig; value: number; locked?: boolean; theme: CanvasTheme; onChange: (value: number) => void }) {
    const durations = videoDurationOptions(profile);
    const options = durations.filter((seconds) => Number.isInteger(seconds) && seconds > 0 && videoDurationAllowed(profile, seconds)).sort((a, b) => a - b);
    if (!locked && !options.length && !durations.includes(-1) && !profile.duration.continuous) return null;

    const automatic = value === -1;
    const manualValue = automatic ? profile.duration.default : value;
    // Keep saved fractional durations until the slider is moved to a whole second.
    const index = options.reduce((closest, seconds, i) => Math.abs(seconds - manualValue) < Math.abs(options[closest] - manualValue) ? i : closest, 0);
    const display = locked ? l("随原视频", "Match source") : automatic ? l("自动", "Auto") : l(`${value} 秒`, `${value}s`);
    const canSwitchToAuto = !locked && options.length > 0 && durations.includes(-1);
    const step = options.length > 1 ? options[1] - options[0] : 1;
    const uniform = options.every((seconds, i) => seconds === options[0] + i * step);
    const thumbIndex = automatic ? 0 : index;
    const sliderValue = uniform ? options[thumbIndex] : thumbIndex;
    const fill = automatic ? 0 : (index / Math.max(1, options.length - 1)) * 100;

    return (
        <div className="space-y-1.5">
            <div className="flex min-h-6 items-center justify-between gap-2">
                <span style={{ color: theme.node.muted }}>{l("视频时长", "Duration")}</span>
                <div className="flex items-center gap-2">
                    {canSwitchToAuto ? <OptionPill selected={automatic} theme={theme} onClick={() => onChange(automatic ? options[index] : -1)}>{l("自动", "Auto")}</OptionPill> : null}
                    {canSwitchToAuto && automatic ? null : <span className="tabular-nums">{display}</span>}
                </div>
            </div>
            {!locked && options.length > 1 ? (
                <input
                    aria-label={l("视频时长（秒）", "Duration (seconds)")}
                    aria-valuetext={display}
                    type="range"
                    min={uniform ? options[0] : 0}
                    max={uniform ? options[options.length - 1] : options.length - 1}
                    step={uniform ? step : 1}
                    value={sliderValue}
                    className="video-duration-range block w-full cursor-pointer"
                    style={{
                        "--video-duration-fill": `${fill}%`,
                        "--video-duration-track": theme.toolbar.itemHover,
                        "--video-duration-progress": theme.toolbar.activeBg,
                        "--video-duration-thumb": theme.node.text,
                    } as CSSProperties}
                    onClick={(event) => {
                        if (!automatic || event.detail === 0) return;
                        const selected = event.currentTarget.valueAsNumber;
                        onChange(uniform ? selected : options[selected]);
                    }}
                    onChange={(event) => {
                        const selected = event.currentTarget.valueAsNumber;
                        onChange(uniform ? selected : options[selected]);
                    }}
                />
            ) : null}
        </div>
    );
}

function SizePreview({ width, height, color }: { width: number; height: number; color: string }) {
    if (!width || !height) return null;
    const longSide = Math.max(width, height);
    const previewWidth = Math.max(4, Math.round((width / longSide) * 16));
    const previewHeight = Math.max(4, Math.round((height / longSide) * 16));
    return <span className="shrink-0 rounded-[2px] border" style={{ width: previewWidth, height: previewHeight, borderColor: color }} />;
}

function ratioPreview(ratio: string) {
    if (ratio === "adaptive" || ratio === "auto") return { width: 0, height: 0 };
    const upper = ratio.trim().toUpperCase();
    if (upper === "UHD") return { width: 16, height: 9 };
    if (upper === "DCI") return { width: 256, height: 135 };
    const match = ratio.trim().match(/^(\d+):(\d+)$/);
    if (match) {
        const w = Number(match[1]);
        const h = Number(match[2]);
        if (w > 0 && h > 0) return { width: w, height: h };
    }
    return { width: 16, height: 9 };
}

function SwitchRow({ label, checked, theme, onChange }: { label: string; checked: boolean; theme: CanvasTheme; onChange: (checked: boolean) => void }) {
    return (
        <div className="flex min-h-8 items-center justify-between gap-2">
            <span className="min-w-0" style={{ color: theme.node.text }}>
                {label}
            </span>
            <span className="shrink-0" onMouseDown={(event) => event.stopPropagation()}>
                <Switch size="sm" aria-label={label} checked={checked} onChange={onChange} />
            </span>
        </div>
    );
}
