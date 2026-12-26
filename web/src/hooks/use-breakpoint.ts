import { useEffect, useState } from "react";

export type Breakpoint = "xs" | "sm" | "md" | "lg" | "xl" | "xxl";

export type ScreenMap = Partial<Record<Breakpoint, boolean>>;

const BREAKPOINT_QUERIES: Record<Breakpoint, string> = {
    xs: "(max-width: 575px)",
    sm: "(min-width: 576px)",
    md: "(min-width: 768px)",
    lg: "(min-width: 992px)",
    xl: "(min-width: 1200px)",
    xxl: "(min-width: 1600px)",
};

const BREAKPOINT_KEYS = Object.keys(BREAKPOINT_QUERIES) as Breakpoint[];

function readScreens(): ScreenMap {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return {};
    }
    const result: ScreenMap = {};
    for (const key of BREAKPOINT_KEYS) {
        result[key] = window.matchMedia(BREAKPOINT_QUERIES[key]).matches;
    }
    return result;
}

/**
 * 监听与原 AntD Grid.useBreakpoint 一致的响应式断点。
 */
export function useBreakpoint(): ScreenMap {
    const [screens, setScreens] = useState<ScreenMap>(readScreens);

    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
        const cleanups: Array<() => void> = [];
        for (const key of BREAKPOINT_KEYS) {
            const mql = window.matchMedia(BREAKPOINT_QUERIES[key]);
            const listener = (event: MediaQueryListEvent) => {
                setScreens((prev) => (prev[key] === event.matches ? prev : { ...prev, [key]: event.matches }));
            };
            if (typeof mql.addEventListener === "function") {
                mql.addEventListener("change", listener);
                cleanups.push(() => mql.removeEventListener("change", listener));
            }
        }
        setScreens((prev) => {
            const next = readScreens();
            const same = BREAKPOINT_KEYS.every((key) => prev[key] === next[key]);
            return same ? prev : next;
        });
        return () => {
            for (const cleanup of cleanups) cleanup();
        };
    }, []);

    return screens;
}
