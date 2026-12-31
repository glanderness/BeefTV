import { Camera, Clapperboard, Cloud, Cpu, Download, Layers3, Users } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { angleLabel, moveLabel, shotSizeLabel, templateLabel } from "@/lib/director-v2/presets";
import type { DirectorStageSpec } from "@/lib/director-v2/types";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

type DirectorNodeCardProps = {
    node: CanvasNodeData;
    spec: DirectorStageSpec;
    theme: CanvasTheme;
    sourceImageUrl?: string;
    professional?: boolean;
    onOpen: () => void;
    onExportDrafts?: () => void;
};

export function DirectorNodeCard({
    node,
    spec,
    theme,
    sourceImageUrl,
    professional = true,
    onOpen,
    onExportDrafts,
}: DirectorNodeCardProps) {
    const activeShot = spec.shots.find((s) => s.id === spec.activeShotId) || spec.shots[0];
    const shotCount = spec.shots.length;
    const totalDurationSec = spec.shots.reduce((acc, s) => acc + Math.max(1, Math.round(s.durationSec || 5)), 0);
    const durationSummary = shotCount > 1
        ? `${shotCount} 镜 · ${totalDurationSec}s`
        : activeShot
          ? `${Math.round(activeShot.durationSec)}s · ${activeShot.fps || 24}fps`
          : "5s";

    const isCloud = spec.stage.kind === "metric_3d";
    const isLocal = spec.stage.kind === "depth_mesh";
    const engineLabel = isCloud ? "云端 3D 重建" : isLocal ? "本地免费深度" : templateLabel(spec.stage.templateId);
    const EngineIcon = isCloud ? Cloud : isLocal ? Cpu : Layers3;
    const isLight = theme.mode === "light";

    return (
        <div
            className="flex h-full w-full flex-col justify-between overflow-hidden rounded-[var(--r-lg)] p-3.5 select-none"
            style={{
                background: theme.node.fill,
                color: theme.node.text,
                border: `1px solid ${theme.node.stroke}`,
            }}
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span
                        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium"
                        style={{
                            background: "color-mix(in srgb, var(--director-accent) 10%, transparent)",
                            color: theme.node.text,
                        }}
                    >
                        <EngineIcon className="size-3 shrink-0" />
                        <span className="truncate">{engineLabel}</span>
                    </span>
                    <span className="truncate text-[13px] font-semibold">{spec.title || node.title || "3D 导演片场"}</span>
                </div>
                <span className="shrink-0 text-[11px] font-medium opacity-70" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {durationSummary}
                </span>
            </div>

            <div
                onClick={professional ? onOpen : undefined}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                    if (professional && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        onOpen();
                    }
                }}
                className="group relative my-2.5 flex-1 overflow-hidden rounded-[var(--r-md)] border transition-colors"
                style={{
                    borderColor: theme.node.stroke,
                    background: isLight
                        ? "radial-gradient(circle at 50% 35%, #d6dbe2, #c7cdd6 88%)"
                        : "radial-gradient(circle at 50% 35%, #1d1d21, #111113 88%)",
                }}
            >
                {sourceImageUrl ? (
                    <CachedResourceImage
                        src={sourceImageUrl}
                        alt={spec.title}
                        previewSize={512}
                        className="h-full w-full object-cover opacity-88 transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                ) : (
                    <div
                        className="h-full w-full opacity-35"
                        style={{
                            backgroundImage: "linear-gradient(to right, rgba(161,161,170,0.2) 1px, transparent 1px), linear-gradient(to bottom, rgba(161,161,170,0.2) 1px, transparent 1px)",
                            backgroundSize: "24px 24px",
                        }}
                    />
                )}
                <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-black/68 px-2 py-0.5 text-[11px] text-white backdrop-blur-xs">
                        <Users className="size-3" />
                        {spec.cast.length} 角色
                    </span>
                    {activeShot ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-black/68 px-2 py-0.5 text-[11px] text-white backdrop-blur-xs">
                            <Camera className="size-3" />
                            {shotSizeLabel(activeShot.shotSize)} · {angleLabel(activeShot.angle)} · {moveLabel(activeShot.cameraMove)}
                        </span>
                    ) : null}
                </div>
            </div>

            <div
                className="flex items-center gap-2"
                data-canvas-no-zoom="true"
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
            >
                <button
                    type="button"
                    onClick={onOpen}
                    disabled={!professional}
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[var(--r-md)] text-[12px] font-medium transition-opacity hover:opacity-90 active:scale-[0.98] disabled:opacity-40"
                    style={{ background: "var(--director-accent)", color: "var(--director-on-accent)" }}
                >
                    <Clapperboard className="size-3.5" />
                    <span>进入 3D 片场</span>
                </button>
                {onExportDrafts ? (
                    <button
                        type="button"
                        onClick={onExportDrafts}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-[var(--r-md)] border px-2.5 text-[12px] font-medium transition-colors hover:bg-black/5 active:scale-[0.98] dark:hover:bg-white/5"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        title={
                            shotCount > 1
                                ? `免费导出全部 ${shotCount} 镜连贯 3D 白模与精修首帧、电影成片草稿节点（¥0）`
                                : "免费导出 3D 白模与精修首帧、电影成片草稿节点（¥0）"
                        }
                    >
                        <Download className="size-3.5" />
                        <span>导出白模 (¥0)</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
