import { workspacePalette } from "./workspace-palette";

export type CanvasColorTheme = "light" | "dark";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

function canvasTheme(mode: CanvasColorTheme) {
    const dark = mode === "dark";
    const ui = workspacePalette[mode];
    const dot = dark ? "rgba(175,175,175,.22)" : "rgba(15,23,42,.34)";
    const line = dark ? "rgba(175,175,175,.20)" : "rgba(15,23,42,.20)";
    return {
        mode,
        // 浅色画布采用通透影棚白底色（#f5f5f5），深色保留低眩光暗房底色（#141414）。
        canvas: {
            background: dark ? "#141414" : ui.page,
            dot,
            line,
            selectionFill: dark ? "rgba(255,255,255,.12)" : "rgba(17,17,17,.10)",
            alphaCheckerA: dark ? "#54545a" : "#d8d8de",
            alphaCheckerB: dark ? "#6a6a71" : "#ececf0",
        },
        node: {
            label: ui.body,
            agentUserMessage: ui.control,
            fill: dark ? ui.control : ui.panel,
            panel: ui.panel,
            stroke: ui.edge,
            edge: dark ? "rgba(255,255,255,.18)" : "rgba(15,23,42,.12)",
            shadow: dark
                ? "0 2px 8px rgba(0,0,0,.30), 0 10px 26px rgba(0,0,0,.32)"
                : "0 1px 3px rgba(15,23,42,.08), 0 8px 24px rgba(15,23,42,.06)",
            hoverShadow: dark
                ? "0 4px 12px rgba(0,0,0,.40), 0 16px 36px rgba(0,0,0,.46)"
                : "0 2px 6px rgba(15,23,42,.11), 0 14px 32px rgba(15,23,42,.10)",
            activeStroke: ui.ink,
            placeholder: ui.muted,
            text: ui.ink,
            muted: ui.muted,
            faint: ui.focus,
        },
        frame: {
            fill: dark ? "rgba(255,255,255,.025)" : "rgba(17,17,17,.025)",
            stroke: ui.edge,
            activeFill: dark ? "rgba(255,255,255,.08)" : "rgba(17,17,17,.05)",
            activeStroke: ui.ink,
            preview: ui.panel,
        },
        toolbar: {
            panel: ui.control,
            border: ui.edge,
            item: ui.body,
            itemHover: ui.hover,
            activeBg: ui.selected,
            activeText: ui.ink,
        },
        spatial: {
            surface: ui.panel,
            elevated: ui.control,
            dropzone: ui.hover,
            glow: dark ? "rgba(255,255,255,.12)" : "rgba(17,17,17,.14)",
            glowStrong: dark ? "rgba(255,255,255,.36)" : "rgba(17,17,17,.42)",
            shadow: dark ? "rgba(0,0,0,.6)" : "rgba(0,0,0,.18)",
        },
        timeline: {
            trackFill: ui.page,
            trackBorder: ui.line,
            // 轨道色仅标识素材类型。选中态由 primary / onPrimary 配对。
            clipVideo: dark ? "rgba(96,126,234,.22)" : "rgba(79,110,232,.16)",
            clipAudio: dark ? "rgba(16,185,129,.20)" : "rgba(16,185,129,.14)",
            clipSubtitle: dark ? "rgba(245,158,11,.20)" : "rgba(245,158,11,.16)",
            clipSelectedBorder: ui.ink,
            handle: ui.focus,
            rulerTick: ui.focus,
            rulerLabel: ui.muted,
            playhead: ui.ink,
            entryActive: ui.selected,
            entryHover: ui.hover,
        },
        accent: {
            primary: ui.ink,
            primarySoft: ui.selected,
            onPrimary: ui.inverse,
            danger: dark ? "#fb7185" : "#b91c1c",
            warningSoft: dark ? "rgba(245,158,11,.18)" : "rgba(245,158,11,.15)",
            warningText: dark ? "#fcd34d" : "#92400e",
        },
    } as const;
}

export const canvasThemes = { light: canvasTheme("light"), dark: canvasTheme("dark") };

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];

// Portals can inherit a different application theme from the canvas they belong to.
export function canvasMenuClass(theme: CanvasTheme) {
    return theme.mode === "dark" ? "app-menu-surface app-menu-dark" : "app-menu-surface app-menu-light";
}
