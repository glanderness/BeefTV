import { Camera, Clapperboard, Cloud, Cpu, Layers3, Sparkles, Users } from "lucide-react";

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
    const isCloud = spec.stage.kind === "metric_3d";
    const isLocal = spec.stage.kind === "depth_mesh";
    const engineLabel = isCloud ? "云端 3D 重建" : isLocal ? "本地免费深度" : templateLabel(spec.stage.templateId);
    const EngineIcon = isCloud ? Cloud : isLocal ? Cpu : Layers3;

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
                        className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium"
                        style={{
                            background: isCloud
                                ? "color-mix(in srgb, var(--director-accent) 16%, transparent)"
                                : "color-mix(in srgb, currentColor 8%, transparent)",
                            color: isCloud ? "var(--director-accent)" : theme.node.text,
                        }}
                    >
                        <EngineIcon className="size-3 shrink-0" />
                        <span className="truncate">{engineLabel}</span>
                    </span>
                    <span className="truncate text-[13px] font-semibold">{spec.title || node.title || "3D 导演片场"}</span>
                </div>
                <span className="shrink-0 text-[11px] opacity-65">
                    {activeShot ? `${Math.round(activeShot.durationSec)}s · ${activeShot.fps || 24}fps` : "5s"}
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
                    background: "radial-gradient(circle at 50% 35%, color-mix(in srgb, var(--director-accent) 14%, #0f172a), #0b0f19 85%)",
                }}
            >
                {sourceImageUrl ? (
                    <CachedResourceImage src={sourceImageUrl} alt={spec.title} previewSize={512} className="h-full w-full object-cover opacity-80 transition-transform duration-300 group-hover:scale-[1.02]" />
                ) : (
                    <div
                        className="h-full w-full opacity-35"
                        style={{
                            backgroundImage: "linear-gradient(to right, rgba(148,163,184,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.22) 1px, transparent 1px)",
                            backgroundSize: "24px 24px",
                        }}
                    />
                )}
                <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 text-[11px] text-white backdrop-blur-xs">
                        <Users className="size-3" />
                        {spec.cast.length} 角色
                    </span>
                    {activeShot ? (
                        <span className="inline-flex items-center gap-1 rounded bg-black/65 px-2 py-0.5 text-[11px] text-white backdrop-blur-xs">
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
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-[var(--r-md)] text-[12px] font-medium transition-opacity hover:opacity-90 disabled:opacity-40"
                    style={{ background: "var(--director-accent)", color: "var(--director-on-accent)" }}
                >
                    <Clapperboard className="size-3.5" />
                    <span>进入 3D 片场</span>
                </button>
                {onExportDrafts ? (
                    <button
                        type="button"
                        onClick={onExportDrafts}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-[var(--r-md)] border px-2.5 text-[12px] font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                        style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        title="生成两步法精修首帧与电影成片草稿节点"
                    >
                        <Sparkles className="size-3.5" />
                        <span>生成首帧+视频</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
