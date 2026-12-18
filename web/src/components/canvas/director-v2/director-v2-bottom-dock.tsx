import { useRef, useState } from "react";
import { Pause, Play, Plus, SlidersHorizontal, Users } from "lucide-react";

import { COLOR_TAG_HEX } from "@/lib/director-v2/presets";
import type { CompiledCastMember, DirectorShot } from "@/lib/director-v2/types";

type DirectorV2BottomDockProps = {
    shots: DirectorShot[];
    activeShotId: string;
    activeShot?: DirectorShot;
    cast: CompiledCastMember[];
    playheadSec: number;
    playing: boolean;
    readOnly: boolean;
    shotInspectorOpen: boolean;
    actorBarOpen: boolean;
    onTogglePlay: () => void;
    onScrub: (timeSec: number) => void;
    onSelectShot: (shotId: string) => void;
    onToggleShotInspector: () => void;
    onAddShot: () => void;
    onToggleActorBar: () => void;
};

export function DirectorV2BottomDock({
    shots,
    activeShotId,
    activeShot,
    cast,
    playheadSec,
    playing,
    readOnly,
    shotInspectorOpen,
    actorBarOpen,
    onTogglePlay,
    onScrub,
    onSelectShot,
    onToggleShotInspector,
    onAddShot,
    onToggleActorBar,
}: DirectorV2BottomDockProps) {
    const trackRef = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);

    const dur = Math.max(1, activeShot?.durationSec || 5);
    const progressPct = Math.max(0, Math.min(100, (playheadSec / dur) * 100));

    const scrubFromClientX = (clientX: number) => {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        onScrub(+(ratio * dur).toFixed(2));
    };

    return (
        <div
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-pill relative z-[4] flex w-[min(680px,100%)] flex-col gap-2 rounded-2xl px-3 py-2 text-[12px]"
        >
            {/* Row 1: Play + Custom Spring Scrubber Timeline */}
            {activeShot ? (
                <div className="flex items-center gap-3">
                    <button
                        type="button"
                        aria-label={playing ? "暂停预演" : "播放 24fps 运镜预演"}
                        onClick={onTogglePlay}
                        className="director-btn-spring grid size-7 shrink-0 place-items-center rounded-full"
                        style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                    >
                        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5 translate-x-[0.5px]" />}
                    </button>

                    <div
                        ref={trackRef}
                        role="slider"
                        tabIndex={0}
                        aria-label="运镜时间轴"
                        aria-valuemin={0}
                        aria-valuemax={dur}
                        aria-valuenow={+playheadSec.toFixed(1)}
                        data-dragging={dragging ? "true" : "false"}
                        onPointerDown={(e) => {
                            setDragging(true);
                            trackRef.current?.setPointerCapture(e.pointerId);
                            scrubFromClientX(e.clientX);
                        }}
                        onPointerMove={(e) => {
                            if (!dragging) return;
                            scrubFromClientX(e.clientX);
                        }}
                        onPointerUp={(e) => {
                            if (dragging && trackRef.current?.hasPointerCapture(e.pointerId)) {
                                trackRef.current.releasePointerCapture(e.pointerId);
                            }
                            setDragging(false);
                        }}
                        onPointerCancel={(e) => {
                            if (dragging && trackRef.current?.hasPointerCapture(e.pointerId)) {
                                trackRef.current.releasePointerCapture(e.pointerId);
                            }
                            setDragging(false);
                        }}
                        onKeyDown={(e) => {
                            if (e.key === "ArrowLeft") {
                                e.preventDefault();
                                onScrub(Math.max(0, +(playheadSec - 0.2).toFixed(2)));
                            } else if (e.key === "ArrowRight") {
                                e.preventDefault();
                                onScrub(Math.min(dur, +(playheadSec + 0.2).toFixed(2)));
                            }
                        }}
                        className="director-scrubber flex h-6 flex-1 cursor-pointer items-center"
                    >
                        <div className="director-scrubber-track w-full">
                            <div
                                className="h-full rounded-full"
                                style={{ width: `${progressPct}%`, background: "var(--director-scrubber-fill)" }}
                            />
                            <span className="director-scrubber-thumb" style={{ left: `${progressPct}%` }} />
                        </div>
                    </div>

                    <span
                        className="director-tabular w-20 shrink-0 text-right font-mono text-[11px]"
                        style={{ color: "var(--director-hud-muted)" }}
                    >
                        {playheadSec.toFixed(1)}s / {dur.toFixed(1)}s
                    </span>
                </div>
            ) : null}

            {/* Row 2: Minimal Storyboard Strip + Shot Inspector Toggle + Cast Drawer Toggle + Quick Agent */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {shots.map((shot, idx) => {
                        const active = shot.id === activeShotId;
                        return (
                            <button
                                key={shot.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                    if (active) onToggleShotInspector();
                                    else onSelectShot(shot.id);
                                }}
                                className="director-btn-spring director-tabular inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                }}
                                title={active ? "点击展开或收起镜头参数" : "切换到该镜头"}
                            >
                                <span>{shot.name || `镜 ${idx + 1}`}</span>
                                <span className="opacity-70">{Math.round(shot.durationSec)}s</span>
                            </button>
                        );
                    })}

                    <button
                        type="button"
                        disabled={readOnly}
                        onClick={onAddShot}
                        className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border border-dashed px-2 text-[11px] font-medium hover:border-[var(--director-glass-border-strong)] disabled:opacity-40"
                        style={{ borderColor: "var(--director-glass-border)", color: "var(--director-hud-muted)" }}
                        title="新增一段分镜"
                    >
                        <Plus className="size-3" />
                        <span>加一镜</span>
                    </button>

                    <button
                        type="button"
                        aria-expanded={shotInspectorOpen}
                        aria-label="调整镜头参数"
                        onClick={onToggleShotInspector}
                        className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[12px] font-medium"
                        style={{
                            borderColor: shotInspectorOpen ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                            background: shotInspectorOpen ? "var(--director-chip-hover)" : "transparent",
                        }}
                    >
                        <SlidersHorizontal className="size-3.5" />
                        <span>镜头参数</span>
                    </button>
                </div>

                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        aria-expanded={actorBarOpen}
                        onClick={onToggleActorBar}
                        className="director-btn-spring inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium"
                        style={{
                            borderColor: actorBarOpen ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                            background: actorBarOpen ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                        }}
                    >
                        {cast.length > 0 ? (
                            <span className="flex items-center -space-x-1">
                                {cast.slice(0, 4).map((actor) => (
                                    <span
                                        key={actor.id}
                                        className="size-2.5 rounded-full ring-1 ring-black/40"
                                        style={{ background: COLOR_TAG_HEX[actor.colorTag] || "#3b82f6" }}
                                    />
                                ))}
                            </span>
                        ) : (
                            <Users className="size-3.5" />
                        )}
                        <span className="director-tabular">{cast.length} 角色</span>
                    </button>
                </div>
            </div>
        </div>
    );
}
