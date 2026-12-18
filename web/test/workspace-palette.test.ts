import { expect, test } from "bun:test";
import { getAdminAntThemeConfig, getAntThemeConfig } from "../src/lib/app-theme";
import { canvasThemes } from "../src/lib/canvas-theme";
import { workspacePalette } from "../src/lib/workspace-palette";

function contrast(a: string, b: string) {
    const luminance = (hex: string) => {
        const linear = hex.slice(1).match(/../g)!.map(channel => {
            const value = parseInt(channel, 16) / 255;
            return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
        });
        return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
    };
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}

for (const mode of ["dark", "light"] as const) {
    const ui = workspacePalette[mode];
    test(mode + " classic text, actions and keyboard focus have sufficient contrast", () => {
        for (const color of Object.values(ui)) expect(color).toMatch(/^#([0-9a-f]{2})\1\1$/);
        for (const surface of [ui.page, ui.panel, ui.control, ui.hover, ui.selected, ui.pressed]) {
            expect(contrast(ui.focus, surface)).toBeGreaterThanOrEqual(3);
            for (const text of [ui.ink, ui.body, ui.muted]) expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
        }
        for (const action of [ui.ink, ui.actionHover, ui.actionPressed]) expect(contrast(ui.inverse, action)).toBeGreaterThanOrEqual(4.5);
        expect(new Set([ui.panel, ui.control, ui.hover, ui.selected, ui.pressed]).size).toBe(5);
    });
    test(mode + " workspace, admin and canvas use the same roles", () => {
        for (const getTheme of [getAntThemeConfig, getAdminAntThemeConfig]) {
            const config = getTheme(mode === "dark");
            expect(config.token).toMatchObject({ colorText: ui.ink, colorPrimary: ui.ink, colorTextLightSolid: ui.inverse, colorBgElevated: ui.control });
            expect(config.components?.Modal?.contentBg).toBe(ui.panel);
            expect(config.components?.Tooltip).toMatchObject({ colorBgSpotlight: ui.control, colorTextLightSolid: ui.ink });
        }
        const theme = canvasThemes[mode];
        expect(theme.mode).toBe(mode);
        expect(theme.toolbar).toMatchObject({ panel: ui.control, item: ui.body, activeBg: ui.selected });
        expect(theme.accent).toMatchObject({ primary: ui.ink, onPrimary: ui.inverse });
        expect(theme.node).toMatchObject({ text: ui.ink, muted: ui.muted, panel: ui.panel });
        const { clipVideo, clipAudio, clipSubtitle } = theme.timeline;
        expect(new Set([clipVideo, clipAudio, clipSubtitle]).size).toBe(3);
    });
}
