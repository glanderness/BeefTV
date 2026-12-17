import { Layers3, Plus } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

type DirectorLegacyCardProps = {
    node: CanvasNodeData;
    theme: CanvasTheme;
    onCreateV2?: () => void;
};

export function DirectorLegacyCard({ node, theme, onCreateV2 }: DirectorLegacyCardProps) {
    return (
        <div
            className="flex h-full w-full flex-col justify-between rounded-[var(--r-lg)] p-4 select-none"
            style={{
                background: theme.node.fill,
                color: theme.node.text,
                border: `1px solid ${theme.node.stroke}`,
            }}
        >
            <div className="flex items-start gap-2.5">
                <div
                    className="grid size-8 shrink-0 place-items-center rounded-[var(--r-md)]"
                    style={{ background: "color-mix(in srgb, var(--director-accent) 14%, transparent)", color: "var(--director-accent)" }}
                >
                    <Layers3 className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{node.title || "旧版 3D 导演台"}</div>
                    <div className="mt-0.5 text-[11px] opacity-70">旧版 3D 导演台节点（只读兼容）</div>
                </div>
            </div>

            <div className="rounded-[var(--r-md)] px-3 py-2 text-[12px] leading-relaxed opacity-85" style={{ background: "color-mix(in srgb, currentColor 6%, transparent)" }}>
                该节点来自旧版 3D 编辑器，当前以只读兼容卡片保留。新版 3D 导演片场已支持单图云端 3D 重建与 AI 自动布光走位。
            </div>

            {onCreateV2 ? (
                <button
                    type="button"
                    data-canvas-no-zoom="true"
                    onMouseDown={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={onCreateV2}
                    className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--r-md)] text-[12px] font-medium transition-opacity hover:opacity-90"
                    style={{ background: "var(--director-accent)", color: "var(--director-on-accent)" }}
                >
                    <Plus className="size-3.5" />
                    <span>新建新版 3D 导演片场</span>
                </button>
            ) : null}
        </div>
    );
}
