/**
 * Celadon 动效编排常量（唯一真源）。
 *
 * 与 src/styles/theme-tokens.css、src/styles/globals/foundation/semantic-tokens.css
 * 保持数值同步，供 motion/react 与自研浮层/原语共用。
 * 零 AntD 依赖；遵守 prefers-reduced-motion 与应用内 .no-motion 设置。
 */

export const CELADON_EASE = {
    out: [0.22, 1, 0.36, 1],
    in: [0.64, 0, 0.78, 0],
    inOut: [0.64, 0, 0.36, 1],
    snappy: [0.34, 1.32, 0.64, 1],
    productEnter: [0.16, 1, 0.3, 1],
} as const;

export const CELADON_DURATION = {
    instant: 0.08,
    fast: 0.15,
    state: 0.18,
    overlayIn: 0.21,
    overlayOut: 0.13,
    panel: 0.24,
    drawer: 0.26,
    stage: 0.32,
} as const;

export const CELADON_SPRING = {
    snappy: { type: "spring" as const, stiffness: 460, damping: 32, mass: 0.9 },
    overlay: { type: "spring" as const, stiffness: 380, damping: 32, mass: 0.95 },
    gentle: { type: "spring" as const, stiffness: 280, damping: 28, mass: 1 },
} as const;

export function isCeladonMotionReduced(): boolean {
    if (typeof window === "undefined" || typeof document === "undefined") return false;
    if (document.documentElement.classList.contains("no-motion")) return true;
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
