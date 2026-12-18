import type { DirectorKeyframeThumbs } from "./director-v2-viewport";

type DirectorV2ShotPreviewProps = {
    thumbs: DirectorKeyframeThumbs;
    playheadSec: number;
    durationSec: number;
    onJumpToTime: (timeSec: number) => void;
};

export function DirectorV2ShotPreview({
    thumbs,
    playheadSec,
    durationSec,
    onJumpToTime,
}: DirectorV2ShotPreviewProps) {
    const dur = Math.max(1, durationSec || 5);
    const items: Array<{ key: keyof DirectorKeyframeThumbs; label: string; timeSec: number; src?: string }> = [
        { key: "start", label: "首帧 0s", timeSec: 0, src: thumbs.start },
        { key: "mid", label: `中帧 ${(dur * 0.5).toFixed(1)}s`, timeSec: +(dur * 0.5).toFixed(2), src: thumbs.mid },
        { key: "end", label: `尾帧 ${dur.toFixed(1)}s`, timeSec: dur, src: thumbs.end },
    ];

    let activeKey: keyof DirectorKeyframeThumbs = "start";
    if (playheadSec >= dur * 0.75) activeKey = "end";
    else if (playheadSec >= dur * 0.25) activeKey = "mid";

    return (
        <div
            data-testid="director-v2-keyframe-strip"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-pill pointer-events-auto relative z-[3] flex shrink-0 items-center gap-1.5 rounded-[var(--r-lg)] p-1.5"
        >
            {items.map((item) => {
                const isActive = item.key === activeKey;
                return (
                    <button
                        key={item.key}
                        type="button"
                        onClick={() => onJumpToTime(item.timeSec)}
                        className="director-btn-spring group flex flex-col items-center gap-1 rounded-[var(--r-sm)] border p-0.5"
                        style={{
                            borderColor: isActive ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                            background: isActive ? "var(--director-chip-bg)" : "transparent",
                        }}
                    >
                        <div
                            className="aspect-video w-[74px] overflow-hidden rounded-[3px]"
                            style={{ background: "var(--director-chip-bg)" }}
                        >
                            {item.src ? (
                                <img
                                    src={item.src}
                                    alt={item.label}
                                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04]"
                                />
                            ) : (
                                <div
                                    className="grid h-full w-full place-items-center text-[11px]"
                                    style={{ color: "var(--director-hud-muted)" }}
                                >
                                    预演中
                                </div>
                            )}
                        </div>
                        <span
                            className="director-tabular text-[11px] leading-none"
                            style={{ color: isActive ? "var(--director-hud-text)" : "var(--director-hud-muted)" }}
                        >
                            {item.label}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
