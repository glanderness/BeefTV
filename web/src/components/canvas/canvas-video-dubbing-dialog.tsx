import { useEffect, useMemo, useState } from "react";
import { Select } from "@/components/ui/base/select";

import { CanvasMediaToolModelField } from "@/components/canvas/canvas-media-tool-model-field";
import { SoundPanel } from "./sound-panel";
import { audioPitchLabel, audioVolumeLabel } from "@/lib/audio-generation";
import { canvasThemes } from "@/lib/canvas-theme";
import { mediaToolCostTarget } from "@/lib/generation-cost-estimate";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import {
    allowedFormatsFromCapability,
    allowedSampleRatesFromCapability,
    listDeclaredMediaTools,
} from "@/lib/seed-audio-tools";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export type VideoDubbingSubmitOptions = {
    modelOption: string;
    prompt: string;
    referenceAudioNodeIds: string[];
    outputFormat: string;
    sampleRate: string;
    speed: string;
    pitch: string;
    volume: string;
};

type VideoDubbingPanelProps = {
    node: CanvasNodeData;
    allNodes: CanvasNodeData[];
    active: boolean;
    submitting: boolean;
    setSubmitting: (value: boolean) => void;
    onClose: () => void;
    onConfirm: (node: CanvasNodeData, options: VideoDubbingSubmitOptions) => Promise<void> | void;
};

export function VideoDubbingPanel({ node, allNodes, active, submitting, setSubmitting, onClose, onConfirm }: VideoDubbingPanelProps) {
    const theme = canvasThemes[useActiveTheme()];
    const config = useEffectiveConfig();
    const protocolCatalogVersion = useRuntimeProtocolCatalogVersion();
    const tools = useMemo(
        () => listDeclaredMediaTools(config, "audio", "video_dubbing"),
        [config, protocolCatalogVersion],
    );
    const [selectedModelOption, setSelectedModelOption] = useState("");
    const tool = useMemo(
        () => tools.find((item) => item.modelOption === selectedModelOption) || tools[0] || null,
        [selectedModelOption, tools],
    );
    const formats = useMemo(() => allowedFormatsFromCapability(tool?.capability), [tool?.capability]);
    const sampleRates = useMemo(() => allowedSampleRatesFromCapability(tool?.capability), [tool?.capability]);
    const maxPromptChars = tool?.capability.promptMaxChars || 10000;

    const readyAudioNodes = useMemo(
        () => allNodes.filter((n) => n.type === CanvasNodeType.Audio && Boolean(n.metadata?.storageKey || n.metadata?.content)),
        [allNodes],
    );

    const [prompt, setPrompt] = useState("");
    const [refAudioIds, setRefAudioIds] = useState<string[]>([]);
    const [outputFormat, setOutputFormat] = useState("mp3");
    const [sampleRate, setSampleRate] = useState("44100");
    const [speed, setSpeed] = useState("1");
    const [pitch, setPitch] = useState("0");
    const [volume, setVolume] = useState("1");

    useEffect(() => {
        const initialTool = tools[0] || null;
        const initialFormats = allowedFormatsFromCapability(initialTool?.capability);
        const initialRates = allowedSampleRatesFromCapability(initialTool?.capability);
        setSelectedModelOption(initialTool?.modelOption || "");
        setPrompt("");
        setRefAudioIds([]);
        setOutputFormat(initialFormats[0]?.value || "mp3");
        setSampleRate(initialRates.includes(44100) ? "44100" : String(initialRates[initialRates.length - 1] || 44100));
        setSpeed("1");
        setPitch("0");
        setVolume("1");
    }, [node.id]);

    useEffect(() => {
        if (!tool) return;
        if (!formats.some((item) => item.value === outputFormat)) {
            setOutputFormat(formats[0]?.value || "mp3");
        }
        if (outputFormat !== "ogg_opus" && !sampleRates.some((item) => String(item) === sampleRate)) {
            setSampleRate(sampleRates.includes(44100) ? "44100" : String(sampleRates[sampleRates.length - 1] || 44100));
        }
    }, [formats, outputFormat, sampleRate, sampleRates, tool]);

    const effectiveSampleRate = outputFormat === "ogg_opus" ? "48000" : sampleRate;
    const canSubmit = Boolean(tool && prompt.trim().length > 0 && !submitting);
    const costTarget = useMemo(
        () => mediaToolCostTarget({ modelKey: active && tool?.isManagedBeefTV ? tool.modelOption : undefined, kind: "audio", durationMs: node.metadata?.durationMs }),
        [node.metadata?.durationMs, active, tool?.isManagedBeefTV, tool?.modelOption],
    );

    const handleSubmit = async () => {
        if (!tool || !prompt.trim() || submitting) return;
        setSubmitting(true);
        try {
            await onConfirm(node, {
                modelOption: tool.modelOption,
                prompt: prompt.trim(),
                referenceAudioNodeIds: refAudioIds.filter((id) => readyAudioNodes.some((audio) => audio.id === id)).slice(0, 6),
                outputFormat,
                sampleRate: effectiveSampleRate,
                speed,
                pitch,
                volume,
            });
            onClose();
        } finally {
            setSubmitting(false);
        }
    };

    if (!active) return null;
    return (
        <SoundPanel
            formats={formats} outputFormat={outputFormat} setOutputFormat={setOutputFormat}
            sampleRates={sampleRates} sampleRate={effectiveSampleRate} setSampleRate={setSampleRate}
            costTarget={costTarget} submitting={submitting} onClose={onClose} onSubmit={handleSubmit}
            action="开始配音" disabled={!canSubmit}
        >
            <CanvasMediaToolModelField
                tools={tools}
                selectedModelOption={tool?.modelOption || ""}
                onSelectModelOption={setSelectedModelOption}
                toolLabel="视频配音"
                theme={theme}
            />

            <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">台词与声音指令</span>
                    {prompt.length >= maxPromptChars * 0.8 && (
                        <span className="tabular-nums" style={{ color: theme.node.muted }}>{prompt.length} / {maxPromptChars}</span>
                    )}
                </div>
                <textarea
                    data-canvas-keyboard-scope
                    aria-label="台词与声音指令"
                    rows={2}
                    maxLength={maxPromptChars}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    placeholder="输入台词，可指定角色、音色和情绪"
                    className="thin-scrollbar block w-full resize-none rounded-[var(--r-md)] border bg-transparent px-3 py-2 text-sm leading-5 focus-visible:ring-1 focus-visible:ring-current outline-none"
                    style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                />
            </div>

            {readyAudioNodes.length > 0 && (
                <Select
                    aria-label="参考音色"
                    mode="multiple"
                    maxTagCount="responsive"
                    maxCount={6}
                    allowClear
                    className="w-full"
                    placeholder="参考音色（可选，最多 6 个）"
                    value={refAudioIds.filter((id) => readyAudioNodes.some((audio) => audio.id === id))}
                    onChange={(values) => setRefAudioIds(values.slice(0, 6))}
                    options={readyAudioNodes.map((audioNode) => ({
                        value: audioNode.id,
                        label: audioNode.title || "音频节点",
                    }))}
                />
            )}

            <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                        <span style={{ color: theme.node.muted }}>语速</span>
                        <span className="tabular-nums">{speed}x</span>
                    </div>
                    <input aria-label="语速" type="range" min={0.5} max={2} step={0.05} className="min-w-0 w-full accent-current" value={speed} onChange={(e) => setSpeed(e.target.value)} />
                </div>
                <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                        <span style={{ color: theme.node.muted }}>声调</span>
                        <span className="tabular-nums">{audioPitchLabel(pitch)}</span>
                    </div>
                    <input aria-label="声调" type="range" min={-12} max={12} step={1} className="min-w-0 w-full accent-current" value={pitch} onChange={(e) => setPitch(e.target.value)} />
                </div>
                <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                        <span style={{ color: theme.node.muted }}>音量</span>
                        <span className="tabular-nums">{audioVolumeLabel(volume)}</span>
                    </div>
                    <input aria-label="音量" type="range" min={0.5} max={2} step={0.05} className="min-w-0 w-full accent-current" value={volume} onChange={(e) => setVolume(e.target.value)} />
                </div>
            </div>
        </SoundPanel>
    );
}
