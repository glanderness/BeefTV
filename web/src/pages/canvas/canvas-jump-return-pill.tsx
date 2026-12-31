import { ArrowLeft, X } from "lucide-react";

import { formatCanvasReturnAnchorLabel, type CanvasReturnAnchor } from "@/lib/canvas/canvas-focus-navigation";
import "./canvas-agent-follow-hud.css";

type CanvasJumpReturnPillProps = {
    anchor: CanvasReturnAnchor | null;
    belowFollowHud?: boolean;
    onReturn: () => void;
    onDismiss: () => void;
};

export function CanvasJumpReturnPill({ anchor, onReturn, onDismiss }: Omit<CanvasJumpReturnPillProps, "belowFollowHud">) {
    if (!anchor) return null;
    const label = formatCanvasReturnAnchorLabel(anchor);
    const title = anchor.nodeTitle ? `返回刚才的「${anchor.nodeTitle}」` : "返回跳转前的位置";

    return (
        <div
            className="canvas-jump-return-pill-anchor"
            data-canvas-no-zoom
        >
            <div
                className="canvas-jump-return-pill"
                role="region"
                aria-label="返回跳转前位置"
                data-testid="canvas-jump-return-pill"
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <button
                    type="button"
                    className="canvas-jump-return-pill-action"
                    title={title}
                    onClick={(event) => {
                        event.stopPropagation();
                        onReturn();
                    }}
                >
                    <ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="canvas-jump-return-pill-label">{label}</span>
                </button>
                <button
                    type="button"
                    className="canvas-jump-return-pill-close"
                    aria-label="关闭返回提示"
                    title="仅关闭提示，留在当前位置"
                    onClick={(event) => {
                        event.stopPropagation();
                        onDismiss();
                    }}
                >
                    <X className="size-3 shrink-0" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}
