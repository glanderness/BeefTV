import { Minus, Plus, RotateCcw, Trash2, X } from "lucide-react";

import { CAMERA_ANGLES, CAMERA_MOVES, SHOT_SIZES } from "@/lib/director-v2/presets";
import { DIRECTOR_MAX_DURATION_SEC } from "@/lib/director-v2/compiler";
import type { DirectorShot } from "@/lib/director-v2/types";
import { MULTI_CUT_PRESETS, type MultiCutPresetId } from "@/services/api/director-cloud";
import { CameraMoveGlyph, MultiCutGlyph } from "./director-v2-motion-icons";

type DirectorV2ShotInspectorProps = {
    shot: DirectorShot;
    shotCount: number;
    readOnly: boolean;
    onUpdateShot: (patch: Partial<DirectorShot>) => void;
    onApplyPreset: (presetId: MultiCutPresetId) => void;
    onRemoveShot: () => void;
    onClose: () => void;
};

const FOCAL_LENGTH_OPTIONS = [
    { mm: 24, tag: "广角张力" },
    { mm: 35, tag: "经典叙事" },
    { mm: 50, tag: "自然人像" },
    { mm: 85, tag: "特写压缩" },
] as const;

const MOVE_GROUPS = [
    {
        title: "静止 · 推拉",
        ids: ["static", "dolly_in", "dolly_out", "push_to_closeup"],
    },
    {
        title: "移跟 · 环绕",
        ids: ["truck_left", "truck_right", "orbit_left", "orbit_right", "orbit_180"],
    },
    {
        title: "升降 · 追逐",
        ids: ["crane_up", "crane_down", "handheld", "rear_chase", "low_side_track"],
    },
    {
        title: "高阶 · 穿梭",
        ids: ["orbit_360", "dolly_zoom", "whip_pan", "fpv_dive"],
    },
] as const;

const MOVE_TOOLTIPS: Partial<Record<string, string>> = {
    orbit_360: "镜头绕主体完整旋转一圈（360°），适合高潮动作或产品环拍",
    dolly_zoom: "人物占比基本不变，背景骤然压缩拉远，营造强烈眩晕或压迫感",
    whip_pan: "镜头从侧方快速横甩切入目标，带来利落的节奏转折",
    fpv_dive: "从高空斜向俯冲穿入近景，带轻微压弯倾斜感",
};

export function DirectorV2ShotInspector({
    shot,
    shotCount,
    readOnly,
    onUpdateShot,
    onApplyPreset,
    onRemoveShot,
    onClose,
}: DirectorV2ShotInspectorProps) {
    const activeFocal = Math.round(shot.focalLengthMm || 35);
    const activeDuration = Math.max(1, Math.min(DIRECTOR_MAX_DURATION_SEC, Math.round(shot.durationSec || 5)));

    return (
        <div
            data-testid="director-v2-shot-inspector"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-enter mb-2 flex w-[min(700px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            {/* Header: Shot Name + Duration Stepper + Camera Override Reset + Remove/Close */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-semibold">镜头取景参数 · {shot.name || "当前镜"}</span>
                    <div
                        className="flex items-center gap-1 rounded-full px-1.5 py-0.5"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <button
                            type="button"
                            aria-label="减少镜头时长"
                            disabled={readOnly || activeDuration <= 1}
                            onClick={() => onUpdateShot({ durationSec: Math.max(1, activeDuration - 1) })}
                            className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-35"
                        >
                            <Minus className="size-3" />
                        </button>
                        <span className="director-tabular min-w-[34px] text-center text-[11px] font-medium">
                            {activeDuration}s
                        </span>
                        <button
                            type="button"
                            aria-label="增加镜头时长"
                            disabled={readOnly || activeDuration >= DIRECTOR_MAX_DURATION_SEC}
                            onClick={() => onUpdateShot({ durationSec: Math.min(DIRECTOR_MAX_DURATION_SEC, activeDuration + 1) })}
                            className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-35"
                        >
                            <Plus className="size-3" />
                        </button>
                    </div>
                    {shot.cameraOverride || (shot.cameraKeyframes?.length ?? 0) >= 2 ? (
                        <button
                            type="button"
                            disabled={readOnly}
                            onClick={() => onUpdateShot({ cameraOverride: undefined, cameraKeyframes: undefined })}
                            className="director-btn-spring inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium disabled:opacity-45"
                            style={{ borderColor: "var(--director-glass-border-strong)", background: "var(--director-chip-bg)" }}
                        >
                            <RotateCcw className="size-3" />
                            <span>还原预设机位</span>
                        </button>
                    ) : null}
                </div>

                <div className="flex items-center gap-1.5">
                    {shotCount > 1 ? (
                        <button
                            type="button"
                            aria-label="删除当前镜头"
                            disabled={readOnly}
                            onClick={onRemoveShot}
                            className="director-btn-spring inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[11px] text-red-600 hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400"
                        >
                            <Trash2 className="size-3" />
                            <span>删镜</span>
                        </button>
                    ) : null}
                    <button
                        type="button"
                        aria-label="收起镜头参数"
                        onClick={onClose}
                        className="director-btn-spring grid size-6 place-items-center rounded-full"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            </div>

            {/* Focal Length Ruler */}
            <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    光学焦段
                </span>
                <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="焦段">
                    {FOCAL_LENGTH_OPTIONS.map((item) => {
                        const active = activeFocal === item.mm;
                        return (
                            <button
                                key={item.mm}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly}
                                onClick={() => onUpdateShot({ focalLengthMm: item.mm })}
                                className="director-btn-spring flex items-center justify-between rounded-xl border px-2.5 py-1.5 text-[11px] disabled:opacity-45"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                }}
                            >
                                <span className="director-tabular font-semibold">{item.mm}mm</span>
                                <span className="opacity-75">{item.tag}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Shot Size & Angle */}
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                        景别
                    </span>
                    <div className="flex flex-wrap gap-1" role="group" aria-label="景别">
                        {SHOT_SIZES.map((s) => {
                            const active = shot.shotSize === s.id;
                            return (
                                <button
                                    key={s.id}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={readOnly}
                                    onClick={() => onUpdateShot({ shotSize: s.id, cameraOverride: undefined, cameraKeyframes: undefined })}
                                    className="director-btn-spring h-7 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                    style={{
                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                        background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                        color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                    }}
                                >
                                    {s.label}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                        机位角度
                    </span>
                    <div className="flex flex-wrap gap-1" role="group" aria-label="角度">
                        {CAMERA_ANGLES.map((a) => {
                            const active = shot.angle === a.id;
                            return (
                                <button
                                    key={a.id}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={readOnly}
                                    onClick={() => onUpdateShot({ angle: a.id, cameraOverride: undefined, cameraKeyframes: undefined })}
                                    className="director-btn-spring h-7 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                    style={{
                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                        background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                        color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                    }}
                                >
                                    {a.label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* Visual Camera Move Cards */}
            <div className="flex flex-col gap-1.5">
                <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    运镜轨迹（图示直选）
                </span>
                <div className="flex flex-col gap-1.5" role="group" aria-label="运镜">
                    {MOVE_GROUPS.map((grp) => (
                        <div key={grp.title} className="flex flex-wrap items-center gap-1">
                            <span
                                className="w-16 shrink-0 text-[11px]"
                                style={{ color: "var(--director-hud-faint)" }}
                            >
                                {grp.title}
                            </span>
                            {grp.ids.map((id) => {
                                const move = CAMERA_MOVES.find((m) => m.id === id);
                                if (!move) return null;
                                const active = shot.cameraMove === move.id;
                                return (
                                    <button
                                        key={move.id}
                                        type="button"
                                        aria-pressed={active}
                                        title={MOVE_TOOLTIPS[move.id] || move.label}
                                        disabled={readOnly}
                                        onClick={() => onUpdateShot({ cameraMove: move.id, cameraKeyframes: undefined })}
                                        className="director-btn-spring inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                    >
                                        <CameraMoveGlyph moveId={move.id} className="size-3.5 shrink-0 opacity-85" />
                                        <span>{move.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    ))}
                </div>
            </div>

            {/* Visual Multi-Cut Preset Cards */}
            <div
                className="flex flex-col gap-1.5 border-t pt-2.5"
                style={{ borderColor: "var(--director-glass-border)" }}
            >
                <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                    一键套用多镜模板
                </span>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="group" aria-label="套用多镜模板">
                    {MULTI_CUT_PRESETS.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            disabled={readOnly}
                            onClick={() => onApplyPreset(preset.id)}
                            className="director-btn-spring flex flex-col items-start gap-0.5 rounded-xl border px-2.5 py-2 text-left hover:border-[var(--director-glass-border-strong)] disabled:opacity-45"
                            style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                        >
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                                <MultiCutGlyph presetId={preset.id} className="h-3.5 w-5 shrink-0 opacity-80" />
                                <span>{preset.label}</span>
                            </span>
                            <span className="text-[11px] leading-snug" style={{ color: "var(--director-hud-muted)" }}>
                                {preset.summary}
                            </span>
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}
