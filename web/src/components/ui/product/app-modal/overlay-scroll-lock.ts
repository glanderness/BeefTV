import { createContext, type CSSProperties, type MouseEventHandler, type ReactNode } from "react";
import type { ButtonProps, ButtonVariants } from "@/components/ui/base/buttons";

type ButtonSize = NonNullable<ButtonVariants["size"]>;
type ButtonVariant = NonNullable<ButtonVariants["variant"]>;

export const OverlayClassContext = createContext<string>("");

export function isTopmostOverlay(ownRoot: HTMLElement | null): boolean {
    if (!ownRoot || typeof document === "undefined") return false;
    const visibleRoots = Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="modal-root"][data-open="true"], [data-slot="drawer-root"][data-open="true"]'),
    ).filter((el) => {
        const st = getComputedStyle(el);
        return st.display !== "none" && st.visibility !== "hidden" && el.getClientRects().length > 0;
    });
    if (!visibleRoots.length) return false;
    const topmost = visibleRoots.reduce((best, current) => {
        const bestZ = Number.parseInt(getComputedStyle(best).zIndex || "0", 10) || 0;
        const curZ = Number.parseInt(getComputedStyle(current).zIndex || "0", 10) || 0;
        return curZ >= bestZ ? current : best;
    });
    return topmost === ownRoot;
}

let bodyLockCount = 0;
let prevBodyOverflow = "";

export function acquireBodyScrollLock(): () => void {
    if (typeof document === "undefined") return () => {};
    if (bodyLockCount === 0) {
        prevBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
    }
    bodyLockCount += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        bodyLockCount = Math.max(0, bodyLockCount - 1);
        if (bodyLockCount === 0) {
            document.body.style.overflow = prevBodyOverflow;
            prevBodyOverflow = "";
        }
    };
}

export function isOverlayMotionReduced(): boolean {
    if (typeof window === "undefined" || typeof document === "undefined") return false;
    if (document.documentElement.classList.contains("no-motion")) return true;
    return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

export const HIGHER_PORTAL_OVERLAY_SELECTOR = [
    '[data-slot="select-dropdown"][data-open="true"]',
    ".ant-dropdown:not(.ant-dropdown-hidden)",
    ".ant-popover:not(.ant-popover-hidden)",
    '[data-slot="popover"][data-open="true"]',
    '[data-slot="popconfirm"][data-open="true"]',
    '[data-slot="dropdown"][data-open="true"]',
    '[data-slot="dropdown-submenu"]',
    ".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)",
    ".ant-cascader-dropdown:not(.ant-cascader-dropdown-hidden)",
    '[data-slot="confirm-backdrop"]',
    '.workspace-palette-backdrop:not([data-state="closing"])',
    ".ant-image-preview-wrap",
].join(", ");

export function hasVisibleSelector(selector: string): boolean {
    if (typeof document === "undefined") return false;
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).some(
        (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none",
    );
}

const ALWAYS_ABOVE_OVERLAY_SELECTOR = [
    '[data-slot="confirm-backdrop"]',
    '.workspace-palette-backdrop:not([data-state="closing"])',
    ".ant-image-preview-wrap",
].join(", ");

export function hasVisibleOverlayAboveOrAt(selector: string, ownZIndex: number): boolean {
    if (typeof document === "undefined") return false;
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).some((el) => {
        if (el.getClientRects().length === 0) return false;
        const st = getComputedStyle(el);
        if (st.visibility === "hidden" || st.display === "none") return false;
        if (el.matches(ALWAYS_ABOVE_OVERLAY_SELECTOR)) return true;
        const z = Number.parseInt(st.zIndex || "0", 10);
        return Number.isFinite(z) && z >= ownZIndex;
    });
}

export function isInsideSiblingPortal(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(
        target.closest(
            "[data-slot='select-dropdown'], .ant-dropdown, .ant-popover, [data-slot='popover'], [data-slot='popconfirm'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], .ant-picker-dropdown, .ant-cascader-dropdown, .workspace-palette-backdrop, .ant-image-preview-wrap, [data-slot='tooltip'], [data-slot='confirm-dialog']",
        ),
    );
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
    const selector = [
        "a[href]",
        "button:not([disabled])",
        "input:not([disabled])",
        "select:not([disabled])",
        "textarea:not([disabled])",
        '[tabindex]:not([tabindex="-1"])',
    ].join(", ");
    return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none",
    );
}

export type OverlayButtonProps = Omit<ButtonProps, "type" | "size" | "variant"> & {
    type?: ButtonVariant | "primary" | "default" | "dashed" | "link" | "text" | "button" | "submit" | "reset";
    htmlType?: "button" | "submit" | "reset";
    variant?: ButtonVariant;
    size?: ButtonSize | "small" | "middle" | "large";
    autoInsertSpace?: boolean;
    children?: ReactNode;
    style?: CSSProperties;
    onClick?: MouseEventHandler<HTMLButtonElement>;
    form?: string;
};

export function mapOverlayButtonProps(
    raw: OverlayButtonProps | undefined,
    fallbackVariant: ButtonVariant,
): ButtonProps {
    if (!raw) return { variant: fallbackVariant };
    const { type, htmlType, variant, size, autoInsertSpace: _autoInsertSpace, ...rest } = raw;
    let resolvedVariant: ButtonVariant = variant ?? fallbackVariant;
    let resolvedHtmlType: "button" | "submit" | "reset" | undefined = htmlType;

    if (type === "button" || type === "submit" || type === "reset") {
        resolvedHtmlType = resolvedHtmlType ?? type;
    } else if (!variant && type) {
        resolvedVariant = type;
    }

    let resolvedSize: ButtonSize | undefined;
    if (size === "small" || size === "sm") resolvedSize = "sm";
    else if (size === "middle" || size === "md") resolvedSize = "md";
    else if (size === "large" || size === "lg") resolvedSize = "lg";

    return {
        ...rest,
        variant: resolvedVariant,
        size: resolvedSize,
        type: resolvedHtmlType ?? "button",
    };
}

export function resolveMaskClosable(
    mask: boolean | { closable?: boolean } | undefined,
    maskClosable: boolean | undefined,
): boolean {
    if (mask === false) return false;
    if (typeof mask === "object" && mask !== null && mask.closable !== undefined) return mask.closable;
    if (maskClosable !== undefined) return maskClosable;
    return true;
}

export function resolvePortalTarget(
    getContainer: false | string | HTMLElement | (() => HTMLElement) | undefined,
): HTMLElement | false | null {
    if (getContainer === false) return false;
    if (typeof document === "undefined") return null;
    if (!getContainer) return document.body;
    if (typeof getContainer === "string") return document.querySelector<HTMLElement>(getContainer) ?? document.body;
    if (typeof getContainer === "function") return getContainer();
    return getContainer;
}
