import { isTextEditableTarget } from "../backspace-navigation-guard";

// Modal editors take keyboard ownership even if their portal leaves focus on body.
// Custom full-screen editors should use a native dialog or role="dialog" + aria-modal.
const MODAL_HOSTS = [
    "dialog[open]", "[aria-modal='true']", "[role='alertdialog']", "[data-slot='modal-wrap']", "[data-slot='drawer-root'][data-open='true']",
].join(",");

/**
 * Releases focus from an active text input when the user interacts with the
 * canvas chrome or blank stage using pointer handlers that call preventDefault()
 * (which otherwise suppresses the browser's default blur).
 */
export function blurActiveCanvasTextInput(eventTarget?: EventTarget | null) {
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !isTextEditableTarget(active)) return;
    if (eventTarget instanceof Node && active.contains(eventTarget)) return;
    active.blur();
}

// Transient controls also protect the selection from deletion. Persistent tools
// (e.g. the minimap) only own the key while focus is actually inside them.
const DELETE_HOSTS = [
    "[data-canvas-keyboard-scope]", "[data-canvas-settings-popover]", "[data-canvas-context-menu]", "[data-connection-create-menu]",
    "[data-canvas-resource-mention-menu]", "[data-slot='popover']", "[data-slot='popconfirm']", "[data-slot='dropdown']", "[data-slot='dropdown-submenu']", "[data-slot='select-dropdown']",
    "[role='dialog']:not([data-canvas-minimap])",
].join(",");

function hasVisibleKeyboardHost(selector: string) {
    // Ant and Celadon overlays can retain closed/closing portals during exit fade.
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).some(host =>
        !(typeof host.closest === "function" && host.closest("[aria-hidden='true'], [data-state='closing']"))
        && host.getClientRects().length > 0
        && getComputedStyle(host).visibility === "visible"
    );
}

const CANVAS_EDITORS = [MODAL_HOSTS, "[data-director-workbench='true']", "[data-canvas-folder-browser]", "[data-canvas-media-viewer]", "[data-canvas-video-fullscreen='true']"].join(",");

export function hasCanvasKeyboardHost() {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement) || hasVisibleKeyboardHost(CANVAS_EDITORS);
}

export function hasDeleteOverlay() {
    return hasVisibleKeyboardHost(DELETE_HOSTS);
}

const HIGHER_OVERLAYS = [
    MODAL_HOSTS,
    "[data-slot='popover']",
    "[data-slot='popconfirm']",
    "[data-slot='dropdown']",
    "[data-slot='dropdown-submenu']",
    "[data-slot='select-dropdown']",
    "[data-canvas-resource-mention-menu]",
    "[data-canvas-context-menu]",
    "[data-canvas-settings-popover]",
    "[data-canvas-media-viewer]",
    "[data-testid='interactive-tour-overlay']",
].join(",");

// Detects visible modals, drawers, dropdowns, or transient popovers stacked above docked editors.
export function hasHigherOverlay() {
    return hasVisibleKeyboardHost(HIGHER_OVERLAYS);
}
