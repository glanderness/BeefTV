import { Select } from "@/components/ui/base/select";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/base/buttons";
import { GenerationCostBadge } from "@/components/generation/generation-cost-badge";
import { audioSampleRateLabel } from "@/lib/audio-generation";
import type { CostEstimateTarget } from "@/services/api/cost-estimate";

type Props = {
    children: ReactNode;
    formats: {label: string; value: string}[];
    outputFormat: string;
    setOutputFormat: (value: string) => void;
    sampleRates: number[];
    sampleRate: string;
    setSampleRate: (value: string) => void;
    costTarget: CostEstimateTarget | null;
    submitting: boolean;
    disabled: boolean;
    onClose: () => void;
    onSubmit: () => Promise<void>;
    action: string;
    formatLabel?: string;
};

export function SoundPanel({ children, formats, outputFormat, setOutputFormat, sampleRates, sampleRate, setSampleRate, costTarget, submitting, disabled, onClose, onSubmit, action, formatLabel = "输出格式" }: Props) {
    const [error, setError] = useState("");
    const opus = outputFormat === "ogg_opus";
    return (
        // Reserve the basic controls' height across video tabs, but keep audio-only separation compact.
        <div className="flex min-h-0 grow flex-col gap-2 not-only:min-h-[170px] @min-[470px]:gap-3 @min-[470px]:not-only:min-h-[182px]">
            <div className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5 @min-[470px]:gap-3">
                {children}
                {error && <span role="alert" className="break-words text-[var(--status-error)]">{error}</span>}
            </div>
            <div className="shrink-0 flex flex-wrap items-center gap-2 border-t pt-2.5" style={{ borderColor: "var(--user-border)" }}>
                <div className="flex max-w-full items-center gap-1" role="group" aria-label="音频输出">
                    <Select
                        aria-label={formatLabel} title={formatLabel} size="small" popupMatchSelectWidth={false}
                        value={outputFormat} options={formats} onChange={(next) => {
                            setOutputFormat(next);
                            if (next === "ogg_opus") setSampleRate("48000");
                        }}
                    />
                    <Select
                        aria-label="采样率" title="采样率" size="small" popupMatchSelectWidth={false}
                        disabled={opus} value={sampleRate} onChange={setSampleRate}
                        options={(opus ? [48000] : sampleRates).map((sr) => ({ value: String(sr), label: audioSampleRateLabel(sr) }))}
                    />
                </div>
                <GenerationCostBadge target={costTarget} className="text-xs font-medium" />
                <div className="ml-auto flex items-center gap-2">
                    <Button variant="text" onClick={onClose} disabled={submitting}>取消</Button>
                    <Button variant="primary" loading={submitting} disabled={disabled} onClick={() => {
                        setError("");
                        void onSubmit().catch((err) => setError(err instanceof Error ? err.message : "提交失败，请重试"));
                    }}>{action}</Button>
                </div>
            </div>
        </div>
    );
}
