import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ui/base/select";
import { Plus, Trash2, Upload } from "lucide-react";

import { CanvasMediaToolModelField } from "@/components/canvas/canvas-media-tool-model-field";
import { SoundPanel } from "./sound-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { mediaToolCostTarget } from "@/lib/generation-cost-estimate";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import {
    allowedDialogueEnhancementOptions,
    allowedFormatsFromCapability,
    allowedSampleRatesFromCapability,
    listDeclaredMediaTools,
    SEED_AUDIO_TRANSLATION_LANG_CODES,
    translationLanguageLabel,
} from "@/lib/seed-audio-tools";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";

export type VideoTranslationGlossary = { source: string; target: string };

export type VideoTranslationSubmitOptions = {
    modelOption: string;
    targetLanguage: string;
    targetLanguageLabel?: string;
    dialogueEnhancement: string;
    glossaries: VideoTranslationGlossary[];
    subtitleText: string;
    outputFormat: string;
    sampleRate: string;
};

type AuxMode = "none" | "glossaries" | "subtitle";

type VideoTranslationPanelProps = {
    node: CanvasNodeData;
    active: boolean;
    submitting: boolean;
    setSubmitting: (value: boolean) => void;
    onClose: () => void;
    onConfirm: (node: CanvasNodeData, options: VideoTranslationSubmitOptions) => Promise<void> | void;
};

export function VideoTranslationPanel({ node, active, submitting, setSubmitting, onClose, onConfirm }: VideoTranslationPanelProps) {
    const theme = canvasThemes[useActiveTheme()];
    const config = useEffectiveConfig();
    const protocolCatalogVersion = useRuntimeProtocolCatalogVersion();
    const tools = useMemo(
        () => listDeclaredMediaTools(config, "video", "video_translation"),
        [config, protocolCatalogVersion],
    );
    const [selectedModelOption, setSelectedModelOption] = useState("");
    const tool = useMemo(
        () => tools.find((item) => item.modelOption === selectedModelOption) || tools[0] || null,
        [selectedModelOption, tools],
    );
    const formats = useMemo(() => allowedFormatsFromCapability(tool?.capability), [tool?.capability]);
    const sampleRates = useMemo(() => allowedSampleRatesFromCapability(tool?.capability), [tool?.capability]);
    const srtInputRef = useRef<HTMLInputElement>(null);

    const languageOptions = useMemo(() => {
        const declared = tool?.capability.controls?.target_language?.enum;
        const codes = declared?.length ? declared.map(String) : SEED_AUDIO_TRANSLATION_LANG_CODES;
        return codes.map((code) => ({ value: code, label: translationLanguageLabel(code, tool?.capability) }));
    }, [tool]);
    const enhancementOptions = useMemo(() => allowedDialogueEnhancementOptions(tool?.capability), [tool]);

    const [targetLanguage, setTargetLanguage] = useState("en");
    const [dialogueEnhancement, setDialogueEnhancement] = useState("off");
    const [auxMode, setAuxMode] = useState<AuxMode>("none");
    const [glossaries, setGlossaries] = useState<VideoTranslationGlossary[]>([{ source: "", target: "" }]);
    const [subtitleText, setSubtitleText] = useState("");
    const [outputFormat, setOutputFormat] = useState("mp3");
    const [sampleRate, setSampleRate] = useState("44100");

    useEffect(() => {
        const initialTool = tools[0] || null;
        const initialFormats = allowedFormatsFromCapability(initialTool?.capability);
        const initialRates = allowedSampleRatesFromCapability(initialTool?.capability);
        const initialEnhOptions = allowedDialogueEnhancementOptions(initialTool?.capability);
        const initialLangDeclared = initialTool?.capability.controls?.target_language?.enum;
        const initialLangCodes = initialLangDeclared?.length ? initialLangDeclared.map(String) : SEED_AUDIO_TRANSLATION_LANG_CODES;
        const controls = initialTool?.capability.controls;
        const declaredDefaultLang = controls?.target_language?.default ? String(controls.target_language.default) : "";
        const nextLang =
            (declaredDefaultLang && initialLangCodes.includes(declaredDefaultLang) ? declaredDefaultLang : "") ||
            (initialLangCodes.includes("en") ? "en" : initialLangCodes[0] || "en");
        const declaredDefaultEnh = controls?.dialogue_enhancement?.default ? String(controls.dialogue_enhancement.default) : "";
        const nextEnh =
            (declaredDefaultEnh && initialEnhOptions.some((o) => o.value === declaredDefaultEnh) ? declaredDefaultEnh : "") ||
            initialEnhOptions[0]?.value ||
            "off";
        const declaredDefaultFmt = controls?.output_format?.default ? String(controls.output_format.default) : "";
        const nextFmt =
            (declaredDefaultFmt && initialFormats.some((f) => f.value === declaredDefaultFmt) ? declaredDefaultFmt : "") ||
            initialFormats[0]?.value ||
            "mp3";
        const declaredDefaultSR = controls?.sample_rate?.default ? String(controls.sample_rate.default) : "";
        const nextSR =
            (declaredDefaultSR && initialRates.some((r) => String(r) === declaredDefaultSR) ? declaredDefaultSR : "") ||
            (initialRates.includes(44100) ? "44100" : String(initialRates[initialRates.length - 1] || 44100));

        setSelectedModelOption(initialTool?.modelOption || "");
        setTargetLanguage(nextLang);
        setDialogueEnhancement(nextEnh);
        setAuxMode("none");
        setGlossaries([{ source: "", target: "" }]);
        setSubtitleText("");
        setOutputFormat(nextFmt);
        setSampleRate(nextSR);
    }, [node.id]);

    useEffect(() => {
        if (!tool) return;
        if (!languageOptions.some((item) => item.value === targetLanguage)) {
            setTargetLanguage(languageOptions.some((o) => o.value === "en") ? "en" : languageOptions[0]?.value || "en");
        }
        if (!enhancementOptions.some((item) => item.value === dialogueEnhancement)) {
            setDialogueEnhancement(enhancementOptions[0]?.value || "off");
        }
        if (!formats.some((item) => item.value === outputFormat)) {
            setOutputFormat(formats[0]?.value || "mp3");
        }
        if (outputFormat !== "ogg_opus" && !sampleRates.some((item) => String(item) === sampleRate)) {
            setSampleRate(sampleRates.includes(44100) ? "44100" : String(sampleRates[sampleRates.length - 1] || 44100));
        }
    }, [dialogueEnhancement, enhancementOptions, formats, languageOptions, outputFormat, sampleRate, sampleRates, targetLanguage, tool]);

    const effectiveSampleRate = outputFormat === "ogg_opus" ? "48000" : sampleRate;
    const costTarget = useMemo(
        () => mediaToolCostTarget({ modelKey: active && tool?.isManagedBeefTV ? tool.modelOption : undefined, kind: "video", durationMs: node.metadata?.durationMs }),
        [node.metadata?.durationMs, active, tool?.isManagedBeefTV, tool?.modelOption],
    );

    const handleSrtFileChange = async (file?: File) => {
        if (!file) return;
        const text = await file.text();
        setSubtitleText(text.trim());
    };

    const handleSubmit = async () => {
        if (!tool || !targetLanguage || submitting) return;
        const validGlossaries =
            auxMode === "glossaries"
                ? glossaries
                      .map((item) => ({ source: item.source.trim(), target: item.target.trim() }))
                      .filter((item) => item.source.length > 0 && item.target.length > 0)
                : [];
        const validSubtitle = auxMode === "subtitle" ? subtitleText.trim() : "";
        setSubmitting(true);
        try {
            await onConfirm(node, {
                modelOption: tool.modelOption,
                targetLanguage,
                targetLanguageLabel: translationLanguageLabel(targetLanguage, tool.capability),
                dialogueEnhancement,
                glossaries: validGlossaries,
                subtitleText: validSubtitle,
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
            action="开始翻译" disabled={!tool || !targetLanguage} formatLabel="伴随音轨格式"
        >
            <CanvasMediaToolModelField
                tools={tools}
                selectedModelOption={tool?.modelOption || ""}
                onSelectModelOption={setSelectedModelOption}
                toolLabel="视频翻译"
                theme={theme}
            />

            <div className="grid gap-2 @min-[320px]:grid-cols-[minmax(0,1fr)_minmax(0,1.55fr)] @min-[470px]:grid-cols-2">
                <div className="space-y-1.5">
                    <div className="text-xs font-medium">目标语言</div>
                    <Select
                        aria-label="目标语言"
                        showSearch
                        optionFilterProp="label"
                        className="w-full"
                        value={targetLanguage}
                        options={languageOptions}
                        onChange={(val) => setTargetLanguage(String(val))}
                    />
                </div>
                <div className="space-y-1.5">
                    <div className="text-xs font-medium">对白增强</div>
                    <SegmentedControl
                        block
                        size="sm"
                        aria-label="对白增强"
                        value={dialogueEnhancement}
                        options={enhancementOptions}
                        onChange={(val) => setDialogueEnhancement(String(val))}
                    />
                </div>
            </div>

            <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium">翻译辅助</span>
                    <SegmentedControl
                        size="sm"
                        aria-label="翻译辅助"
                        value={auxMode}
                        options={[
                            { label: "无", value: "none" },
                            { label: "术语表", value: "glossaries" },
                            { label: "字幕 SRT", value: "subtitle" },
                        ]}
                        onChange={(val) => setAuxMode(val as AuxMode)}
                    />
                </div>

                {auxMode === "glossaries" ? (
                    <div className="space-y-2 pt-1">
                        {glossaries.map((entry, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                                <Input
                                    data-canvas-keyboard-scope
                                    size="sm"
                                    maxLength={50}
                                    placeholder="原文术语（≤50字）"
                                    value={entry.source}
                                    onKeyDown={(e) => e.stopPropagation()}
                                    onChange={(e) => setGlossaries((prev) => prev.map((row, i) => (i === idx ? { ...row, source: e.target.value } : row)))}
                                />
                                <Input
                                    data-canvas-keyboard-scope
                                    size="sm"
                                    maxLength={50}
                                    placeholder="目标译文（≤50字）"
                                    value={entry.target}
                                    onKeyDown={(e) => e.stopPropagation()}
                                    onChange={(e) => setGlossaries((prev) => prev.map((row, i) => (i === idx ? { ...row, target: e.target.value } : row)))}
                                />
                                <Button
                                    size="sm"
                                    variant="text"
                                    aria-label="删除术语"
                                    icon={<Trash2 className="size-3.5" />}
                                    disabled={glossaries.length <= 1}
                                    onClick={() => setGlossaries((prev) => prev.filter((_, i) => i !== idx))}
                                />
                            </div>
                        ))}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <Button
                                size="sm"
                                variant="dashed"
                                disabled={glossaries.length >= 20}
                                icon={<Plus className="size-3.5" />}
                                onClick={() => setGlossaries((prev) => (prev.length < 20 ? [...prev, { source: "", target: "" }] : prev))}
                            >
                                添加术语
                            </Button>
                            <span className="text-xs tabular-nums" style={{ color: theme.node.muted }}>{glossaries.length} / 20</span>
                        </div>
                    </div>
                ) : null}

                {auxMode === "subtitle" ? (
                    <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <span style={{ color: theme.node.muted }}>目标语言字幕 · UTF-8 · 每段最多 15 秒</span>
                            <Button size="sm" icon={<Upload className="size-3.5" />} onClick={() => srtInputRef.current?.click()}>
                                导入 .srt
                            </Button>
                            <input
                                ref={srtInputRef}
                                type="file"
                                accept=".srt,text/plain"
                                className="hidden"
                                onChange={(e) => {
                                    void handleSrtFileChange(e.target.files?.[0]);
                                    e.target.value = "";
                                }}
                            />
                        </div>
                        <textarea
                            data-canvas-keyboard-scope
                            aria-label="目标字幕 SRT"
                            rows={2}
                            value={subtitleText}
                            onChange={(e) => setSubtitleText(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder={"1\n00:00:00,000 --> 00:00:03,000\nHello, welcome to BeefTV."}
                            className="thin-scrollbar w-full resize-none rounded-[var(--r-md)] border bg-transparent px-3 py-2 font-mono text-xs leading-5 outline-none focus-visible:ring-1 focus-visible:ring-current"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        />
                    </div>
                ) : null}
            </div>
        </SoundPanel>
    );
}
