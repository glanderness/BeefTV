import type { ModalProps } from "antd";
import { createContext, useContext, type ReactNode } from "react";

export type CanvasStagePortalValue = {
    /** DOM container mounted inside `<section data-canvas-editor>`, to the left of the docked BeefTV Agent sidebar. */
    container: HTMLElement | null;
    /** True when the viewport is wide enough to keep the left stage and right Agent sidebar side-by-side. */
    docked: boolean;
    /** Optional toggle so left-stage workbenches (e.g., MediaViewer) can show a consistent "助手同屏 / AI 助手" control. */
    assistantOpen?: boolean;
    onToggleAssistant?: () => void;
};

const DEFAULT_STAGE_PORTAL: CanvasStagePortalValue = {
    container: null,
    docked: false,
};

const CanvasStagePortalContext = createContext<CanvasStagePortalValue>(DEFAULT_STAGE_PORTAL);

export function CanvasStagePortalProvider({ value, children }: { value: CanvasStagePortalValue; children: ReactNode }) {
    return <CanvasStagePortalContext.Provider value={value}>{children}</CanvasStagePortalContext.Provider>;
}

export function useCanvasStagePortal(): CanvasStagePortalValue {
    return useContext(CanvasStagePortalContext);
}

/**
 * Rewrites viewport-relative widths (`100vw`, `calc(100vw - 40px)`) to container-relative
 * percentages (`100%`, `calc(100% - 24px)`) so modals docked inside the left canvas stage
 * never overflow under the right-side BeefTV Agent sidebar.
 */
export function normalizeStageDockedModalWidth(width: ModalProps["width"]): ModalProps["width"] {
    if (typeof width === "number" || width === undefined) return width;
    if (typeof width === "string") {
        const trimmed = width.trim();
        if (!trimmed) return width;
        if (trimmed === "100vw") return "calc(100% - 16px)";
        if (trimmed.includes("100vw")) {
            return trimmed.replaceAll("100vw", "100%");
        }
        return width;
    }
    const mapped: Record<string, string | number | undefined> = {};
    for (const [k, v] of Object.entries(width)) {
        mapped[k] = typeof v === "string" ? (normalizeStageDockedModalWidth(v) as string) : v;
    }
    return mapped as ModalProps["width"];
}
