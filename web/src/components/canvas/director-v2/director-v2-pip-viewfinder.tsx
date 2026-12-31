import type { RefObject } from "react";
import { Camera, RotateCcw } from "lucide-react";

type DirectorV2PipViewfinderProps = {
    canvasRef: RefObject<HTMLCanvasElement | null>;
    hasCameraOverride: boolean;
    readOnly: boolean;
    onReturnToCamera: () => void;
    onResetCameraOverride: () => void;
};

/**
 * Persistent live Picture-in-Picture (PiP) camera monitor shown in 环绕 / 俯视 views
 * so directors can drag the camera or actors on the floor plan while watching real framing live.
 */
export function DirectorV2PipViewfinder({
    canvasRef,
    hasCameraOverride,
    readOnly,
    onReturnToCamera,
    onResetCameraOverride,
}: DirectorV2PipViewfinderProps) {
    return (
        <div
            data-testid="director-v2-pip-viewfinder"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-pill director-popover-down pointer-events-auto flex w-[236px] shrink-0 flex-col gap-1.5 rounded-2xl p-2 text-[11px]"
        >
            <div className="flex items-center justify-between gap-1.5 px-0.5">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                    <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                    <span>实时机位画面</span>
                </span>
                <div className="flex items-center gap-1">
                    {hasCameraOverride && !readOnly ? (
                        <button
                            type="button"
                            onClick={onResetCameraOverride}
                            title="还原为镜头预设自动机位"
                            className="director-btn-spring inline-flex h-5 items-center gap-0.5 rounded-md border px-1.5 text-[11px] font-medium"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                                color: "var(--director-hud-muted)",
                            }}
                        >
                            <RotateCcw className="size-2.5" />
                            <span>还原</span>
                        </button>
                    ) : null}
                    <button
                        type="button"
                        onClick={onReturnToCamera}
                        className="director-btn-spring inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium"
                        style={{
                            background: "var(--director-primary-bg)",
                            color: "var(--director-primary-fg)",
                        }}
                    >
                        <Camera className="size-2.5" />
                        <span>回机位</span>
                    </button>
                </div>
            </div>

            <button
                type="button"
                onClick={onReturnToCamera}
                aria-label="点击切回主摄影机视角"
                className="relative aspect-video w-full overflow-hidden rounded-lg border"
                style={{
                    borderColor: "var(--director-glass-border)",
                    background: "var(--director-chip-bg)",
                }}
            >
                <canvas ref={canvasRef} width={256} height={144} className="block h-full w-full object-cover" />
            </button>

            <span className="px-0.5 text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                {readOnly ? "只读预览模式" : "拖动蓝色相机或准星直接调机位"}
            </span>
        </div>
    );
}
