import { useEffect } from "react";

/** 一次点击的触觉式反馈，不表达请求成功，也不接管业务回调或画布事件。 */
export function useWorkspaceButtonFeedback(enabled: boolean) {
    useEffect(() => {
        if (!enabled) return;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
        const animations = new Set<Animation>();
        const clicked = (event: MouseEvent) => {
            if (reduced.matches || document.documentElement?.classList?.contains("no-motion") || !(event.target instanceof Element)) return;
            const button = event.target.closest<HTMLElement>('button, [role="button"]');
            if (
                !button
                || button.matches(':disabled, [aria-disabled="true"], [data-loading="true"], [aria-busy="true"], .canvas-assistant-resize, [data-canvas-drag-handle], [data-node-handle]')
                || !button.closest('.app-user-workspace, [data-slot="popover"], [data-slot="popconfirm"], [data-slot="dropdown"], [data-slot="dropdown-submenu"], .ant-popover, [data-slot="modal"], [data-slot="drawer-root"], [data-slot="confirm-dialog"]')
            ) return;
            if (typeof button.animate === "function") {
                // 弹层会在点击时和入场结束后各测量一次按钮。保持外框不动，只让内部图标缩放。
                const press = button.animate([{ opacity: 0.8, offset: 0 }], {
                    duration: 180,
                    easing: "cubic-bezier(.16,1,.3,1)",
                });
                animations.add(press);
                press.onfinish = press.oncancel = () => animations.delete(press);
            }
            const icon = button.querySelector<SVGElement>("svg:not(.animate-spin)");
            if (!icon || typeof icon.animate !== "function" || getComputedStyle(icon).animationName !== "none") return;
            const animation = icon.animate([
                { translate: "0 0", scale: "1" },
                { translate: "0 -2px", scale: ".88", offset: .35 },
                { translate: "0 0", scale: "1" },
            ], { duration: 360, easing: "cubic-bezier(.16,1,.3,1)" });
            animations.add(animation);
            animation.onfinish = animation.oncancel = () => animations.delete(animation);
        };
        document.addEventListener("click", clicked, true);
        return () => { document.removeEventListener("click", clicked, true); animations.forEach((animation) => animation.cancel()); };
    }, [enabled]);
}
