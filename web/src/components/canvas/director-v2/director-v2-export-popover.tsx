import { Film, Layers, Loader2 } from "lucide-react";

import type { CloudPrevisModelId } from "@/services/api/director-cloud";
import { formatPrevisTier, useAvailablePrevisModels } from "./director-v2-cloud-panels";

type DirectorV2ExportPopoverProps = {
    shotCount: number;
    totalDurationSec: number;
    exportSequence: boolean;
    exporting: boolean;
    readOnly: boolean;
    previsModel: CloudPrevisModelId;
    onChangePrevisModel: (model: CloudPrevisModelId) => void;
    onToggleExportSequence: (next: boolean) => void;
    onExportLocalDrafts: () => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
};

export function DirectorV2ExportPopover({
    shotCount,
    totalDurationSec,
    exportSequence,
    exporting,
    readOnly,
    previsModel,
    onChangePrevisModel,
    onToggleExportSequence,
    onExportLocalDrafts,
    onCreateCloudPrevisDraft,
}: DirectorV2ExportPopoverProps) {
    const previsModels = useAvailablePrevisModels();
    return (
        <div
            data-testid="director-v2-export-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full right-0 z-[var(--z-popover)] mt-2 flex w-[min(368px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            {/* Primary Free Local White-Model Flow */}
            <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                        <Layers className="size-3.5" />
                        <span>本地 3D 白模出片草稿</span>
                    </span>
                    <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                    >
                        ¥0 免费导出
                    </span>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--director-hud-muted)" }}>
                    自动导出 3D 首尾帧 + 24fps 白模视频，并排好「精修首帧 → 电影成片」全部连线。
                </p>

                {shotCount > 1 ? (
                    <div
                        className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <div className="flex flex-col">
                            <span className="text-[12px] font-medium">连贯多镜导出</span>
                            <span className="director-tabular text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                                {exportSequence ? `${shotCount} 镜连贯 · 共 ${Math.round(totalDurationSec)}s` : "仅导出当前选中单镜"}
                            </span>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={exportSequence}
                            aria-label="导出连贯多镜头成片"
                            disabled={readOnly}
                            onClick={() => onToggleExportSequence(!exportSequence)}
                            className="director-switch disabled:opacity-40"
                        >
                            <span className="director-switch-knob" />
                        </button>
                    </div>
                ) : null}

                <button
                    type="button"
                    disabled={readOnly || exporting}
                    onClick={onExportLocalDrafts}
                    className="director-btn-spring inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-full text-[12px] font-semibold disabled:opacity-45"
                    style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                >
                    {exporting ? <Loader2 className="size-3.5 animate-spin" /> : null}
                    <span>{exporting ? "正在渲染白模草稿…" : "立即导出到画布"}</span>
                </button>
            </div>

            {/* AI Dynamic Previs Closed Loop */}
            {onCreateCloudPrevisDraft ? (
                <div
                    className="flex flex-col gap-2 border-t pt-3"
                    style={{ borderColor: "var(--director-glass-border)" }}
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                            <Film className="size-3.5" />
                            <span>AI 动态预演</span>
                        </span>
                        <span className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                            复杂动作 / 大动态
                        </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                        {previsModels.map((m) => {
                            const active = previsModel === m.id;
                            const tier = formatPrevisTier(m);
                            return (
                                <button
                                    key={m.id}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={readOnly}
                                    onClick={() => onChangePrevisModel(m.id)}
                                    title={m.label}
                                    className="director-btn-spring flex flex-col items-center rounded-lg border px-1.5 py-1.5 text-[11px] disabled:opacity-45"
                                    style={{
                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                        background: active ? "var(--director-chip-hover)" : "transparent",
                                    }}
                                >
                                    <span className="font-semibold">{tier.title}</span>
                                    <span style={{ color: "var(--director-hud-muted)" }}>{tier.sub}</span>
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => onCreateCloudPrevisDraft(previsModel)}
                        className="director-btn-spring inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl border px-2.5 text-[12px] font-medium disabled:opacity-45"
                        style={{
                            borderColor: "var(--director-glass-border-strong)",
                            background: "var(--director-chip-bg)",
                        }}
                    >
                        <Film className="size-3.5" />
                        <span>生成动态预演草稿</span>
                    </button>
                </div>
            ) : null}
        </div>
    );
}
