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
            className="pointer-events-auto absolute top-3 right-3 flex items-center gap-1.5 rounded-[var(--r-md)] border border-white/15 bg-black/70 p-1.5 text-white backdrop-blur-xs"
        >
            {items.map((item) => {
                const isActive = item.key === activeKey;
                return (
                    <button
                        key={item.key}
                        type="button"
                        onClick={() => onJumpToTime(item.timeSec)}
                        className={`group flex flex-col items-center gap-0.5 rounded-[var(--r-sm)] border p-0.5 transition-colors ${
                            isActive ? "border-[var(--director-accent)] bg-white/10" : "border-white/10 hover:border-white/30"
                        }`}
                    >
                        <div className="aspect-video w-20 overflow-hidden rounded-[2px] bg-slate-900">
                            {item.src ? (
                                <img src={item.src} alt={item.label} className="h-full w-full object-cover" />
                            ) : (
                                <div className="grid h-full w-full place-items-center text-[10px] text-white/45">预演中</div>
                            )}
                        </div>
                        <span className="text-[10px] leading-none text-white/85">{item.label}</span>
                    </button>
                );
            })}
        </div>
    );
}
