import { l, useI18n } from "@/i18n";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Mic, Square, Volume2 } from "lucide-react";

import { GenerationSettingsOption } from "@/components/generation/generation-settings-option";
import "./image-size-picker.css";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import {
    audioDurationPresetOptions,
    audioFormatLabel,
    audioPitchLabel,
    audioSampleRateLabel,
    audioSpeedLabel,
    audioVolumeLabel,
    normalizeAudioEmotionValue,
    normalizeAudioFormatValue,
    normalizeAudioLanguageValue,
    normalizeAudioPitchValue,
    normalizeAudioSampleRateValue,
    normalizeAudioSpeedValue,
    normalizeAudioVoiceValue,
    normalizeAudioVolumeValue,
    volumeSliderToValue,
    volumeValueToSlider,
} from "@/lib/audio-generation";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { resolvedAudioSpeechProfile } from "@/lib/model-selection";
import { getPlayingAudioVoiceId, isPlayableVoicePreviewUrl, previewAudioVoice, stopAudioVoicePreview } from "@/lib/voice-preview-player";
import type { AiConfig } from "@/stores/use-config-store";

export { resolvedAudioSpeechProfile };

type AudioSettingKey =
    | "audioVoice"
    | "audioEmotion"
    | "audioFormat"
    | "audioSampleRate"
    | "audioSpeed"
    | "audioPitch"
    | "audioVolume"
    | "audioInstructions"
    | "audioRefText"
    | "audioLanguage"
    | "audioLyrics"
    | "audioIsInstrumental"
    | "audioGender"
    | "audioDuration"
    | "audioStyles"
    | "audioStart"
    | "audioEnd";

const FALLBACK_AUDIO_LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
    { value: "Chinese", get label() { return l("中文", "Chinese"); } },
    { value: "English", get label() { return l("英语", "English"); } },
    { value: "Japanese", get label() { return l("日语", "Japanese"); } },
    { value: "Korean", get label() { return l("韩语", "Korean"); } },
    { value: "German", get label() { return l("德语", "German"); } },
    { value: "French", get label() { return l("法语", "French"); } },
    { value: "Russian", get label() { return l("俄语", "Russian"); } },
    { value: "Portuguese", get label() { return l("葡萄牙语", "Portuguese"); } },
    { value: "Spanish", get label() { return l("西班牙语", "Spanish"); } },
    { value: "Italian", get label() { return l("意大利语", "Italian"); } },
];

import type { MusicModeMeta } from "@/lib/audio-music-modes";

type AudioSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: AudioSettingKey, value: string) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    hasReferenceAudio?: boolean;
    musicMeta?: MusicModeMeta;
    className?: string;
};

export function AudioSettingsPanel({
    config,
    onConfigChange,
    theme,
    showTitle = true,
    hasReferenceAudio = false,
    musicMeta,
    className = "w-[var(--panel-width-compact)] space-y-3 rounded-2xl px-1 py-0.5",
}: AudioSettingsPanelProps) {
    useI18n();
    const model = config.model || config.audioModel;
    const profile = resolvedAudioSpeechProfile(config, model);
    const voice = normalizeAudioVoiceValue(config.audioVoice, model, profile);
    const emotion = normalizeAudioEmotionValue(config.audioEmotion, profile);
    const format = normalizeAudioFormatValue(config.audioFormat, model, profile);
    const sampleRate = normalizeAudioSampleRateValue(config.audioSampleRate, format, profile);
    const speed = normalizeAudioSpeedValue(config.audioSpeed, model, profile);
    const pitch = normalizeAudioPitchValue(config.audioPitch, profile);
    const volume = normalizeAudioVolumeValue(config.audioVolume, profile);
    const refText = config.audioRefText || "";
    const languageOptions: Array<{ value: string; label: string }> = [
        { value: "", label: l("自动", "Auto") },
        ...(profile.languages?.length ? profile.languages : FALLBACK_AUDIO_LANGUAGE_OPTIONS),
    ];
    const language = normalizeAudioLanguageValue(config.audioLanguage, profile);
    const isInstrumental = config.audioIsInstrumental === "true";
    const lyrics = config.audioLyrics || "";
    const lyricsMaxChars = profile.lyricsMaxChars ?? 5000;
    const gender = config.audioGender || "";
    const duration = config.audioDuration || "";
    const durationMin = typeof profile.durationMin === "number" && Number.isFinite(profile.durationMin) ? Math.max(1, Math.ceil(profile.durationMin)) : 120;
    const durationMax = typeof profile.durationMax === "number" && Number.isFinite(profile.durationMax) ? Math.floor(profile.durationMax) : 300;
    const durationPresets = audioDurationPresetOptions(durationMin, durationMax);
    const selectedStyles = (config.audioStyles || "")
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
    const audioStart = config.audioStart || "";
    const audioEnd = config.audioEnd || "";
    const sampleRates = profile.showSampleRate ? profile.sampleRateOptions ?? [] : [];
    const customVoice = voice && !profile.voices.some((item) => item.value === voice) ? voice : "";
    const [playingVoice, setPlayingVoice] = useState<string | null>(() => getPlayingAudioVoiceId());
    const [previewError, setPreviewError] = useState("");
    const [advancedOpen, setAdvancedOpen] = useState(false);

    useEffect(() => () => stopAudioVoicePreview(), []);
    useEffect(() => {
        const active = getPlayingAudioVoiceId();
        if (active && active !== voice) {
            stopAudioVoicePreview();
            setPlayingVoice(null);
        }
        setPreviewError("");
    }, [voice]);
    const currentVoicePreviewUrl = profile.voices.find((item) => item.value === voice)?.previewUrl?.trim() || "";
    const canPreviewCurrentVoice = Boolean(voice && isPlayableVoicePreviewUrl(currentVoicePreviewUrl));
    const isPreviewingCurrentVoice = Boolean(voice && playingVoice === voice);
    const customSpeed = profile.speedOptions.includes(speed) ? "" : speed;
    const commitSpeed = (input: HTMLInputElement) => {
        const next = normalizeAudioSpeedValue(input.value || speed, model, profile);
        input.value = profile.speedOptions.includes(next) ? "" : next;
        if (next !== speed) onConfigChange("audioSpeed", next);
    };

    const showMusicStyles = Boolean(profile.showStyles && (!musicMeta || musicMeta.showStyles));
    const showMusicAudioWindow = Boolean(profile.showAudioWindow && (!musicMeta || musicMeta.showAudioWindow));
    const showMusicGender = Boolean(profile.showGender && profile.genderOptions?.length && !isInstrumental && (!musicMeta || musicMeta.showGender));
    const showMusicDuration = Boolean(profile.showDuration && (!musicMeta || musicMeta.showDuration));
    const showMusicInstrumentalToggle = Boolean(profile.showIsInstrumental && !musicMeta);
    const showMusicLyricsField = Boolean(profile.showLyrics && !isInstrumental && !musicMeta);
    const hasAdvancedControls = Boolean(
        profile.formats.length > 1 ||
            sampleRates.length > 0 ||
            profile.showRefText ||
            profile.showLanguage ||
            showMusicStyles ||
            showMusicAudioWindow,
    );
    const advancedSummaryParts: string[] = [];
    if (showMusicStyles && selectedStyles.length > 0) {
        advancedSummaryParts.push(l(`${selectedStyles.length} 个风格`, `${selectedStyles.length} styles`));
    }
    if (showMusicAudioWindow && (audioStart.trim() || audioEnd.trim())) {
        advancedSummaryParts.push(l("配乐区间", "Score window"));
    }
    if (profile.formats.length > 0) {
        advancedSummaryParts.push(audioFormatLabel(format, model, profile));
    }
    if (sampleRates.length > 0 && sampleRate) {
        advancedSummaryParts.push(audioSampleRateLabel(sampleRate));
    }
    if (profile.showLanguage && language) {
        advancedSummaryParts.push(languageOptions.find((item) => item.value === language)?.label || language);
    }
    if (profile.showRefText && refText.trim()) {
        advancedSummaryParts.push(l("已填原文", "Ref text set"));
    }
    const advancedSummary = advancedSummaryParts.join(" · ");

    const volumeMin = profile.volumeMin ?? 0.5;
    const volumeMax = profile.volumeMax ?? 2;
    const volumeSliderPos = volumeValueToSlider(Number(volume), volumeMin, volumeMax);

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={`generation-settings-typography ${className}`} style={{ color: theme.node.text, "--image-hover": theme.toolbar.itemHover, "--image-active": theme.toolbar.activeBg } as CSSProperties} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-base font-semibold">{l("音频设置", "Audio Settings")}</div> : null}
                {showMusicInstrumentalToggle ? (
                    <SettingGroup title={l("纯音乐", "Instrumental")} color={theme.node.muted}>
                        <div className="grid grid-cols-2 gap-1.5">
                            <GenerationSettingsOption
                                selected={!isInstrumental}
                                theme={theme}
                                onClick={() => onConfigChange("audioIsInstrumental", "false")}
                            >
                                {l("含人声", "Vocals")}
                            </GenerationSettingsOption>
                            <GenerationSettingsOption
                                selected={isInstrumental}
                                theme={theme}
                                onClick={() => onConfigChange("audioIsInstrumental", "true")}
                            >
                                {l("纯音乐", "Instrumental")}
                            </GenerationSettingsOption>
                        </div>
                    </SettingGroup>
                ) : null}
                {showMusicLyricsField ? (
                    <SettingGroup
                        title={l("歌词（可选）", "Lyrics (optional)")}
                        color={theme.node.muted}
                        action={
                            lyrics.length > 0 ? (
                                <span className="image-size-dims-badge tabular-nums" style={{ color: theme.node.muted }}>
                                    {lyrics.length}/{lyricsMaxChars}
                                </span>
                            ) : undefined
                        }
                    >
                        <textarea
                            data-canvas-keyboard-scope
                            aria-label={l("歌词", "Lyrics")}
                            maxLength={lyricsMaxChars}
                            value={lyrics}
                            placeholder={profile.supportsMediaReferences ? l("填入完整歌词（支持 [Verse] / [Chorus] 段落标记）；改词重唱时连入 1 个参考音频并在提示词填写曲风", "Enter full lyrics ([Verse] / [Chorus] supported). For remix, connect 1 reference audio and describe the style in the prompt.") : l("填入完整歌词（支持 [Verse] / [Chorus] 段落标记）", "Enter full lyrics ([Verse] / [Chorus] tags supported)")}
                            className="thin-scrollbar block h-20 w-full resize-y rounded-md px-2.5 py-2 leading-normal focus-visible:outline focus-visible:outline-1"
                            style={{ background: theme.toolbar.itemHover, color: theme.node.text, outlineColor: theme.node.muted }}
                            onKeyDown={(event) => event.stopPropagation()}
                            onChange={(event) => onConfigChange("audioLyrics", event.target.value)}
                        />
                    </SettingGroup>
                ) : null}
                {showMusicGender && profile.genderOptions?.length ? (
                    <SettingGroup title={l("人声倾向", "Vocal gender")} color={theme.node.muted}>
                        <div className="grid grid-cols-3 gap-1.5">
                            <GenerationSettingsOption
                                selected={!gender}
                                theme={theme}
                                onClick={() => onConfigChange("audioGender", "")}
                            >
                                {l("自动", "Auto")}
                            </GenerationSettingsOption>
                            {profile.genderOptions.map((item) => (
                                <GenerationSettingsOption
                                    key={item.value}
                                    selected={gender === item.value}
                                    theme={theme}
                                    onClick={() => onConfigChange("audioGender", item.value)}
                                >
                                    {item.label}
                                </GenerationSettingsOption>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {showMusicDuration ? (
                    <SettingGroup title={l("目标时长（秒，可选）", "Target duration (s, optional)")} color={theme.node.muted}>
                        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${durationPresets.length + 1}, minmax(0, 1fr))` }}>
                            {durationPresets.map((preset) => (
                                <GenerationSettingsOption
                                    key={preset || "auto"}
                                    selected={duration.trim() === preset}
                                    theme={theme}
                                    onClick={() => onConfigChange("audioDuration", preset)}
                                >
                                    {preset ? `${preset}s` : l("自动", "Auto")}
                                </GenerationSettingsOption>
                            ))}
                            <label className="flex h-8 min-w-0 overflow-hidden rounded-md" style={{ background: theme.toolbar.itemHover }}>
                                <input
                                    key={duration}
                                    data-canvas-keyboard-scope
                                    aria-label={l("自定义时长（秒）", "Custom duration (s)")}
                                    type="number"
                                    min={durationMin}
                                    max={durationMax}
                                    step={1}
                                    placeholder={`${durationMin}-${durationMax}`}
                                    defaultValue={duration}
                                    className="min-w-0 flex-1 bg-transparent px-2 text-center tabular-nums outline-none placeholder:text-current placeholder:opacity-55 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                    onKeyDown={(event) => {
                                        event.stopPropagation();
                                        if (event.key !== "Enter") return;
                                        event.preventDefault();
                                        event.currentTarget.blur();
                                    }}
                                    onBlur={(event) => {
                                        const raw = event.currentTarget.value.trim();
                                        if (!raw) {
                                            if (duration) onConfigChange("audioDuration", "");
                                            return;
                                        }
                                        const num = Math.round(Number(raw));
                                        if (!Number.isFinite(num)) return;
                                        const clamped = String(Math.max(durationMin, Math.min(durationMax, num)));
                                        event.currentTarget.value = clamped;
                                        if (clamped !== duration) onConfigChange("audioDuration", clamped);
                                    }}
                                />
                            </label>
                        </div>
                    </SettingGroup>
                ) : null}
                {profile.showVoice ? (
                    <SettingGroup
                        title={l("音色", "Voice")}
                        color={theme.node.muted}
                        action={
                            canPreviewCurrentVoice ? (
                                <button
                                    type="button"
                                    aria-label={isPreviewingCurrentVoice ? l("停止试听", "Stop preview") : l("试听当前音色", "Preview current voice")}
                                    aria-pressed={isPreviewingCurrentVoice}
                                    className="image-control-pill inline-flex shrink-0 items-center gap-1"
                                    style={{ background: isPreviewingCurrentVoice ? theme.toolbar.activeBg : theme.toolbar.itemHover, color: theme.node.text }}
                                    onClick={() => {
                                        setPreviewError("");
                                        if (isPreviewingCurrentVoice) {
                                            stopAudioVoicePreview();
                                            setPlayingVoice(null);
                                            return;
                                        }
                                        void previewAudioVoice(voice, currentVoicePreviewUrl, setPlayingVoice, {
                                            speed: Number(speed) || 1,
                                            onError: (msg) => setPreviewError(msg),
                                        });
                                    }}
                                >
                                    {isPreviewingCurrentVoice ? <Square className="size-3" aria-hidden /> : <Volume2 className="size-3" aria-hidden />}
                                    <span>{isPreviewingCurrentVoice ? l("停止试听", "Stop") : l("试听", "Preview")}</span>
                                </button>
                            ) : undefined
                        }
                    >
                        {hasReferenceAudio && profile.supportsAutoVoice ? (
                            <div
                                className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5"
                                style={{ background: theme.toolbar.activeBg, color: theme.node.text }}
                            >
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                    <Mic className="size-3 shrink-0" aria-hidden />
                                    <span
                                        className="truncate"
                                        title={voice === "auto" ? l("已连入参考音频，将自动克隆其音色", "Reference audio connected — auto-cloning its voice") : l("已连入参考音频，生成时优先克隆", "Reference audio connected — cloning takes priority")}
                                    >
                                        {voice === "auto" ? l("已连入参考音频，将自动克隆其音色", "Reference audio connected — auto-cloning its voice") : l("已连入参考音频，生成时优先克隆", "Reference audio connected — cloning takes priority")}
                                    </span>
                                </span>
                                {voice !== "auto" ? (
                                    <button
                                        type="button"
                                        className="image-control-pill shrink-0"
                                        style={{ background: theme.toolbar.itemHover, color: theme.node.text }}
                                        onClick={() => onConfigChange("audioVoice", "auto")}
                                    >
                                        {l("切回克隆", "Use clone")}
                                    </button>
                                ) : null}
                            </div>
                        ) : null}
                        {previewError ? (
                            <div className="image-size-error text-xs" role="alert">
                                {previewError}
                            </div>
                        ) : null}
                        {customVoice ? (
                            <div className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5" style={{ background: theme.toolbar.activeBg }}>
                                <span className="shrink-0" style={{ color: theme.node.muted }}>{l("当前音色", "Voice")}</span>
                                <span className="truncate" title={customVoice}>{customVoice}</span>
                            </div>
                        ) : null}
                        <div className="grid grid-cols-3 gap-1.5">
                            {profile.voices.map((item) => (
                                <GenerationSettingsOption
                                    key={item.value}
                                    selected={voice === item.value}
                                    theme={theme}
                                    title={item.label}
                                    onClick={() => {
                                        setPreviewError("");
                                        if (item.value !== voice && isPreviewingCurrentVoice) stopAudioVoicePreview();
                                        onConfigChange("audioVoice", item.value);
                                    }}
                                >
                                    <span className="block truncate">{item.label}</span>
                                </GenerationSettingsOption>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {profile.showEmotion && profile.emotions?.length ? (
                    <SettingGroup title={l("情绪", "Emotion")} color={theme.node.muted}>
                        <div className="grid grid-cols-5 gap-1.5">
                            <GenerationSettingsOption
                                selected={!emotion}
                                theme={theme}
                                onClick={() => onConfigChange("audioEmotion", "")}
                            >
                                {l("自动", "Auto")}
                            </GenerationSettingsOption>
                            {profile.emotions.map((item) => (
                                <GenerationSettingsOption
                                    key={item.value}
                                    selected={emotion === item.value}
                                    theme={theme}
                                    title={item.label}
                                    onClick={() => onConfigChange("audioEmotion", item.value)}
                                >
                                    <span className="block truncate">{item.label}</span>
                                </GenerationSettingsOption>
                            ))}
                        </div>
                    </SettingGroup>
                ) : null}
                {profile.showSpeed ? (
                    <SettingGroup title={l("语速", "Speed")} color={theme.node.muted}>
                        <div className="grid grid-cols-4 gap-1.5">
                            {profile.speedOptions.map((value) => (
                                <GenerationSettingsOption key={value} selected={speed === value} theme={theme} onClick={() => onConfigChange("audioSpeed", value)}>
                                    {audioSpeedLabel(value, model, profile)}
                                </GenerationSettingsOption>
                            ))}
                            <label className="flex h-8 min-w-0 overflow-hidden rounded-md" style={{ background: theme.toolbar.itemHover }}>
                                <input
                                    key={speed}
                                    data-canvas-keyboard-scope
                                    aria-label={l("自定义语速", "Custom speed")}
                                    type="number"
                                    min={profile.speedMin}
                                    max={profile.speedMax}
                                    step={0.05}
                                    placeholder={l("输入", "Custom")}
                                    defaultValue={customSpeed}
                                    className="min-w-0 flex-1 bg-transparent px-2 text-center tabular-nums outline-none placeholder:text-current placeholder:opacity-55 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                    onKeyDown={(event) => {
                                        event.stopPropagation();
                                        if (event.key !== "Enter") return;
                                        event.preventDefault();
                                        event.currentTarget.blur();
                                    }}
                                    onBlur={(event) => commitSpeed(event.currentTarget)}
                                />
                            </label>
                        </div>
                    </SettingGroup>
                ) : null}
                {profile.showPitch || profile.showVolume ? (
                    <SettingGroup title={l("声音调节", "Adjustments")} color={theme.node.muted}>
                        <div className="media-output-options">
                            {profile.showPitch ? (
                                <AudioAdjustment
                                    label={l("声调", "Pitch")}
                                    displayValue={audioPitchLabel(pitch, profile)}
                                    sliderValue={Number(pitch)}
                                    sliderMin={profile.pitchMin ?? -12}
                                    sliderMax={profile.pitchMax ?? 12}
                                    step={1}
                                    theme={theme}
                                    canReset={Number(pitch) !== 0}
                                    onReset={() => onConfigChange("audioPitch", "0")}
                                    onChange={(raw) => onConfigChange("audioPitch", String(Math.round(raw)))}
                                />
                            ) : null}
                            {profile.showVolume ? (
                                <AudioAdjustment
                                    label={l("音量", "Volume")}
                                    displayValue={audioVolumeLabel(volume, profile)}
                                    sliderValue={volumeSliderPos}
                                    sliderMin={0}
                                    sliderMax={100}
                                    step={1}
                                    theme={theme}
                                    canReset={Number(volume) !== 1}
                                    onReset={() => onConfigChange("audioVolume", "1")}
                                    onChange={(pos) => onConfigChange("audioVolume", volumeSliderToValue(pos, volumeMin, volumeMax))}
                                />
                            ) : null}
                        </div>
                    </SettingGroup>
                ) : null}
                {profile.showInstructions ? (
                    <SettingGroup title={l("声音指令", "Voice instructions")} color={theme.node.muted}>
                        <textarea
                            data-canvas-keyboard-scope
                            aria-label={l("声音指令", "Voice instructions")}
                            value={config.audioInstructions || ""}
                            placeholder={l("例如：温柔、自然，适合旁白。", "e.g. Warm, natural, suitable for narration.")}
                            className="thin-scrollbar block h-14 w-full resize-y rounded-md px-2.5 py-2 leading-normal focus-visible:outline focus-visible:outline-1"
                            style={{ background: theme.toolbar.itemHover, color: theme.node.text, outlineColor: theme.node.muted }}
                            onKeyDown={(event) => event.stopPropagation()}
                            onChange={(event) => onConfigChange("audioInstructions", event.target.value)}
                        />
                    </SettingGroup>
                ) : null}
                {hasAdvancedControls ? (
                    <div className="image-advanced-disclosure">
                        <button
                            type="button"
                            className="image-advanced-toggle"
                            aria-expanded={advancedOpen}
                            onClick={() => setAdvancedOpen((prev) => !prev)}
                        >
                            <span>{l("高级输出", "Advanced output")}</span>
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                                {advancedSummary ? <span className="image-advanced-summary">{advancedSummary}</span> : null}
                                <ChevronDown className={`size-3.5 transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`} aria-hidden />
                            </span>
                        </button>
                        {advancedOpen ? (
                            <div className="image-advanced-body space-y-2.5">
                                {showMusicStyles && profile.styleOptions?.length ? (
                                    <SettingGroup title={l("风格标签（提示词生曲）", "Style tags (prompt mode)")} color={theme.node.muted}>
                                        <div className="grid grid-cols-3 gap-1.5">
                                            {profile.styleOptions.map((item) => {
                                                const active = selectedStyles.includes(item.value.toLowerCase());
                                                return (
                                                    <GenerationSettingsOption
                                                        key={item.value}
                                                        selected={active}
                                                        theme={theme}
                                                        title={item.label}
                                                        onClick={() => {
                                                            const next = active
                                                                ? selectedStyles.filter((s) => s !== item.value.toLowerCase())
                                                                : [...selectedStyles, item.value.toLowerCase()];
                                                            onConfigChange("audioStyles", next.join(","));
                                                        }}
                                                    >
                                                        <span className="block truncate">{item.label}</span>
                                                    </GenerationSettingsOption>
                                                );
                                            })}
                                        </div>
                                    </SettingGroup>
                                ) : null}
                                {showMusicAudioWindow ? (
                                    <SettingGroup title={l("配乐起止点（毫秒，画面配乐）", "Score window (ms, soundtrack)")} color={theme.node.muted}>
                                        <div className="grid grid-cols-2 gap-1.5">
                                            <label className="flex h-8 min-w-0 items-center overflow-hidden rounded-md px-2" style={{ background: theme.toolbar.itemHover }}>
                                                <input
                                                    data-canvas-keyboard-scope
                                                    aria-label={l("配乐起始时间（毫秒）", "Score start time (ms)")}
                                                    type="number"
                                                    min={0}
                                                    step={100}
                                                    value={audioStart}
                                                    placeholder={l("起始 ms", "Start ms")}
                                                    className="min-w-0 flex-1 bg-transparent text-center tabular-nums outline-none placeholder:text-current placeholder:opacity-55"
                                                    onKeyDown={(event) => event.stopPropagation()}
                                                    onChange={(event) => onConfigChange("audioStart", event.target.value)}
                                                />
                                            </label>
                                            <label className="flex h-8 min-w-0 items-center overflow-hidden rounded-md px-2" style={{ background: theme.toolbar.itemHover }}>
                                                <input
                                                    data-canvas-keyboard-scope
                                                    aria-label={l("配乐结束时间（毫秒）", "Score end time (ms)")}
                                                    type="number"
                                                    min={1}
                                                    step={100}
                                                    value={audioEnd}
                                                    placeholder={l("结束 ms", "End ms")}
                                                    className="min-w-0 flex-1 bg-transparent text-center tabular-nums outline-none placeholder:text-current placeholder:opacity-55"
                                                    onKeyDown={(event) => event.stopPropagation()}
                                                    onChange={(event) => onConfigChange("audioEnd", event.target.value)}
                                                />
                                            </label>
                                        </div>
                                    </SettingGroup>
                                ) : null}
                                {profile.showLanguage ? (
                                    <SettingGroup title={l("目标语种", "Language")} color={theme.node.muted}>
                                        <div className="grid grid-cols-3 gap-1.5">
                                            {languageOptions.map((item) => (
                                                <GenerationSettingsOption
                                                    key={item.value || "auto"}
                                                    selected={language === item.value}
                                                    theme={theme}
                                                    title={item.label}
                                                    onClick={() => onConfigChange("audioLanguage", item.value)}
                                                >
                                                    <span className="block truncate">{item.label}</span>
                                                </GenerationSettingsOption>
                                            ))}
                                        </div>
                                    </SettingGroup>
                                ) : null}
                                {profile.showRefText ? (
                                    <SettingGroup
                                        title={l("克隆参考原文（可选）", "Reference transcript (optional)")}
                                        color={theme.node.muted}
                                        action={
                                            refText.length > 0 ? (
                                                <span className="image-size-dims-badge tabular-nums" style={{ color: theme.node.muted }}>
                                                    {refText.length}/500
                                                </span>
                                            ) : undefined
                                        }
                                    >
                                        <textarea
                                            data-canvas-keyboard-scope
                                            aria-label={l("克隆参考音频原文", "Reference audio transcript")}
                                            maxLength={500}
                                            value={refText}
                                            placeholder={l("连入参考音频时可选填写对应原文，有助于提升克隆还原度", "Optional transcript of the reference audio to improve voice clone fidelity")}
                                            className="thin-scrollbar block h-12 w-full resize-y rounded-md px-2.5 py-1.5 leading-normal focus-visible:outline focus-visible:outline-1"
                                            style={{ background: theme.toolbar.itemHover, color: theme.node.text, outlineColor: theme.node.muted }}
                                            onKeyDown={(event) => event.stopPropagation()}
                                            onChange={(event) => onConfigChange("audioRefText", event.target.value)}
                                        />
                                    </SettingGroup>
                                ) : null}
                                {sampleRates.length ? (
                                    <SettingGroup
                                        title={l("采样率", "Sample rate")}
                                        color={theme.node.muted}
                                        action={format === "ogg_opus" ? <span className="image-size-dims-badge" style={{ color: theme.node.muted }}>{l("OGG Opus 固定 48 kHz", "OGG Opus fixed at 48 kHz")}</span> : undefined}
                                    >
                                        <div className="grid grid-cols-3 gap-1.5">
                                            {sampleRates.map((rate) => (
                                                <GenerationSettingsOption
                                                    key={rate}
                                                    selected={sampleRate === String(rate)}
                                                    disabled={format === "ogg_opus" && rate !== 48000}
                                                    theme={theme}
                                                    onClick={() => onConfigChange("audioSampleRate", String(rate))}
                                                >
                                                    {audioSampleRateLabel(rate)}
                                                </GenerationSettingsOption>
                                            ))}
                                        </div>
                                    </SettingGroup>
                                ) : null}
                                <div className="image-setting-inline">
                                    <span className="shrink-0 leading-4" style={{ color: theme.node.muted }}>{l("音频格式", "Format")}</span>
                                    {profile.formats.length > 1 ? (
                                        <div className="image-control-pills" role="group" aria-label={l("音频格式", "Format")}>
                                            {profile.formats.map((item) => (
                                                <button
                                                    key={item.value}
                                                    type="button"
                                                    className="image-control-pill"
                                                    aria-pressed={format === item.value}
                                                    onClick={() => {
                                                        onConfigChange("audioFormat", item.value);
                                                        if (item.value === "ogg_opus" && profile.showSampleRate) onConfigChange("audioSampleRate", "48000");
                                                    }}
                                                >
                                                    {item.label}
                                                </button>
                                            ))}
                                        </div>
                                    ) : (
                                        <span className="image-size-hint">{profile.formats[0]?.label}</span>
                                    )}
                                </div>
                            </div>
                        ) : null}
                    </div>
                ) : profile.formats.length > 0 ? (
                    <div className="image-setting-inline">
                        <span className="shrink-0 leading-4" style={{ color: theme.node.muted }}>{l("输出格式", "Format")}</span>
                        <span className="image-size-hint">{profile.formats[0]?.label}</span>
                    </div>
                ) : null}
            </div>
        </ImageSettingsTheme>
    );
}

function AudioAdjustment({
    label,
    displayValue,
    sliderValue,
    sliderMin,
    sliderMax,
    step,
    theme,
    canReset,
    onReset,
    onChange,
}: {
    label: string;
    displayValue: string;
    sliderValue: number;
    sliderMin: number;
    sliderMax: number;
    step: number;
    theme: CanvasTheme;
    canReset?: boolean;
    onReset?: () => void;
    onChange: (value: number) => void;
}) {
    const fillPercent = ((sliderValue - sliderMin) / Math.max(sliderMax - sliderMin, step)) * 100;
    return (
        <div className="grid min-w-0 gap-1 rounded-md px-2 py-1" style={{ background: theme.toolbar.itemHover }}>
            <span className="flex items-center justify-between gap-2">
                <span>{label}</span>
                {canReset && onReset ? (
                    <button
                        type="button"
                        title={l(`重置${label}`, `Reset ${label}`)}
                        className="cursor-pointer border-0 bg-transparent p-0 tabular-nums text-inherit underline-offset-2 hover:underline"
                        onClick={onReset}
                    >
                        {displayValue}
                    </button>
                ) : (
                    <span className="tabular-nums">{displayValue}</span>
                )}
            </span>
            <input
                aria-label={label}
                type="range"
                min={sliderMin}
                max={sliderMax}
                step={step}
                value={sliderValue}
                aria-valuetext={displayValue}
                className="video-duration-range m-0 block w-full cursor-pointer"
                style={{
                    "--video-duration-fill": `${Math.max(0, Math.min(100, fillPercent))}%`,
                    "--video-duration-track": theme.toolbar.itemHover,
                    "--video-duration-progress": theme.toolbar.activeBg,
                    "--video-duration-thumb": theme.node.text,
                } as CSSProperties}
                onChange={(event) => onChange(Number(event.target.value))}
            />
        </div>
    );
}

function SettingGroup({ title, color, action, children }: { title: string; color: string; action?: ReactNode; children: ReactNode }) {
    return (
        <div className="space-y-1.5" role="group" aria-label={title}>
            <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="leading-4" style={{ color }}>{title}</div>
                {action}
            </div>
            {children}
        </div>
    );
}
