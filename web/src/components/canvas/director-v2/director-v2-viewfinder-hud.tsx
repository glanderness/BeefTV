import { AlertTriangle, Sparkles } from "lucide-react";

import { angleLabel, moveLabel, shotSizeLabel } from "@/lib/director-v2/presets";
import type { CompiledWarning, DirectorShot } from "@/lib/director-v2/types";
import type { CameraViewMode } from "./director-v2-viewport";

type DirectorV2ViewfinderHudProps = {
    cameraView: CameraViewMode;
    activeShot?: DirectorShot;
    playheadSec: number;
    hideBottomTelemetry?: boolean;
    bottomOffsetPx?: number;
};

export function DirectorV2StatusChips({
    warnings,
    agentSyncedNotice,
}: {
    warnings: CompiledWarning[];
    agentSyncedNotice: boolean;
}) {
    if (!agentSyncedNotice && warnings.length === 0) return null;
    return (
        <div className="pointer-events-none flex max-w-[min(360px,100%)] flex-col gap-1.5">
            {agentSyncedNotice ? (
                <div
                    data-testid="director-v2-agent-sync-badge"
                    className="director-glass-pill director-popover-down inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                >
                    <Sparkles className="size-3 text-emerald-600 dark:text-emerald-400" />
                    <span>助手已同步更新画面</span>
                </div>
            ) : null}
            {warnings.slice(0, 2).map((w, idx) => (
                <div
                    key={idx}
                    className="director-glass-pill inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-300"
                >
                    <AlertTriangle className="size-3 shrink-0" />
                    <span>{w.message}</span>
                </div>
            ))}
        </div>
    );
}

export function DirectorV2ViewfinderHud({
    cameraView,
    activeShot,
    playheadSec,
    hideBottomTelemetry = false,
    bottomOffsetPx = 112,
}: DirectorV2ViewfinderHudProps) {
    const fps = activeShot?.fps || 24;
    const focalMm = Math.round(activeShot?.focalLengthMm || 35);

    return (
        <div className="pointer-events-none absolute inset-0 z-[2] overflow-hidden select-none">
            {/* Subtle 16:9 Cinema Viewfinder Corner Reticles in Camera Mode */}
            {cameraView === "camera" ? (
                <div className="absolute inset-x-6 top-16 bottom-24 flex items-center justify-center">
                    <div className="relative aspect-video max-h-full w-full max-w-full">
                        <span
                            className="absolute top-0 left-0 h-3.5 w-3.5 border-t border-l"
                            style={{ borderColor: "var(--director-reticle)" }}
                        />
                        <span
                            className="absolute top-0 right-0 h-3.5 w-3.5 border-t border-r"
                            style={{ borderColor: "var(--director-reticle)" }}
                        />
                        <span
                            className="absolute bottom-0 left-0 h-3.5 w-3.5 border-b border-l"
                            style={{ borderColor: "var(--director-reticle)" }}
                        />
                        <span
                            className="absolute right-0 bottom-0 h-3.5 w-3.5 border-r border-b"
                            style={{ borderColor: "var(--director-reticle)" }}
                        />
                        <span
                            className="absolute top-1/2 left-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full"
                            style={{ background: "var(--director-reticle)" }}
                        />
                    </div>
                </div>
            ) : null}

            {/* Bottom-left Safe Area: Minimal Cinema Telemetry */}
            {activeShot && !hideBottomTelemetry ? (
                <div
                    className="director-glass-pill director-tabular absolute left-4 hidden items-center gap-2 rounded-full px-2.5 py-1 text-[11px] sm:inline-flex"
                    style={{ bottom: `${bottomOffsetPx}px`, color: "var(--director-hud-muted)" }}
                >
                    <span className="font-medium" style={{ color: "var(--director-hud-text)" }}>
                        {focalMm}mm
                    </span>
                    <span className="opacity-40">·</span>
                    <span>{shotSizeLabel(activeShot.shotSize)}</span>
                    <span className="opacity-40">·</span>
                    <span>{angleLabel(activeShot.angle)}</span>
                    <span className="opacity-40">·</span>
                    <span>{moveLabel(activeShot.cameraMove)}</span>
                    <span className="opacity-40">·</span>
                    <span className="font-mono">{playheadSec.toFixed(1)}s / {fps}fps</span>
                </div>
            ) : null}
        </div>
    );
}
