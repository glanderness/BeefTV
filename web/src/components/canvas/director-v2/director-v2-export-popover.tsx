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
            className="director-glass-panel director-popover-down absolute top-full right-0 z-[var(--z-popover)] mt-2 flex w-[min(384px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            {/* Route 1: Primary Free Local White-Model Export */}
            <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                        <Layers className="size-3.5" />
                        <span>本地 3D 白模草稿</span>
                    </span>
                    <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                        style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                    >
                        ¥0 免费导出
                    </span>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--director-hud-muted)" }}>
                    免费导出 3D 首尾帧与 30fps MP4 白模运镜视频到画布，并自动连好草稿节点；回画布可先花几毛钱精修首帧验脸，再手动或直接让右侧助手出正片。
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
                    <span>{exporting ? "正在渲染白模草稿…" : "立即免费导出到画布"}</span>
                </button>
            </div>

            {/* Route 2: Cloud AI Dynamic Previs (WAND Previs — single canonical entry) */}
            {onCreateCloudPrevisDraft ? (
                <div
                    data-testid="director-v2-previs-panel"
                    className="flex flex-col gap-2 border-t pt-3"
                    style={{ borderColor: "var(--director-glass-border)" }}
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                            <Film className="size-3.5" />
                            <span>云端 AI 动态预演</span>
                        </span>
                        <span
                            className="rounded-full px-2 py-0.5 text-[11px]"
                            style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                        >
                            付费 · 生成 720p 视频
                        </span>
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: "var(--director-hud-muted)" }}>
                        适合武打、腾空、巨兽等复杂大动态：由云端 WAND Previs 直接生成整段 720p 动态白模视频，并在画布排好后续精修连线（在画布点生成后按实耗结算）。
                    </p>

                    <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="AI 动态预演档位">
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
                                    className="director-btn-spring flex flex-col items-center rounded-xl border px-1.5 py-1.5 text-[11px] disabled:opacity-45"
                                    style={{
                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                        background: active ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                                    }}
                                >
                                    <span className="font-semibold">{tier.title}</span>
                                    <span className="director-tabular" style={{ color: "var(--director-hud-muted)" }}>
                                        {tier.priceHint}
                                    </span>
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
                        <span>在画布创建预演视频草稿（暂不扣费）</span>
                    </button>
                </div>
            ) : null}
        </div>
    );
}
