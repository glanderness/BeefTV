import { PlayCircle, SlidersHorizontal } from "lucide-react";

import { CANVAS_SHORTCUTS } from "@/lib/canvas/canvas-shortcuts";
import { SHORTCUT_MENU_TOURS } from "@/components/canvas/interactive-tour/tour-catalog";
import { useInteractiveTourStore } from "@/components/canvas/interactive-tour/tour-store";
import { useI18n } from "@/i18n";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { openAccountSettingsModal } from "@/lib/settings-navigation";
import {
    formatShortcutKeys,
    resolveShortcutCombo,
    SHORTCUT_DEFINITION_MAP,
    useShortcutsStore,
    type ShortcutActionId,
} from "@/stores/use-shortcuts-store";
import "./canvas-shortcuts-popover.css";

export function CanvasShortcutsPopover({ x, theme, onClose }: { x: number; theme: CanvasTheme; onClose?: () => void }) {
    const { l } = useI18n();
    const overrides = useShortcutsStore((state) => state.overrides);
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
    const modifier = isMac ? "⌘" : "Ctrl";

    const items = [
        ...CANVAS_SHORTCUTS.filter((shortcut) => (shortcut.id !== "assistant" && shortcut.id !== "assistant-quote") || !isEmbeddedRuntime()),
        ...(!isEmbeddedRuntime()
            ? [{ id: "assistant-region", title: "全画布框选画面问助手", titleEn: "Capture canvas region for Agent", keys: [["⌘", "Shift", "L"]] }]
            : []),
    ];

    return (
        <div
            role="dialog"
            aria-label={l("画布快捷键", "Keyboard shortcuts")}
            className="workspace-popup-enter canvas-shortcuts-popover pointer-events-auto"
            style={{ left: `clamp(0px, calc(${x}px - 180px), max(0px, 100% - 360px))`, background: theme.spatial.elevated, borderColor: theme.toolbar.border, color: theme.node.text }}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="canvas-shortcuts-scroll" tabIndex={0} aria-label={l(`${items.length} 个常用快捷键，向下滚动查看全部`, `${items.length} shortcuts, scroll to view all`)}>
                {items.map((shortcut) => {
                    const actionId = shortcut.id as ShortcutActionId;
                    const keyLabel = SHORTCUT_DEFINITION_MAP.has(actionId)
                        ? formatShortcutKeys(resolveShortcutCombo(actionId, overrides), isMac).join(" + ")
                        : shortcut.keys.map((keys) => keys.map((key) => (key === "⌘" ? modifier : key)).join(" + ")).join(" / ");
                    return (
                        <div className="canvas-shortcut-entry" key={shortcut.id}>
                            <span>{l(shortcut.title, shortcut.titleEn)}</span>
                            <kbd>{keyLabel}</kbd>
                        </div>
                    );
                })}
            </div>
            <div className="mt-1.5 border-t pt-1.5" style={{ borderColor: theme.toolbar.border }}>
                <div className="mb-1 flex items-center gap-1 px-1 text-[11px] font-medium opacity-70">
                    <PlayCircle className="size-3.5" />
                    <span>{l("交互式动画教程", "Interactive Guided Tours")}</span>
                </div>
                <div className="mb-1.5 grid grid-cols-2 gap-1">
                    {SHORTCUT_MENU_TOURS.map((tour) => (
                        <button
                            key={tour.id}
                            type="button"
                            data-testid={`canvas-shortcuts-tour-${tour.id}`}
                            onClick={() => {
                                onClose?.();
                                useInteractiveTourStore.getState().startTour(tour.id, "user");
                            }}
                            className="rounded-[var(--r-sm)] border px-2 py-1 text-left text-[11px] font-medium opacity-85 transition-opacity hover:opacity-100"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                        >
                            {tour.label}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    data-testid="canvas-shortcuts-open-settings"
                    onClick={() => {
                        onClose?.();
                        openAccountSettingsModal("shortcuts");
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-[var(--r-sm)] px-2 py-1 text-xs opacity-80 transition-opacity hover:opacity-100"
                    style={{ color: theme.node.text }}
                >
                    <SlidersHorizontal className="size-3.5" />
                    <span>{l("在设置中自定义快捷键", "Customize shortcuts in Settings")}</span>
                </button>
            </div>
        </div>
    );
}
