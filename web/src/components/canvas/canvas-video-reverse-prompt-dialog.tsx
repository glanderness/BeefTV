import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ui/base/select";
import { Sparkles, WandSparkles } from "lucide-react";

import { Switch } from "@/components/ui/base/switch";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import { canvasThemes } from "@/lib/canvas-theme";
import {
    buildReverseTargetModelOptions,
    defaultReverseTargetModel,
    FACT_OUTPUT_MODE_OPTIONS,
    inferTargetDialectFamily,
    reverseTargetModelDisplayName,
    targetModelDialectHint,
} from "@/lib/canvas/video-reverse-prompt";
import { resolveConfiguredVideoReviewModel } from "@/lib/media-review-model";
import { navigateToSettings } from "@/lib/settings-navigation";
import type { FactOutputMode } from "@/services/api/operations";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { modelDisplayName, useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";

export type VideoReversePromptSubmitOptions = {
    outputMode: FactOutputMode;
    targetModel: string;
    includeNegative: boolean;
    includeAudio: boolean;
    separateLocks: boolean;
    preserveComposition?: boolean;
    replacementSubject?: string;
    replacementSetting?: string;
};

type CanvasVideoReversePromptDialogProps = {
    node: CanvasNodeData;
    open: boolean;
    onClose: () => void;
    onConfirm: (node: CanvasNodeData, options: VideoReversePromptSubmitOptions) => Promise<void> | void;
    onFallbackLegacy?: (node: CanvasNodeData) => void;
};

export function CanvasVideoReversePromptDialog({
    node,
    open,
    onClose,
    onConfirm,
    onFallbackLegacy,
}: CanvasVideoReversePromptDialogProps) {
    const theme = canvasThemes[useActiveTheme()];
    const config = useEffectiveConfig();

    const targetOptions = useMemo(() => buildReverseTargetModelOptions(config), [config]);
    const defaultTarget = useMemo(() => defaultReverseTargetModel(config), [config]);
    const defaultTargetRef = useRef(defaultTarget);
    defaultTargetRef.current = defaultTarget;
    const reviewModel = useMemo(() => resolveConfiguredVideoReviewModel(config), [config]);
    const hasVideoReviewModel = Boolean(reviewModel);

    const [outputMode, setOutputMode] = useState<FactOutputMode>("video_prompt");
    const [targetModel, setTargetModel] = useState<string>(defaultTarget);
    const [includeNegative, setIncludeNegative] = useState(true);
    const [includeAudio, setIncludeAudio] = useState(true);
    const [separateLocks, setSeparateLocks] = useState(true);
    const [preserveComposition, setPreserveComposition] = useState(false);
    const [replacementSubject, setReplacementSubject] = useState("");
    const [replacementSetting, setReplacementSetting] = useState("");

    useEffect(() => {
        if (!open) return;
        setOutputMode("video_prompt");
        setTargetModel(defaultTargetRef.current);
        setIncludeNegative(true);
        setIncludeAudio(true);
        setSeparateLocks(true);
        setPreserveComposition(false);
        setReplacementSubject("");
        setReplacementSetting("");
    }, [open, node.id]);

    const targetSelectOptions = useMemo(() => {
        const mapped = targetOptions.map((opt) => ({
            value: opt.value,
            label: opt.configured ? `${opt.label}（已启用）` : opt.label,
        }));
        const currentValue = targetModel.trim();
        if (currentValue && !mapped.some((item) => item.value === currentValue)) {
            mapped.unshift({
                value: currentValue,
                label: reverseTargetModelDisplayName(config, currentValue) || currentValue,
            });
        }
        return mapped;
    }, [config, targetModel, targetOptions]);
    const dialectFamily = inferTargetDialectFamily(targetModel);
    const showTargetModel = outputMode === "video_prompt" || outputMode === "frame_and_video";
    const showReplacementInput =
        showTargetModel && (dialectFamily === "happywan" || dialectFamily === "minimax-h3" || dialectFamily === "seedance-2.5");
    const dialectHint = targetModelDialectHint(targetModel);

    const handleSubmit = () => {
        if (!hasVideoReviewModel) return;
        const payload: VideoReversePromptSubmitOptions = {
            outputMode,
            targetModel,
            includeNegative,
            includeAudio,
            separateLocks,
            preserveComposition: showTargetModel && preserveComposition ? true : undefined,
            replacementSubject: showReplacementInput ? replacementSubject.trim() || undefined : undefined,
            replacementSetting: showReplacementInput ? replacementSetting.trim() || undefined : undefined,
        };
        // Immediately close the modal so the canvas loading node carries progress instead of blocking the screen.
        onClose();
        void onConfirm(node, payload);
    };

    const durationSec = node.metadata?.durationMs ? Math.round(node.metadata.durationMs / 1000) : 0;

    return (
        <AppModal
            stageDocked
            variant="form"
            open={open}
            onCancel={onClose}
            title={
                <span className="inline-flex items-center gap-2">
                    <WandSparkles className="size-4" />
                    <span>视频反推提示词</span>
                </span>
            }
            width={600}
            footer={
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5 text-xs" style={{ color: theme.node.muted }}>
                        {hasVideoReviewModel ? (
                            <span className="truncate">解析引擎：{modelDisplayName(config, reviewModel) || reviewModel}</span>
                        ) : (
                            <button
                                type="button"
                                className="underline transition-opacity hover:opacity-80"
                                style={{ color: theme.node.muted }}
                                onClick={() => {
                                    onClose();
                                    navigateToSettings({ section: "models" });
                                }}
                            >
                                未配置视频理解模型，前往设置
                            </button>
                        )}
                        {onFallbackLegacy ? (
                            <button
                                type="button"
                                className="shrink-0 underline transition-opacity hover:opacity-80"
                                style={{ color: theme.node.muted }}
                                onClick={() => {
                                    onClose();
                                    onFallbackLegacy(node);
                                }}
                            >
                                自定义提示词模式
                            </button>
                        ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                        <Button variant="text" onClick={onClose}>
                            取消
                        </Button>
                        <Button
                            variant="primary"
                            icon={<Sparkles className="size-3.5" />}
                            disabled={!hasVideoReviewModel}
                            onClick={handleSubmit}
                        >
                            开始反推
                        </Button>
                    </div>
                </div>
            }
        >
            <div data-canvas-keyboard-scope className="space-y-4 text-xs" style={{ color: theme.node.text }}>
                <p className="leading-relaxed" style={{ color: theme.node.muted }}>
                    <strong className="font-medium" style={{ color: theme.node.text }}>首次提取会调用视频理解模型计费</strong>
                    （最长 180 秒；桌面版自动在本地测切点，网页版由云端分析）。提取完成后，结果节点顶部可
                    <strong className="mx-0.5 font-medium" style={{ color: theme.node.text }}>¥0 秒切</strong>
                    任意输出形态与目标生成模型。
                    {durationSec > 180 ? ` 当前视频约 ${durationSec} 秒，将优先解析前 180 秒核心内容。` : ""}
                </p>

                {!hasVideoReviewModel ? (
                    <div
                        className="rounded-[var(--r-md)] border px-3 py-2.5 text-xs leading-relaxed"
                        style={{ borderColor: theme.node.edge, background: theme.node.panel, color: theme.node.muted }}
                    >
                        当前工作区尚未启用支持视频理解的多模态模型：可同步 BeefTV 官方算力目录（如 <code className="font-mono">qwen3.8-omni-flash</code>），或在「设置 → 模型与渠道」为任意自定义文本模型勾选「视频」多模态输入能力后设为默认多模态模型。
                    </div>
                ) : null}

                <div className="space-y-1.5">
                    <div className="text-xs font-medium">输出形态</div>
                    <div className="grid gap-2 sm:grid-cols-2">
                        {FACT_OUTPUT_MODE_OPTIONS.map((item, index) => {
                            const active = outputMode === item.value;
                            const isFullRow = FACT_OUTPUT_MODE_OPTIONS.length % 2 === 1 && index === FACT_OUTPUT_MODE_OPTIONS.length - 1;
                            return (
                                <button
                                    key={item.value}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => setOutputMode(item.value)}
                                    className={`rounded-[var(--r-md)] border px-3 py-2 text-left transition-colors${isFullRow ? " sm:col-span-2" : ""}`}
                                    style={{
                                        background: active ? theme.accent.primarySoft : theme.node.panel,
                                        borderColor: active ? theme.accent.primary : theme.node.edge,
                                        color: theme.node.text,
                                    }}
                                >
                                    <div className="text-xs font-medium" style={{ color: active ? theme.accent.primary : theme.node.text }}>
                                        {item.label}
                                    </div>
                                    <div className="mt-0.5 text-[11px] leading-snug" style={{ color: theme.node.muted }}>
                                        {item.description}
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {showTargetModel ? (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium">目标生成模型</span>
                            <span className="text-[11px]" style={{ color: theme.node.muted }}>
                                自动适配时长分段与写法
                            </span>
                        </div>
                        <Select
                            className="w-full"
                            value={targetModel}
                            onChange={(value) => setTargetModel(String(value))}
                            options={targetSelectOptions}
                        />
                        <p className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                            {dialectHint}
                        </p>
                    </div>
                ) : null}

                {showReplacementInput ? (
                    <div className="space-y-1.5">
                        <div className="text-xs font-medium">
                            {dialectFamily === "minimax-h3"
                                ? "替换目标（可选 · H3 Ref2VA / 同机位重绘）"
                                : dialectFamily === "seedance-2.5"
                                  ? "替换目标（可选 · Seedance 2.5 全能参考）"
                                  : "替换目标（可选 · 仅换人走元素替换，填新场景自动切全能参考）"}
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                            <Input
                                aria-label="替换主角或商品"
                                value={replacementSubject}
                                onChange={(event) => setReplacementSubject(event.target.value)}
                                onKeyDown={(event) => event.stopPropagation()}
                                placeholder="替换主角/商品（如：穿玄铁甲的赛博侠客）"
                            />
                            <Input
                                aria-label="换新场景或画风"
                                value={replacementSetting}
                                onChange={(event) => setReplacementSetting(event.target.value)}
                                onKeyDown={(event) => event.stopPropagation()}
                                placeholder="换新场景/画风（选填，如：雨夜古阁）"
                            />
                        </div>
                    </div>
                ) : null}

                {outputMode !== "fact_json" ? (
                    <div
                        className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] border px-3.5 py-2.5"
                        style={{ background: theme.node.panel, borderColor: theme.node.edge }}
                    >
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs" title="自动补充无字幕、无水印等负向约束">
                            <Switch size="sm" checked={includeNegative} onChange={setIncludeNegative} />
                            <span>负向与零字幕</span>
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs" title="保留提取到的音效与配乐描述；关闭后仅输出纯画面提示词">
                            <Switch size="sm" checked={includeAudio} onChange={setIncludeAudio} />
                            <span>包含音效与配乐</span>
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs" title="把角色、场景与风格拆成独立锁定块，便于逐项核对和修改">
                            <Switch size="sm" checked={separateLocks} onChange={setSeparateLocks} />
                            <span>独立角色/场景锁</span>
                        </label>
                        {showTargetModel ? (
                            <label className="inline-flex cursor-pointer items-center gap-2 text-xs" title="按同机位重绘首帧图转视频（I2VA）；开启后不再自动连入原视频直连">
                                <Switch size="sm" checked={preserveComposition} onChange={setPreserveComposition} />
                                <span>同机位重绘首帧</span>
                            </label>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </AppModal>
    );
}
