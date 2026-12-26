import { useLayoutEffect, useRef, type RefObject } from "react";

export function workspaceMotionReduced() {
    return document.documentElement.classList.contains("no-motion")
        || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

// The route fallback can reuse the same stage across consecutive navigations.
const running = new WeakMap<Element, Animation>();

export const workspaceFadeTiming = { duration: 220, easing: "ease-out" };

export function fadeWorkspaceContent(element: Element | null) {
    if (!element?.animate) return;
    running.get(element)?.cancel();
    if (workspaceMotionReduced()) return;
    const animation = element.animate(
        [
            { opacity: 0.76, transform: "translate3d(0, 4px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        workspaceFadeTiming,
    );
    running.set(element, animation);
    return animation;
}

// Animate only committed selections. Reusing the container preserves focus,
// scrolling and media, and cleanup interrupts rapid switches without a queue.
export function useWorkspaceSwitchFade<T extends HTMLElement = HTMLDivElement>(
    selection: string,
    { pending = false, ref, enter = false }: {
        pending?: boolean;
        ref?: RefObject<T | null>;
        /** Keyed panels remount when their parent selection changes. */
        enter?: boolean;
    } = {},
) {
    const localRef = useRef<T>(null);
    const target = ref ?? localRef;
    const shown = useRef(enter ? null : selection);

    useLayoutEffect(() => {
        if (pending || shown.current === selection) return;
        const mounting = shown.current === null;
        shown.current = selection;
        // A route snapshot already includes the mounted content.
        if (mounting && window.CSS?.supports("selector(:active-view-transition)")
            && document.documentElement.matches(":active-view-transition")) return;
        const fade = fadeWorkspaceContent(target.current);
        return () => fade?.cancel();
    }, [selection, pending, target]);

    return target;
}
