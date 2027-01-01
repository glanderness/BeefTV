import { l, useI18n } from "@/i18n";
import { Select } from "@/components/ui/base/select";
import type {
    VideoCapabilityConfig,
    VideoDamageLevel,
    VideoGenerationControls,
    VideoGenerationControlsCapability,
    VideoPromptExpansionMode,
} from "@/lib/model-capabilities";
import type { CanvasNodeMetadata } from "@/types/canvas";
import { Button } from "@/components/ui/base/buttons";
import { InputNumber } from "@/components/ui/base/input";

const videoSettingsText = { fontSize: "var(--fs-caption)", fontWeight: 500 };
const selectStyles = { root: videoSettingsText, popup: { listItem: videoSettingsText } };

function promptExpansionLabel(mode: VideoPromptExpansionMode): string {
    if (mode === "balanced") return l("均衡", "Balanced");
    if (mode === "quality") return l("高质量", "Quality");
    if (mode === "fast") return l("快速", "Fast");
    return l("关闭", "Off");
}

function damageLevelLabel(level: VideoDamageLevel): string {
    if (level === "light") return l("轻度", "Light");
    if (level === "medium") return l("中度", "Medium");
    return l("重度", "Heavy");
}

export function CanvasH3UnsupportedFrames({
    metadata,
    middleFrameSupported = false,
    endFrameSupported = true,
    onChange,
}: {
    metadata?: CanvasNodeMetadata;
    middleFrameSupported?: boolean;
    endFrameSupported?: boolean;
    onChange: (patch: Partial<CanvasNodeMetadata>) => void;
}) {
    useI18n();
    const endUnsupported = !endFrameSupported && Boolean(metadata?.videoEndFrameNodeId);
    const middleUnsupported = !middleFrameSupported && Boolean(metadata?.videoMiddleFrameNodeId || metadata?.videoMiddleFrameTime !== undefined);
    if (!endUnsupported && !middleUnsupported) return null;
    return <div className="mt-2 flex flex-col gap-2 rounded-lg border border-[var(--color-border)] px-3 py-2 text-xs font-medium"><span>{l("当前模型不支持此前选择的尾帧或中间帧。", "This model does not support the previously selected end or middle frame.")}</span><Button size="sm" style={videoSettingsText} onClick={() => onChange({ ...(endUnsupported ? { videoEndFrameNodeId: undefined } : {}), ...(middleUnsupported ? { videoMiddleFrameNodeId: undefined, videoMiddleFrameTime: undefined } : {}) })}>{l("清除不支持的帧设置", "Clear unsupported frames")}</Button></div>;
}

export function CanvasH3Controls({
    controls,
    durationConfig,
    value = {},
    onChange,
    duration,
    onDurationChange,
}: {
    controls?: VideoGenerationControlsCapability;
    durationConfig?: VideoCapabilityConfig["duration"];
    value?: VideoGenerationControls;
    onChange: (value: VideoGenerationControls) => void;
    duration?: string;
    onDurationChange?: (value: string) => void;
}) {
    useI18n();
    const showDuration = Boolean(durationConfig?.continuous && onDurationChange);
    const expansionModes = controls?.promptExpansionModes?.length ? controls.promptExpansionModes : undefined;
    const showSeed = Boolean(controls?.seed);
    const damageLevels = controls?.damageLevels?.length ? controls.damageLevels : undefined;
    if (!showDuration && !expansionModes && !showSeed && !damageLevels) return null;

    const selectedExpansion = expansionModes
        ? value.prompt_expansion_mode && expansionModes.includes(value.prompt_expansion_mode)
            ? value.prompt_expansion_mode
            : expansionModes.includes("balanced")
              ? "balanced"
              : expansionModes[0]
        : undefined;
    const selectedDamage = damageLevels
        ? value.damage_level && damageLevels.includes(value.damage_level)
            ? value.damage_level
            : damageLevels.includes("medium")
              ? "medium"
              : damageLevels[0]
        : undefined;
    const durationMin = durationConfig?.fractionalMin ?? durationConfig?.min ?? 0.92;
    const durationMax = durationConfig?.max ?? 15;

    return (
        <details className="rounded-lg px-3 py-2" data-canvas-no-zoom>
            <summary className="cursor-pointer text-xs font-medium">{l("高级参数", "Advanced settings")}</summary>
            <div className="mt-3 flex flex-col gap-3 text-xs font-medium">
                {showDuration ? (
                    <label className="flex min-w-0 items-center justify-between gap-3">
                        <span>{l("时长（秒）", "Duration (s)")}</span>
                        <InputNumber
                            aria-label={l("精确时长（秒）", "Exact duration (seconds)")}
                            styles={{ input: videoSettingsText }}
                            size="sm"
                            min={durationMin}
                            max={durationMax}
                            step={0.01}
                            value={Number(duration || durationConfig?.default || 5)}
                            onChange={(v) => {
                                if (v != null) onDurationChange!(String(v));
                            }}
                        />
                    </label>
                ) : null}
                {expansionModes ? (
                    <label className="flex min-w-0 items-center justify-between gap-3">
                        <span>{l("提示词增强", "Prompt expansion")}</span>
                        <Select
                            aria-label={l("提示词增强", "Prompt expansion")}
                            size="small"
                            className="w-28"
                            styles={selectStyles}
                            classNames={{ popup: { root: "canvas-h3-option-popup" } }}
                            value={selectedExpansion}
                            options={expansionModes.map((mode) => ({ value: mode, label: promptExpansionLabel(mode) }))}
                            onChange={(prompt_expansion_mode) => onChange({ ...value, prompt_expansion_mode })}
                        />
                    </label>
                ) : null}
                {showSeed ? (
                    <label className="flex min-w-0 items-center justify-between gap-3">
                        <span>{l("随机种子", "Seed")}</span>
                        <InputNumber
                            aria-label={l("随机种子", "Seed")}
                            styles={{ input: videoSettingsText }}
                            size="sm"
                            className="!w-28"
                            precision={0}
                            min={-Number.MAX_SAFE_INTEGER}
                            max={Number.MAX_SAFE_INTEGER}
                            value={value.seed}
                            placeholder={l("留空随机", "Random")}
                            onChange={(seed) => onChange({ ...value, seed: seed == null ? undefined : seed })}
                        />
                    </label>
                ) : null}
                {damageLevels ? (
                    <label className="flex min-w-0 items-center justify-between gap-3">
                        <span>{l("磁带磨损", "Tape damage")}</span>
                        <Select
                            aria-label={l("磁带磨损", "Tape damage")}
                            classNames={{ popup: { root: "canvas-h3-option-popup" } }}
                            styles={selectStyles}
                            size="small"
                            value={selectedDamage}
                            options={damageLevels.map((level) => ({ value: level, label: damageLevelLabel(level) }))}
                            onChange={(damage_level) => onChange({ ...value, damage_level })}
                        />
                    </label>
                ) : null}
            </div>
        </details>
    );
}
