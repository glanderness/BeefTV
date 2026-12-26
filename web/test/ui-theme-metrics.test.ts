import { expect, test } from "bun:test";
import { cloneSkinDefinition, DEFAULT_CLASSIC_SKIN, getSkinAntOverrides, skinCSSVariables } from "../src/lib/skin-themes";
import { CLASSIC_CANVAS_ANT_DEFAULTS, resolveCanvasControlMetrics } from "../src/lib/ui-theme";
import { workspaceControlMetrics } from "../src/lib/workspace-control-metrics";

const custom = cloneSkinDefinition(DEFAULT_CLASSIC_SKIN);
custom.id = "metrics-test";
Object.assign(custom.tokens.components, {
    buttonRadius: 17,
    inputRadius: 9,
    cardRadius: 23,
    overlayRadius: 29,
    menuRadius: 13,
    checkboxRadius: 7,
    controlHeight: 41,
    controlHeightSmall: 27,
    controlHeightLarge: 53,
    buttonFontWeight: 640,
});

for (const mode of ["light", "dark"] as const) {
    for (const skin of ["classic", custom]) {
        test(`current ${mode}/${typeof skin === "string" ? skin : skin.id} geometry remains exact`, () => {
            const isClassic = typeof skin === "string";
            const metrics = resolveCanvasControlMetrics(getSkinAntOverrides(skin, mode));
            expect({ height: metrics.height, small: metrics.heightSmall, large: metrics.heightLarge }).toEqual(
                isClassic ? { height: 36, small: 30, large: 42 } : { height: 41, small: 27, large: 53 },
            );
            expect([metrics.borderRadius, metrics.borderRadiusSM, metrics.cardRadius]).toEqual(isClassic ? [6, 5, 8] : [17, 9, 23]);
            expect(metrics.buttonRadius).toBe(isClassic ? 6 : 17);
            expect(metrics.buttonFontWeight).toBe(isClassic ? 500 : 640);
            expect(metrics.inputRadius).toBe(isClassic ? 5 : 9);
            expect(metrics.checkboxRadius).toBe(isClassic ? 4 : 7);
            expect(metrics.menuRadius).toBe(isClassic ? 6 : 13);
            expect(metrics.overlayRadius).toBe(isClassic ? 8 : 29);

            expect(workspaceControlMetrics.height.normal).toBe(38);
            expect(workspaceControlMetrics.height.small).toBeGreaterThan(0);
            expect(workspaceControlMetrics.height.large).toBeGreaterThan(workspaceControlMetrics.height.normal);
            expect(workspaceControlMetrics.overlayRadius.modal).toBeGreaterThan(0);
        });
    }
}

test("zero skin radii stay aligned with CSS variables while invalid non-positive heights fall back safely", () => {
    const zero = cloneSkinDefinition(custom);
    Object.assign(zero.tokens.components, {
        buttonRadius: 0,
        inputRadius: 0,
        cardRadius: 0,
        overlayRadius: 0,
        menuRadius: 0,
        checkboxRadius: 0,
        controlHeight: 0,
        controlHeightSmall: 0,
        controlHeightLarge: 0,
        buttonFontWeight: 0,
    });
    const metrics = resolveCanvasControlMetrics(getSkinAntOverrides(zero, "light"));
    expect([metrics.height, metrics.heightSmall, metrics.heightLarge]).toEqual([
        CLASSIC_CANVAS_ANT_DEFAULTS.height,
        CLASSIC_CANVAS_ANT_DEFAULTS.heightSmall,
        CLASSIC_CANVAS_ANT_DEFAULTS.heightLarge,
    ]);
    expect(metrics.buttonFontWeight).toBe(CLASSIC_CANVAS_ANT_DEFAULTS.buttonFontWeight);
    expect([
        metrics.borderRadius,
        metrics.borderRadiusSM,
        metrics.cardRadius,
        metrics.buttonRadius,
        metrics.inputRadius,
        metrics.overlayRadius,
        metrics.menuRadius,
        metrics.checkboxRadius,
    ]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

    const cssVars = skinCSSVariables(zero, "light");
    for (const cssVar of [
        "--button-radius",
        "--input-radius",
        "--card-radius",
        "--overlay-radius",
        "--menu-radius",
        "--checkbox-radius",
        "--control-radius",
        "--r-sm",
        "--r-md",
        "--r-lg",
        "--r-xl",
        "--r-2xl",
    ] as const) {
        expect(cssVars[cssVar]).toBe("0px");
    }
    expect(cssVars["--radius"]).toBe("0rem");
    expect(getSkinAntOverrides("classic", "light")).toEqual({});
});

test("resolveCanvasControlMetrics guards negative, NaN, and Infinity inputs without mutating frozen skin objects", () => {
    const overrides = Object.freeze(getSkinAntOverrides(custom, "light"));
    expect(resolveCanvasControlMetrics(overrides)).toEqual({
        height: 41,
        heightSmall: 27,
        heightLarge: 53,
        borderRadius: 17,
        borderRadiusSM: 9,
        cardRadius: 23,
        buttonRadius: 17,
        inputRadius: 9,
        overlayRadius: 29,
        menuRadius: 13,
        checkboxRadius: 7,
        buttonFontWeight: 640,
    });
    expect(resolveCanvasControlMetrics({ borderRadius: 11, borderRadiusSM: 7, borderRadiusLG: 15, controlHeight: 0, buttonFontWeight: 0 })).toEqual({
        height: CLASSIC_CANVAS_ANT_DEFAULTS.height,
        heightSmall: CLASSIC_CANVAS_ANT_DEFAULTS.heightSmall,
        heightLarge: CLASSIC_CANVAS_ANT_DEFAULTS.heightLarge,
        borderRadius: 11,
        borderRadiusSM: 7,
        cardRadius: 15,
        buttonRadius: 11,
        inputRadius: 7,
        overlayRadius: 15,
        menuRadius: 11,
        checkboxRadius: CLASSIC_CANVAS_ANT_DEFAULTS.checkboxRadius,
        buttonFontWeight: CLASSIC_CANVAS_ANT_DEFAULTS.buttonFontWeight,
    });
    expect(
        resolveCanvasControlMetrics({
            borderRadius: -1,
            borderRadiusSM: Number.NaN,
            borderRadiusLG: Number.POSITIVE_INFINITY,
            buttonRadius: -4,
            inputRadius: Number.NEGATIVE_INFINITY,
            overlayRadius: Number.NaN,
            menuRadius: -2,
            checkboxRadius: -1,
            controlHeight: -10,
            controlHeightSmall: Number.NaN,
            controlHeightLarge: Number.POSITIVE_INFINITY,
            buttonFontWeight: -500,
        }),
    ).toEqual({
        height: CLASSIC_CANVAS_ANT_DEFAULTS.height,
        heightSmall: CLASSIC_CANVAS_ANT_DEFAULTS.heightSmall,
        heightLarge: CLASSIC_CANVAS_ANT_DEFAULTS.heightLarge,
        borderRadius: CLASSIC_CANVAS_ANT_DEFAULTS.borderRadius,
        borderRadiusSM: CLASSIC_CANVAS_ANT_DEFAULTS.borderRadiusSM,
        cardRadius: CLASSIC_CANVAS_ANT_DEFAULTS.cardRadius,
        buttonRadius: CLASSIC_CANVAS_ANT_DEFAULTS.borderRadius,
        inputRadius: CLASSIC_CANVAS_ANT_DEFAULTS.borderRadiusSM,
        overlayRadius: CLASSIC_CANVAS_ANT_DEFAULTS.cardRadius,
        menuRadius: CLASSIC_CANVAS_ANT_DEFAULTS.borderRadius,
        checkboxRadius: CLASSIC_CANVAS_ANT_DEFAULTS.checkboxRadius,
        buttonFontWeight: CLASSIC_CANVAS_ANT_DEFAULTS.buttonFontWeight,
    });
});
