import { useEffect, useMemo, useState } from "react";

import { CanvasMediaToolModelField } from "@/components/canvas/canvas-media-tool-model-field";
import { SoundPanel } from "./sound-panel";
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
import type { CanvasNodeData } from "@/types/canvas";

export type AudioStemSeparationSubmitOptions = {
    modelOption: string;
    prompt: string;
    outputFormat: string;
    sampleRate: string;
};

type StemSeparationPanelProps = {
    node: CanvasNodeData;
    active: boolean;
    submitting: boolean;
    setSubmitting: (value: boolean) => void;
    onClose: () => void;
    onConfirm: (node: CanvasNodeData, options: AudioStemSeparationSubmitOptions) => Promise<void> | void;
};

export function StemSeparationPanel({ node, active, submitting, setSubmitting, onClose, onConfirm }: StemSeparationPanelProps) {
    const theme = canvasThemes[useActiveTheme()];
    const config = useEffectiveConfig();
    const protocolCatalogVersion = useRuntimeProtocolCatalogVersion();
    const tools = useMemo(
        () => listDeclaredMediaTools(config, "audio", "stem_separation"),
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

    const [prompt, setPrompt] = useState("");
    const [outputFormat, setOutputFormat] = useState("mp3");
    const [sampleRate, setSampleRate] = useState("44100");

    useEffect(() => {
        const initialTool = tools[0] || null;
        const initialFormats = allowedFormatsFromCapability(initialTool?.capability);
        const initialRates = allowedSampleRatesFromCapability(initialTool?.capability);
        setSelectedModelOption(initialTool?.modelOption || "");
        setPrompt("");
        setOutputFormat(initialFormats[0]?.value || "mp3");
        setSampleRate(initialRates.includes(44100) ? "44100" : String(initialRates[initialRates.length - 1] || 44100));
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
    const costTarget = useMemo(
        () => mediaToolCostTarget({ modelKey: active && tool?.isManagedBeefTV ? tool.modelOption : undefined, kind: "audio", durationMs: node.metadata?.durationMs }),
        [node.metadata?.durationMs, active, tool?.isManagedBeefTV, tool?.modelOption],
    );

    const handleSubmit = async () => {
        if (!tool || submitting) return;
        setSubmitting(true);
        try {
            await onConfirm(node, {
                modelOption: tool.modelOption,
                prompt: prompt.trim(),
                outputFormat,
                sampleRate: effectiveSampleRate,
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
            action="开始分离" disabled={!tool}
        >
            <CanvasMediaToolModelField
                tools={tools}
                selectedModelOption={tool?.modelOption || ""}
                onSelectModelOption={setSelectedModelOption}
                toolLabel="人声分离"
                theme={theme}
            />

            <div className="flex grow flex-col gap-1">
                <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">分轨指令（可选）</span>
                    {prompt.length >= maxPromptChars * 0.8 && (
                        <span className="tabular-nums" style={{ color: theme.node.muted }}>{prompt.length} / {maxPromptChars}</span>
                    )}
                </div>
                <textarea
                    data-canvas-keyboard-scope
                    aria-label="分轨指令"
                    rows={2}
                    maxLength={maxPromptChars}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    placeholder="默认分离人声、音效和背景音乐"
                    className="thin-scrollbar block w-full grow resize-none rounded-[var(--r-md)] border bg-transparent px-3 py-2 text-sm leading-5 focus-visible:ring-1 focus-visible:ring-current outline-none"
                    style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                />
            </div>
        </SoundPanel>
    );
}
