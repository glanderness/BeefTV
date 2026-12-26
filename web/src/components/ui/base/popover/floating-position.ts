import type { CSSProperties, Ref, RefCallback } from "react";
import { cn } from "@/lib/utils";

export type PopupPlacement =
    | "top"
    | "topLeft"
    | "topRight"
    | "bottom"
    | "bottomLeft"
    | "bottomRight"
    | "left"
    | "leftTop"
    | "leftBottom"
    | "right"
    | "rightTop"
    | "rightBottom";

export type PopupAlign = {
    offset?: [number | string, number | string];
    overflow?: {
        adjustX?: boolean | number;
        adjustY?: boolean | number;
        shiftX?: boolean | number;
        shiftY?: boolean | number;
    };
};

export type VirtualPoint = {
    x: number;
    y: number;
};

export type FloatingCoords = {
    position: "fixed" | "absolute";
    top: number;
    left: number;
    resolvedPlacement: PopupPlacement;
};

const DEFAULT_MARGIN = 8;
const DEFAULT_OFFSET = 6;

export function assignRef(ref: Ref<unknown> | undefined, value: unknown) {
    if (!ref) return;
    if (typeof ref === "function") ref(value);
    else if (typeof ref === "object" && "current" in ref) {
        (ref as { current: unknown }).current = value;
    }
}

export function mergeRefs(...refs: Array<Ref<unknown> | undefined>): RefCallback<unknown> | undefined {
    const active = refs.filter(Boolean);
    if (active.length === 0) return undefined;
    if (active.length === 1) return (value) => assignRef(active[0], value);
    return (value) => {
        active.forEach((ref) => assignRef(ref, value));
    };
}

export function mergeTriggerProps(
    parentProps: Record<string, unknown>,
    childProps: Record<string, unknown>,
    parentRef?: Ref<unknown>,
): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...parentProps };
    for (const [key, childValue] of Object.entries(childProps)) {
        if (childValue === undefined) continue;
        const parentValue = parentProps[key];
        if (key === "className") {
            merged.className = cn(parentValue as string | undefined, childValue as string | undefined) || undefined;
        } else if (key === "style" && parentValue && typeof parentValue === "object" && typeof childValue === "object") {
            merged.style = { ...(parentValue as Record<string, unknown>), ...(childValue as Record<string, unknown>) };
        } else if (/^on[A-Z]/.test(key) && typeof parentValue === "function" && typeof childValue === "function") {
            merged[key] = (...args: unknown[]) => {
                (childValue as (...a: unknown[]) => void)(...args);
                (parentValue as (...a: unknown[]) => void)(...args);
            };
        } else {
            merged[key] = childValue;
        }
    }
    const mergedRef = mergeRefs(parentRef, childProps.ref as Ref<unknown> | undefined);
    if (mergedRef) merged.ref = mergedRef;
    return merged;
}

export function resolvePopupContainer(
    getPopupContainer: ((triggerNode: HTMLElement) => HTMLElement) | undefined,
    triggerEl: Element | null,
): HTMLElement {
    if (typeof document === "undefined") {
        throw new Error("resolvePopupContainer requires a DOM document");
    }
    if (getPopupContainer && triggerEl instanceof HTMLElement) {
        return getPopupContainer(triggerEl) ?? document.body;
    }
    return document.body;
}

function parseOffset(value: number | string | undefined): number {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
        const parsed = Number.parseFloat(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
}

function flipPlacement(placement: PopupPlacement, axis: "x" | "y"): PopupPlacement {
    if (axis === "y") {
        if (placement.startsWith("top")) return placement.replace("top", "bottom") as PopupPlacement;
        if (placement.startsWith("bottom")) return placement.replace("bottom", "top") as PopupPlacement;
    } else {
        if (placement.startsWith("left")) return placement.replace("left", "right") as PopupPlacement;
        if (placement.startsWith("right")) return placement.replace("right", "left") as PopupPlacement;
    }
    return placement;
}

function coordsForPlacement(
    anchor: DOMRect | { left: number; top: number; right: number; bottom: number; width: number; height: number },
    popupWidth: number,
    popupHeight: number,
    placement: PopupPlacement,
    gap: number,
    dx: number,
    dy: number,
): { top: number; left: number } {
    let top = 0;
    let left = 0;

    if (placement.startsWith("top")) {
        top = anchor.top - popupHeight - gap;
        if (placement === "topLeft") left = anchor.left;
        else if (placement === "topRight") left = anchor.right - popupWidth;
        else left = anchor.left + (anchor.width - popupWidth) / 2;
    } else if (placement.startsWith("bottom")) {
        top = anchor.bottom + gap;
        if (placement === "bottomLeft") left = anchor.left;
        else if (placement === "bottomRight") left = anchor.right - popupWidth;
        else left = anchor.left + (anchor.width - popupWidth) / 2;
    } else if (placement.startsWith("left")) {
        left = anchor.left - popupWidth - gap;
        if (placement === "leftTop") top = anchor.top;
        else if (placement === "leftBottom") top = anchor.bottom - popupHeight;
        else top = anchor.top + (anchor.height - popupHeight) / 2;
    } else {
        left = anchor.right + gap;
        if (placement === "rightTop") top = anchor.top;
        else if (placement === "rightBottom") top = anchor.bottom - popupHeight;
        else top = anchor.top + (anchor.height - popupHeight) / 2;
    }

    return { top: top + dy, left: left + dx };
}

export function pointToRect(point: VirtualPoint): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: point.x, top: point.y, right: point.x, bottom: point.y, width: 0, height: 0 };
}

export function computeFloatingPosition(
    anchorRect: DOMRect | { left: number; top: number; right: number; bottom: number; width: number; height: number },
    popupRect: { width: number; height: number },
    options: {
        placement: PopupPlacement;
        align?: PopupAlign;
        autoAdjustOverflow?: boolean;
        container?: HTMLElement | null;
        gap?: number;
        margin?: number;
    },
): FloatingCoords {
    const {
        placement,
        align,
        autoAdjustOverflow = true,
        container,
        gap = align?.offset ? 0 : DEFAULT_OFFSET,
        margin = DEFAULT_MARGIN,
    } = options;
    const dx = align?.offset ? parseOffset(align.offset[0]) : 0;
    const dy = align?.offset ? parseOffset(align.offset[1]) : 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const adjustX = autoAdjustOverflow && align?.overflow?.adjustX !== false;
    const adjustY = autoAdjustOverflow && align?.overflow?.adjustY !== false;
    const shiftX = autoAdjustOverflow && align?.overflow?.shiftX !== false;
    const shiftY = autoAdjustOverflow && align?.overflow?.shiftY !== false;

    const popupWidth = popupRect.width;
    const popupHeight = popupRect.height;

    let resolved = placement;
    let { top, left } = coordsForPlacement(anchorRect, popupWidth, popupHeight, resolved, gap, dx, dy);

    if (adjustY && (placement.startsWith("top") || placement.startsWith("bottom"))) {
        const overflowsTop = top < margin;
        const overflowsBottom = top + popupHeight > vh - margin;
        if ((placement.startsWith("top") && overflowsTop) || (placement.startsWith("bottom") && overflowsBottom)) {
            const flipped = flipPlacement(resolved, "y");
            const alt = coordsForPlacement(anchorRect, popupWidth, popupHeight, flipped, gap, dx, dy);
            const altFits = flipped.startsWith("top") ? alt.top >= margin : alt.top + popupHeight <= vh - margin;
            const curOverflow = placement.startsWith("top") ? margin - top : top + popupHeight - (vh - margin);
            const altOverflow = flipped.startsWith("top") ? margin - alt.top : alt.top + popupHeight - (vh - margin);
            if (altFits || altOverflow < curOverflow) {
                resolved = flipped;
                top = alt.top;
                left = alt.left;
            }
        }
    }

    if (adjustX && (placement.startsWith("left") || placement.startsWith("right"))) {
        const overflowsLeft = left < margin;
        const overflowsRight = left + popupWidth > vw - margin;
        if ((placement.startsWith("left") && overflowsLeft) || (placement.startsWith("right") && overflowsRight)) {
            const flipped = flipPlacement(resolved, "x");
            const alt = coordsForPlacement(anchorRect, popupWidth, popupHeight, flipped, gap, dx, dy);
            const altFits = flipped.startsWith("left") ? alt.left >= margin : alt.left + popupWidth <= vw - margin;
            const curOverflow = placement.startsWith("left") ? margin - left : left + popupWidth - (vw - margin);
            const altOverflow = flipped.startsWith("left") ? margin - alt.left : alt.left + popupWidth - (vw - margin);
            if (altFits || altOverflow < curOverflow) {
                resolved = flipped;
                top = alt.top;
                left = alt.left;
            }
        }
    }

    if (shiftX) {
        left = Math.max(margin, Math.min(left, vw - popupWidth - margin));
    }
    if (shiftY) {
        top = Math.max(margin, Math.min(top, vh - popupHeight - margin));
    }

    const isPositionedContainer = Boolean(container && container !== document.body && getComputedStyle(container).position !== "static");
    if (!isPositionedContainer) {
        return {
            position: "fixed",
            top: Math.round(top),
            left: Math.round(left),
            resolvedPlacement: resolved,
        };
    }

    const containerRect = container!.getBoundingClientRect();
    return {
        position: "absolute",
        top: Math.round(top - containerRect.top + container!.scrollTop),
        left: Math.round(left - containerRect.left + container!.scrollLeft),
        resolvedPlacement: resolved,
    };
}

const formatInset = (value: string | number | undefined): string =>
    typeof value === "number" ? (value === 0 ? "0" : `${value}px`) : String(value);

export function applyFloatingCoords(el: HTMLElement, coords: FloatingCoords, callerRootStyle?: CSSProperties) {
    el.style.position = callerRootStyle?.position ?? coords.position;
    el.style.top = callerRootStyle?.top !== undefined ? formatInset(callerRootStyle.top) : `${coords.top}px`;
    el.style.left = callerRootStyle?.left !== undefined ? formatInset(callerRootStyle.left) : `${coords.left}px`;
    el.style.right = callerRootStyle?.right !== undefined ? formatInset(callerRootStyle.right) : "";
    el.style.bottom = callerRootStyle?.bottom !== undefined ? formatInset(callerRootStyle.bottom) : "";
    el.style.visibility = "visible";
    el.dataset.placement = coords.resolvedPlacement;
}

const FLOATING_POPUP_SELECTOR = [
    '[data-slot="popover"][data-open="true"]',
    '[data-slot="popconfirm"][data-open="true"]',
    '[data-slot="dropdown"][data-open="true"]',
    '[data-slot="select-dropdown"][data-open="true"]',
].join(", ");

export function isTopmostFloatingPopup(ownEl: HTMLElement | null): boolean {
    if (!ownEl || typeof document === "undefined") return false;
    const openPopups = Array.from(document.querySelectorAll<HTMLElement>(FLOATING_POPUP_SELECTOR)).filter((el) => {
        const st = getComputedStyle(el);
        return st.display !== "none" && st.visibility !== "hidden" && el.getClientRects().length > 0;
    });
    if (!openPopups.length) return false;
    const topmost = openPopups.reduce((best, current) => {
        const bestZ = Number.parseInt(getComputedStyle(best).zIndex || "0", 10) || 0;
        const curZ = Number.parseInt(getComputedStyle(current).zIndex || "0", 10) || 0;
        return curZ >= bestZ ? current : best;
    });
    return topmost === ownEl;
}

export function hasHigherOverlayThan(ownZIndex: number): boolean {
    if (typeof document === "undefined") return false;
    const selector = [
        '[data-slot="select-dropdown"][data-open="true"]',
        ".ant-popover.ant-color-picker:not(.ant-popover-hidden)",
        ".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)",
        ".ant-cascader-dropdown:not(.ant-cascader-dropdown-hidden)",
        '[data-slot="confirm-backdrop"]',
        '.workspace-palette-backdrop:not([data-state="closing"])',
        ".ant-image-preview-wrap",
        '[data-slot="modal-root"][data-open="true"]',
        '[data-slot="drawer-root"][data-open="true"]',
    ].join(", ");
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).some((el) => {
        if (el.getClientRects().length === 0) return false;
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden") return false;
        if (el.matches('[data-slot="confirm-backdrop"], .workspace-palette-backdrop:not([data-state="closing"]), .ant-image-preview-wrap')) {
            return true;
        }
        const z = Number.parseInt(st.zIndex || "0", 10);
        return Number.isFinite(z) && z > ownZIndex;
    });
}

export function isInsideHigherSiblingPortal(target: EventTarget | null, ownEl: HTMLElement | null, ownZIndex: number): boolean {
    if (!(target instanceof Element)) return false;
    if (ownEl?.contains(target)) return true;
    const portal = target.closest<HTMLElement>(
        "[data-slot='select-dropdown'], .ant-picker-dropdown, .ant-cascader-dropdown, .ant-popover, [data-slot='popover'], [data-slot='popconfirm'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], [data-slot='tooltip'], [data-slot='confirm-dialog']",
    );
    if (!portal || portal === ownEl) return false;
    const z = Number.parseInt(getComputedStyle(portal).zIndex || "0", 10);
    return Number.isFinite(z) && z >= ownZIndex;
}
