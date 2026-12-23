import type { CSSProperties } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";

export function canvasDockStyle(theme: CanvasTheme, color: string = theme.toolbar.item): CSSProperties {
    const dark = theme.mode === "dark";
    return {
        background: dark
            ? "color-mix(in srgb, var(--ui-control) 88%, transparent)"
            : "color-mix(in srgb, var(--ui-panel) 92%, transparent)",
        borderColor: dark
            ? "color-mix(in srgb, var(--ui-edge) 68%, transparent)"
            : "color-mix(in srgb, var(--ui-edge) 50%, transparent)",
        color,
        boxShadow: dark
            ? "0 2px 10px rgba(0, 0, 0, 0.28), 0 10px 26px rgba(0, 0, 0, 0.30)"
            : "0 1px 3px rgba(15, 23, 42, 0.08), 0 8px 24px rgba(15, 23, 42, 0.07)",
        "--dock-command-bg": theme.spatial.surface,
        "--dock-command-hover": theme.toolbar.itemHover,
        "--dock-command-active": theme.toolbar.activeBg,
        "--dock-command-active-text": theme.toolbar.activeText,
        "--dock-command-danger": theme.accent.danger,
        "--dock-tooltip-bg": theme.spatial.elevated,
        "--dock-tooltip-border": theme.toolbar.border,
        "--dock-switch-track": theme.node.panel,
        "--dock-switch-thumb": theme.accent.primary,
        "--dock-switch-thumb-text": theme.accent.onPrimary,
    } as CSSProperties;
}
