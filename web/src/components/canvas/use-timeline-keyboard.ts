import { useEffect, useRef, type RefObject } from "react";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import { getActiveShortcut, matchesShortcutEvent } from "@/stores/use-shortcuts-store";

type UseTimelineKeyboardOptions = {
    open: boolean;
    trackAreaRef: RefObject<HTMLDivElement | null>;
    onTogglePlay: () => void;
    onDeleteSelected: () => void;
    onSplitAtPlayhead: () => void;
    onTrimLeftAtPlayhead: () => void;
    onTrimRightAtPlayhead: () => void;
    onStepFrame: (direction: -1 | 1, largeStep: boolean) => void;
    onSelectAll: () => void;
    onWheelZoom: (direction: "in" | "out", anchorClientX: number) => void;
};

function isInteractiveControlTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(
        target.closest(
            "button, a, [role='button'], [role='menuitem'], [role='option'], input[type='range'], input[type='radio'], input[type='checkbox'], [data-slot='select'], [data-slot='segmented-control'], [data-slot='switch'], [data-slot='slider']",
        ),
    );
}

function isElementVisible(el: HTMLElement): boolean {
    return el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
}

export function isNestedOverlayBlocking(target: EventTarget | null): boolean {
    // 素材和扩展菜单由 menuOpen 控制，收起动画期间焦点仍可能停留在菜单项。
    if (target instanceof Element && target.closest("[data-slot='select-dropdown'], [data-slot='popover'], [data-slot='popconfirm'], .ant-popover")) {
        return true;
    }
    // 素材库/项目资产等上层抽屉或弹窗打开时，不得把按键抢给底层时间线。
    // 弹层打开后焦点可能仍在触发按钮或 body，不能只依赖事件目标。
    const overlays = document.querySelectorAll<HTMLElement>(
        "[data-slot='drawer-root'][data-open='true'], [data-slot='confirm-backdrop'], .canvas-timeline-dialog [data-slot='select'][data-open='true'], .canvas-timeline-dialog [data-popover-open='true']",
    );
    if (Array.from(overlays).some(isElementVisible)) return true;
    const modalWraps = document.querySelectorAll<HTMLElement>("[data-slot='modal-root'][data-open='true'] > [data-slot='modal-wrap']");
    return Array.from(modalWraps).some(
        (wrap) => !wrap.querySelector(".canvas-timeline-dialog") && isElementVisible(wrap),
    );
}

/**
 * 时间线弹窗统一快捷键与 Ctrl/Cmd + 滚轮缩放。
 * 在捕获阶段消费 Delete / Backspace，避免在任何焦点状态下穿透到背后的画布删除节点。
 */
export function useTimelineKeyboard({
    open,
    trackAreaRef,
    onTogglePlay,
    onDeleteSelected,
    onSplitAtPlayhead,
    onTrimLeftAtPlayhead,
    onTrimRightAtPlayhead,
    onStepFrame,
    onSelectAll,
    onWheelZoom,
}: UseTimelineKeyboardOptions) {
    const callbacksRef = useRef({
        onTogglePlay,
        onDeleteSelected,
        onSplitAtPlayhead,
        onTrimLeftAtPlayhead,
        onTrimRightAtPlayhead,
        onStepFrame,
        onSelectAll,
        onWheelZoom,
    });
    callbacksRef.current = {
        onTogglePlay,
        onDeleteSelected,
        onSplitAtPlayhead,
        onTrimLeftAtPlayhead,
        onTrimRightAtPlayhead,
        onStepFrame,
        onSelectAll,
        onWheelZoom,
    };

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing) return;
            const editingText = isTextEditableTarget(event.target) || isTextEditableTarget(document.activeElement);
            if (editingText) return;
            if (isNestedOverlayBlocking(event.target)) return;

            const hasPrimaryMod = event.metaKey || event.ctrlKey;
            const key = event.key.toLowerCase();

            if (!hasPrimaryMod && !event.altKey && (event.key === "Delete" || event.key === "Backspace")) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) callbacksRef.current.onDeleteSelected();
                return;
            }

            if (matchesShortcutEvent(event, getActiveShortcut("timeline-split"))) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) callbacksRef.current.onSplitAtPlayhead();
                return;
            }

            if (hasPrimaryMod && !event.altKey && !event.shiftKey && key === "a") {
                event.preventDefault();
                event.stopPropagation();
                callbacksRef.current.onSelectAll();
                return;
            }

            if (matchesShortcutEvent(event, getActiveShortcut("timeline-play"))) {
                if (isInteractiveControlTarget(event.target) || isInteractiveControlTarget(document.activeElement)) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) callbacksRef.current.onTogglePlay();
                return;
            }

            if (matchesShortcutEvent(event, getActiveShortcut("timeline-trim-left"))) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) callbacksRef.current.onTrimLeftAtPlayhead();
                return;
            }

            if (matchesShortcutEvent(event, getActiveShortcut("timeline-trim-right"))) {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) callbacksRef.current.onTrimRightAtPlayhead();
                return;
            }

            if (hasPrimaryMod || event.altKey) return;

            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                if (isInteractiveControlTarget(event.target) || isInteractiveControlTarget(document.activeElement)) return;
                event.preventDefault();
                event.stopPropagation();
                callbacksRef.current.onStepFrame(event.key === "ArrowLeft" ? -1 : 1, event.shiftKey);
            }
        };

        const onWheel = (event: WheelEvent) => {
            if (!(event.ctrlKey || event.metaKey)) return;
            if (Math.abs(event.deltaY) < 0.5) return;
            const container = trackAreaRef.current;
            if (!container || !(event.target instanceof Node) || !container.contains(event.target)) return;
            event.preventDefault();
            event.stopPropagation();
            callbacksRef.current.onWheelZoom(event.deltaY < 0 ? "in" : "out", event.clientX);
        };

        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("wheel", onWheel, { passive: false });
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("wheel", onWheel);
        };
    }, [open, trackAreaRef]);
}

export function useTimelineMenuFocus(activeMenu: "media" | "export" | null, trackAreaRef: RefObject<HTMLDivElement | null>) {
    // 快速按 Esc 时取消延迟聚焦，避免退出动画中的菜单抢走焦点。
    useEffect(() => {
        if (!activeMenu) return;
        const frame = requestAnimationFrame(() => {
            document.querySelector<HTMLElement>(`.timeline-${activeMenu}-popup [role="menuitem"]:not([aria-disabled="true"])`)?.focus({ preventScroll: true });
        });
        const restoreFocus = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.isComposing) return;
            const dialog = trackAreaRef.current?.closest(".canvas-timeline-dialog");
            const trigger = dialog?.querySelector<HTMLButtonElement>(`[data-timeline-${activeMenu}-menu]`);
            requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
        };
        window.addEventListener("keydown", restoreFocus, true);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener("keydown", restoreFocus, true);
        };
    }, [activeMenu, trackAreaRef]);
}
