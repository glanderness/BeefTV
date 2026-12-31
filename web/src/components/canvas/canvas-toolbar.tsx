import { hasCanvasKeyboardHost } from "@/lib/canvas/canvas-keyboard-scope";
import { getActiveShortcut, matchesShortcutEvent } from "@/stores/use-shortcuts-store";
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Hand, MousePointer2 } from "lucide-react";

import { FloatingDock, type FloatingDockCommand } from "@/components/ui/aceternity/floating-dock";
import { SpotlightSurface } from "@/components/ui/aceternity/spotlight-surface";
import { l as pickLocale, useI18n } from "@/i18n";
import { useCanvasOverlayLayer } from "@/components/canvas/canvas-overlay-layer";
import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useCanvasCreateCommands } from "@/components/canvas/use-canvas-create-commands";
import { CanvasAppearanceControls } from "@/components/canvas/canvas-appearance-controls";
import { CanvasShortcutsPopover } from "@/components/canvas/canvas-shortcuts-popover";
import { canvasDockStyle } from "@/lib/canvas/canvas-aceternity-style";
import type { CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import type { CanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";
import { canvasMenuClass, canvasThemes, type CanvasBackgroundMode, type CanvasTheme } from "@/lib/canvas-theme";
import { defaultToolbarPrefs, readToolbarPrefs, resolveToolbarEntries, type ToolContext, type ToolbarHandlers } from "@/lib/canvas/tool-registry";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { isPluginSlotVisible } from "@/lib/plugins/plugin-surface-visibility";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import type { CanvasNodeTypeId, CanvasToolMode, CanvasWorkspaceMode } from "@/types/canvas";

export function CanvasToolbar({
    selectedCount,
    workspaceMode,
    canvasTool,
    onToolChange,
    isProjectLinked,
    canUndo,
    canRedo,
    appearance,
    backgroundMode,
    showImageInfo,
    onAddImage,
    onAddVideo,
    onAddAudio,
    onAddText,
    onChooseStyle,
    onAddScript,
    onAddFolder,
    onAddDrawing,
    onAddExtensionNode,
    onAddWorkflow,
    onOpenDirector,
    onUndo,
    onRedo,
    onUpload,
    onDelete,
    onClear,
    onDeselect,
    onAppearanceChange,
    onSaveAppearanceDefault,
    onBackgroundModeChange,
    wheelBehavior,
    onWheelBehaviorChange,
    onShowImageInfoChange,
    onOpenMyAssets,
    onOpenProjectCharacters,
    onOpenGenerationHistory,
    shortcutRequestNonce,
}: {
    selectedCount: number;
    workspaceMode: CanvasWorkspaceMode;
    canvasTool: CanvasToolMode;
    onToolChange: (tool: CanvasToolMode) => void;
    isProjectLinked: boolean;
    canUndo: boolean;
    canRedo: boolean;
    appearance: CanvasAppearance;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    onAddImage: () => void;
    onAddVideo: () => void;
    onAddAudio: () => void;
    onAddText: () => void;
    onChooseStyle: () => void;
    onAddScript: () => void;
    onAddFolder: () => void;
    onAddDrawing: () => void;
    onAddExtensionNode: (type: CanvasNodeTypeId) => void;
    onAddWorkflow: () => void;
    onOpenDirector: () => void;
    onUndo: () => void;
    onRedo: () => void;
    onUpload: () => void;
    onDelete: () => void;
    onClear: () => void;
    onDeselect: () => void;
    onAppearanceChange: (appearance: CanvasAppearance) => void;
    onSaveAppearanceDefault: (appearance: CanvasAppearance) => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
    wheelBehavior: CanvasWheelBehavior;
    onWheelBehaviorChange: (behavior: CanvasWheelBehavior) => void;
    onShowImageInfoChange: (show: boolean) => void;
    onOpenMyAssets: () => void;
    onOpenProjectCharacters: () => void;
    onOpenGenerationHistory: () => void;
    shortcutRequestNonce: number;
}) {
    const { l } = useI18n();
    const rootRef = useRef<HTMLDivElement>(null);
    // Keep the overlay-layer contract for focus ordering; the dedicated CSS
    // layer below lifts the dock above expanded node panels while staying below
    // the Agent drawer.
    const { bringToFront, zIndex } = useCanvasOverlayLayer("main-toolbar", "calc(var(--z-modal-overlay) + 10)");
    usePluginSlot("canvas.toolbar.main");
    const pluginSurfaceVisibility = usePluginStore((state) => state.surfaceVisibility);
    const allowPluginSidebarByDefault = useCreatorModeStore((state) => state.allowPluginSidebarByDefault);
    const dockRef = useRef<HTMLDivElement>(null);
    const colorTheme = useActiveTheme();
    const theme = canvasThemes[colorTheme];
    const [addOpen, setAddOpen] = useState(false);
    const [appearanceOpen, setAppearanceOpen] = useState(false);
    const [modeMenuOpen, setModeMenuOpen] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const lastShortcutRequest = useRef(shortcutRequestNonce);
    const [panelX, setPanelX] = useState(0);
    const [prefs] = useState(() => readToolbarPrefs("main"));

    useEffect(() => {
        if (addOpen || modeMenuOpen || appearanceOpen || shortcutsOpen) bringToFront();
    }, [addOpen, modeMenuOpen, appearanceOpen, shortcutsOpen, bringToFront]);

    useEffect(() => {
        if (lastShortcutRequest.current === shortcutRequestNonce) return;
        lastShortcutRequest.current = shortcutRequestNonce;
        const button = dockRef.current?.querySelector<HTMLElement>(`[aria-label="${l("画布快捷键", "Keyboard Shortcuts")}"]`);
        if (button) setPanelX(getPanelX(dockRef.current, button));
        setAddOpen(false);
        setAppearanceOpen(false);
        setModeMenuOpen(false);
        setShortcutsOpen(true);
    }, [l, shortcutRequestNonce]);

    const placePanel = (event: ReactMouseEvent<HTMLElement>) => setPanelX(getPanelX(dockRef.current, event.currentTarget));
    const runAddAction = (action: () => void) => {
        action();
        setAddOpen(false);
    };

    const panelOpen = addOpen || modeMenuOpen || appearanceOpen || shortcutsOpen;
    useEffect(() => {
        if (!panelOpen) return;
        const dismiss = () => {
            setAddOpen(false);
            setModeMenuOpen(false);
            setAppearanceOpen(false);
            setShortcutsOpen(false);
        };
        const closeOutside = (event: PointerEvent) => {
            if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
            if (event.target instanceof Element && event.target.closest('[data-slot="color-picker"],[data-slot="popover"]')) return;
            dismiss();
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || hasCanvasKeyboardHost()) return;
            // Let the nested color picker dismiss its own portal first.
            if (appearanceOpen && document.querySelector('[data-slot="color-picker"]')) return;
            event.preventDefault();
            event.stopPropagation();
            const trigger = dockRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
            dismiss();
            trigger?.focus({ preventScroll: true });
        };
        document.addEventListener("pointerdown", closeOutside, true);
        window.addEventListener("keydown", closeOnEscape, true);
        return () => {
            document.removeEventListener("pointerdown", closeOutside, true);
            window.removeEventListener("keydown", closeOnEscape, true);
        };
    }, [panelOpen, appearanceOpen]);

    // Match LibTV's tool shortcuts. Ignore editable surfaces so typing a
    // prompt never changes the canvas interaction mode.
    useEffect(() => {
        const handleToolShortcut = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.isContentEditable || target?.closest("input, textarea, select, [contenteditable='true']")) return;
            if (hasCanvasKeyboardHost()) return;
            if (matchesShortcutEvent(event, getActiveShortcut("move-tool"))) {
                event.preventDefault();
                onToolChange("box-select");
                setModeMenuOpen(false);
            } else if (matchesShortcutEvent(event, getActiveShortcut("hand-tool"))) {
                event.preventDefault();
                onToolChange("move");
                setModeMenuOpen(false);
            }
        };
        window.addEventListener("keydown", handleToolShortcut);
        return () => window.removeEventListener("keydown", handleToolShortcut);
    }, [onToolChange]);

    // 构建 handlers（主工具栏只需要部分回调，其余用 no-op 占位满足类型）
    const handlers: ToolbarHandlers = {
        onToolChange,
        onDeselect,
        onUndo,
        onRedo,
        onClear,
        onAddText,
        onAddImage,
        onAddVideo,
        onAddAudio,
        onAddScript,
        onAddFolder,
        onAddDrawing,
        onAddExtensionNode,
        onAddWorkflow,
        onChooseStyle,
        onOpenDirector,
        onUpload,
        onOpenMyAssets,
        onOpenProjectCharacters,
        onOpenGenerationHistory,
        onOpenShortcuts: () => setShortcutsOpen((value) => !value),
        onBackgroundModeChange,
        onShowImageInfoChange,
        onToggleAddPanel: (event: ReactMouseEvent<HTMLElement>) => { placePanel(event); setShortcutsOpen(false); setAppearanceOpen(false); setModeMenuOpen(false); setAddOpen((value) => !value); },
        onToggleAppearancePanel: (event: ReactMouseEvent<HTMLElement>) => { placePanel(event); setShortcutsOpen(false); setAddOpen(false); setModeMenuOpen(false); setAppearanceOpen((value) => !value); },
        onToggleSettingsPanel: () => {},
        onDeleteSelected: onDelete,
        // 以下为多选/节点悬停工具栏回调，主工具栏不使用，用 no-op 占位
        onAlign: () => {}, onArrange: () => {}, onCreateStoryboard: () => {}, onCreateReferenceGroup: () => {}, onBatchConnect: () => {}, onMergeVideos: () => {},
        onNodeInfo: () => {}, onNodeDelete: () => {}, onNodeRetry: () => {}, onNodeEditText: () => {}, onNodeDecreaseFont: () => {}, onNodeIncreaseFont: () => {},
        onNodeToggleDialog: () => {}, onNodeAnnotate: () => {}, onNodeGenerateImage: () => {}, onNodeUpload: () => {}, onNodeDownload: () => {}, onNodeSaveAsset: () => {},
        onNodeMaskEdit: () => {}, onNodeEmotion: () => {}, onNodePortraitTexture: () => {}, onNodeCrop: () => {}, onNodeSplit: () => {}, onNodeUpscale: () => {},
        onNodeSuperResolve: () => {}, onNodeAngle: () => {}, onNodeViewImage: () => {}, onNodeExtractVideoFrames: () => {}, onNodeExtractAudioFromVideo: () => {}, onNodeTrimVideoSegments: () => {}, onNodeCropVideo: () => {}, onNodeSubtitleErase: () => {}, onNodeStemSeparation: () => {}, onNodeVideoDubbing: () => {}, onNodeVideoTranslation: () => {}, onNodeDepthCapture: () => {}, onNodeSubtitles: () => {}, onNodeTimeline: () => {}, onNodeReversePrompt: () => {},
        onNodeToggleFreeResize: () => {}, onNodeToggleLocked: () => {}, onNodeCopyPrompt: () => {},
    } as ToolbarHandlers;

    const ctx: ToolContext = {
        selectedCount,
        selectedNodeTypes: new Set(),
        selectedVideoCount: 0,
        canvasTool,
        workspaceMode,
        isProjectLinked,
        canUndo,
        canRedo,
        extractingVideoFrames: false,
        extractingAudio: false,
        trimmingVideo: false,
        mergingVideos: false,
        addPanelOpen: addOpen,
        appearancePanelOpen: appearanceOpen,
        settingsPanelOpen: false,
        handlers,
    };

    const resolvedMainItems = resolveToolbarEntries("main", ctx, prefs ?? defaultToolbarPrefs("main")).filter((item) => {
        if (!item.id.startsWith("plugin:")) return true;
        const pluginId = item.id.split(":")[1] || "";
        return isPluginSlotVisible(
            pluginId,
            "canvas.toolbar.main",
            pluginSurfaceVisibility,
            allowPluginSidebarByDefault,
        );
    });
    const items = resolvedMainItems.map((item) => item.id === "tool-canvas-mode"
        ? createCanvasModeDockCommand(canvasTool, modeMenuOpen, (event) => {
            placePanel(event);
            setShortcutsOpen(false);
            setAddOpen(false);
            setAppearanceOpen(false);
            setModeMenuOpen((value) => !value);
        })
        : item.id === "tool-add" ? {
            ...item,
            tourId: "canvas-toolbar-add",
        } : item.id === "tool-shortcuts" ? {
            ...item,
            tourId: "canvas-toolbar-shortcuts",
            active: shortcutsOpen,
            expands: true,
            onClick: (event: ReactMouseEvent<HTMLButtonElement>) => {
                placePanel(event);
                setAddOpen(false);
                setAppearanceOpen(false);
                setModeMenuOpen(false);
                setShortcutsOpen((value) => !value);
            },
        } : item);

    // 中央空白起点与主工具栏共用同一份命令解析，避免素材类型和插件节点逐渐分叉。
    const createCommands = useCanvasCreateCommands(ctx, runAddAction);

    return (
        <div ref={rootRef} data-canvas-no-zoom data-canvas-settings-popover={panelOpen || undefined} className="canvas-main-toolbar pointer-events-none" style={{ zIndex }} onPointerDownCapture={bringToFront} onFocusCapture={bringToFront}>
            {shortcutsOpen ? <CanvasShortcutsPopover x={panelX} theme={theme} onClose={() => setShortcutsOpen(false)} /> : null}
            {modeMenuOpen ? (
                <CanvasModeMenu
                    canvasTool={canvasTool}
                    x={panelX}
                    onSelect={(tool) => {
                        onToolChange(tool);
                        setModeMenuOpen(false);
                    }}
                />
            ) : null}

            {addOpen ? (
                <AddNodeMenu x={panelX} theme={theme} commands={createCommands} />
            ) : null}

            {appearanceOpen ? (
                <div role="dialog" aria-label={l("画布外观", "Canvas Appearance")} className="workspace-popup-enter pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] w-[288px] max-w-[calc(100vw-24px)] max-h-[70vh] overflow-y-auto rounded-[18px] border p-4 shadow-xl" style={{ left: "50%", transform: "translateX(-50%)", background: theme.node.fill, borderColor: theme.toolbar.border, color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
                    <div className="text-sm font-semibold">{l("画布外观", "Canvas Appearance")}</div>
                    <CanvasAppearanceControls appearance={appearance} backgroundMode={backgroundMode} colorTheme={colorTheme} theme={theme} onAppearanceChange={onAppearanceChange} onSaveAppearanceDefault={onSaveAppearanceDefault} onBackgroundModeChange={onBackgroundModeChange} wheelBehavior={wheelBehavior} onWheelBehaviorChange={onWheelBehaviorChange} />
                </div>
            ) : null}

            <FloatingDock
                ref={dockRef}
                items={items}
                size="libtv"
                // 宽度随实际命令数量收缩，避免末尾留下无功能的空白区域；窄屏仍由 FloatingDock 自己滚动收缩。
                className="canvas-floating-dock libtv-main-dock pointer-events-auto max-w-full"
                style={canvasDockStyle(theme)}
            />
        </div>
    );
}

export function createCanvasModeDockCommand(
    canvasTool: CanvasToolMode,
    open: boolean,
    onClick: NonNullable<FloatingDockCommand["onClick"]>,
): FloatingDockCommand {
    const grabbing = canvasTool === "move";
    return {
        kind: "command",
        id: "tool-canvas-mode-trigger",
        label: grabbing ? pickLocale("抓手工具", "Hand Tool") : pickLocale("移动", "Select"),
        icon: grabbing ? <Hand /> : <MousePointer2 />,
        active: open,
        expands: true,
        onClick,
    };
}

export function CanvasModeMenu({ canvasTool, x, onSelect }: {
    canvasTool: CanvasToolMode;
    x: number;
    onSelect: (tool: CanvasToolMode) => void;
}) {
    const { l } = useI18n();
    const options: Array<{ tool: CanvasToolMode; label: string; shortcut: string; icon: ReactNode }> = [
        { tool: "box-select", label: l("移动", "Select"), shortcut: "V", icon: <MousePointer2 /> },
        { tool: "move", label: l("抓手工具", "Hand Tool"), shortcut: "H", icon: <Hand /> },
    ];
    return (
        <div
            role="menu"
            aria-label={l("画布操作工具", "Canvas tools")}
            className="workspace-popup-enter app-menu-surface canvas-mode-menu pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] w-[224px]"
            style={{ left: x || "50%", transform: "translateX(-50%)" }}
        >
            {options.map((option) => {
                const active = option.tool === canvasTool;
                return (
                    <button
                        key={option.tool}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className="canvas-mode-menu-item app-menu-row flex w-full items-center gap-2"
                        onClick={() => onSelect(option.tool)}
                    >
                        <span className="grid size-4 place-items-center [&_svg]:size-4" aria-hidden>{option.icon}</span>
                        <span className="flex-1">{option.label}</span>
                        <kbd className="text-xs">{option.shortcut}</kbd>
                    </button>
                );
            })}
        </div>
    );
}

function AddNodeMenu({ x, theme, commands }: {
    x: number;
    theme: CanvasTheme;
    commands: CanvasCreateCommand[];
}) {
    return (
        <div
            className="workspace-popup-enter pointer-events-auto absolute bottom-[var(--canvas-dock-popover-offset)] z-[var(--dock-z-popover)] w-[232px] max-w-[calc(100vw-24px)]"
            style={{ left: x || "50%", transform: "translateX(-50%)" }}
        >
            <SpotlightSurface spotlightColor={theme.toolbar.itemHover} className={`canvas-create-menu-surface ${canvasMenuClass(theme)} overflow-hidden`} onWheel={(event) => event.stopPropagation()}>
                <CanvasCreateMenu commands={commands} layout="list" />
            </SpotlightSurface>
        </div>
    );
}

function getPanelX(dock: HTMLDivElement | null, target: HTMLElement) {
    if (!dock) return 0;
    const rootBox = dock.parentElement?.getBoundingClientRect() || dock.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    return box.left - rootBox.left + box.width / 2;
}
