// The classic UI has five independent neutrals in each mode. Derive the
// rest on fixed backgrounds so nesting a control never changes its color.
function mix(base: string, ink: string, weight: number) {
    const channel = (color: string) => Number.parseInt(color.slice(1, 3), 16);
    const value = Math.round(channel(base) * (1 - weight) + channel(ink) * weight);
    return "#" + value.toString(16).padStart(2, "0").repeat(3);
}

function palette(page: string, panel: string, control: string, muted: string, ink: string, dark: boolean) {
    return {
        page, panel, control, muted, ink,
        body: mix(muted, ink, 0.4),
        hover: mix(panel, ink, dark ? 0.07 : 0.1),
        selected: mix(panel, ink, dark ? 0.12 : 0.15),
        pressed: mix(panel, ink, dark ? 0.16 : 0.2),
        line: mix(panel, ink, dark ? 0.08 : 0.11),
        edge: mix(panel, ink, 0.24),
        focus: mix(panel, ink, 0.58),
        inverse: dark ? page : panel,
        actionHover: mix(ink, panel, 0.08),
        actionPressed: mix(ink, panel, 0.16),
    };
}

export const workspacePalette = {
    light: palette("#f5f5f5", "#ffffff", "#ededed", "#585858", "#101010", false),
    dark: palette("#101010", "#161616", "#202020", "#a3a3a3", "#f5f5f5", true),
};
