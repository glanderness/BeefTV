import { useI18n } from "@/i18n";
import { AudioSettingsPanel } from "@/components/audio-settings-panel";
import { audioSettingsSummary } from "@/lib/audio-generation";
import type { MusicModeMeta } from "@/lib/audio-music-modes";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolvedAudioSpeechProfile } from "@/lib/model-selection";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasGenerationSettingsPopover, type CanvasSettingsPlacement } from "./canvas-generation-settings-portal";

export type CanvasAudioSettingKey =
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

type CanvasAudioSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: CanvasAudioSettingKey, value: string) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
    summaryOverride?: string;
    hasReferenceAudio?: boolean;
    musicMeta?: MusicModeMeta;
};

export function CanvasAudioSettingsPopover({
    config,
    onConfigChange,
    buttonClassName,
    placement = "topLeft",
    summaryOverride,
    hasReferenceAudio = false,
    musicMeta,
}: CanvasAudioSettingsPopoverProps) {
    useI18n();
    const theme = canvasThemes[useActiveTheme()];
    const resolvedProfile = resolvedAudioSpeechProfile(config, config.model || config.audioModel);
    const summary = summaryOverride || audioSettingsSummary(config, resolvedProfile);

    return (
        <CanvasGenerationSettingsPopover summary={summary} theme={theme} placement={placement} buttonClassName={buttonClassName} triggerMaxWidth={buttonClassName ? 200 : 170}>
            <AudioSettingsPanel
                showTitle={false}
                config={config}
                onConfigChange={onConfigChange}
                theme={theme}
                hasReferenceAudio={hasReferenceAudio}
                musicMeta={musicMeta}
                className="space-y-3"
            />
        </CanvasGenerationSettingsPopover>
    );
}
