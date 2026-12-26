import { useEffect, type Dispatch, type SetStateAction } from "react";

import { isTextEditableTarget } from "@/lib/backspace-navigation-guard";
import { hasCanvasKeyboardHost, hasDeleteOverlay } from "@/lib/canvas/canvas-keyboard-scope";
import { ownsCanvasClipboard } from "@/lib/canvas/canvas-clipboard";
import { getActiveShortcut, matchesShortcutEvent } from "@/stores/use-shortcuts-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasPageUiStoreHook } from "@/stores/canvas/use-canvas-page-ui-store";

type UseCanvasKeyboardOptions = {
    pageUi: CanvasPageUiStoreHook;
    projectId: string;
    enabled?: boolean;
    nodesRef: { current: CanvasNodeData[] };
    selectedNodeIdsRef: { current: Set<string> };
    selectedConnectionId: string | null;
    setShortcutRequestNonce: Dispatch<SetStateAction<number>>;
    setInfoNodeId: Dispatch<SetStateAction<string | null>>;
    setCropNodeId: Dispatch<SetStateAction<string | null>>;
    setMaskEditNodeId: Dispatch<SetStateAction<string | null>>;
    setAnnotationNodeId: Dispatch<SetStateAction<string | null>>;
    saveCanvasProject: () => unknown;
    zoomToActualSize: () => void;
    fitCanvasContent: () => void;
    fitCanvasSelection: () => void;
    undoCanvas: () => void;
    redoCanvas: () => void;
    cancelSelectionBox: () => void;
    copySelectedNodes: () => void;
    pasteCopiedNodes: () => boolean;
    restoreCopiedNodesFromText: (value: string) => boolean;
    shouldPreferCopiedNodes: () => boolean;
    pasteSystemClipboard: (position?: undefined, clipboardEvent?: ClipboardEvent | null) => Promise<boolean> | boolean;
    deleteNodes: (ids: Set<string>) => void;
    deleteConnection: (connectionId: string) => void;
    deselectCanvas: () => void;
    zoomCanvasIn: () => void;
    zoomCanvasOut: () => void;
    autoArrangeCanvasNodes: () => void;
    focusMode: boolean;
    exitFocusMode: () => void;
    toggleFocusMode: () => void;
    onOpenSearch: () => void;
    onToggleAssistant?: () => void;
    beginBatchConnection: () => void;
};

type TextSelectionLike = {
    isCollapsed: boolean;
    rangeCount: number;
    toString(): string;
};

export function hasCanvasTextSelection(selection: TextSelectionLike | null | undefined) {
    return Boolean(selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.toString());
}

/**
 * 画布只在项目已加载、不在版本预览、且没有其他键盘宿主时接管快捷键。
 * React 状态决定监听是否注册；DOM 宿主检查是运行时兜底，防止状态还没回落时
 * 画布继续接管 Delete、Backspace 和粘贴。
 */
export function canvasKeyboardEnabled({ projectLoaded, previewActive, directorNodeId, folderBrowserNodeId }: {
    projectLoaded: boolean;
    previewActive: boolean;
    directorNodeId?: string | null;
    folderBrowserNodeId?: string | null;
}) {
    return projectLoaded && !previewActive && !directorNodeId && !folderBrowserNodeId;
}

export function useCanvasKeyboard({
    pageUi,
    projectId,
    enabled = true,
    nodesRef,
    selectedNodeIdsRef,
    selectedConnectionId,
    setShortcutRequestNonce,
    setInfoNodeId,
    setCropNodeId,
    setMaskEditNodeId,
    setAnnotationNodeId,
    saveCanvasProject,
    zoomToActualSize,
    fitCanvasContent,
    fitCanvasSelection,
    undoCanvas,
    redoCanvas,
    cancelSelectionBox,
    copySelectedNodes,
    pasteCopiedNodes,
    restoreCopiedNodesFromText,
    shouldPreferCopiedNodes,
    pasteSystemClipboard,
    deleteNodes,
    deleteConnection,
    deselectCanvas,
    zoomCanvasIn,
    zoomCanvasOut,
    autoArrangeCanvasNodes,
    focusMode,
    exitFocusMode,
    toggleFocusMode,
    onOpenSearch,
    onToggleAssistant,
    beginBatchConnection,
}: UseCanvasKeyboardOptions) {
    useEffect(() => {
        if (!enabled) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing) return;
            if (event.key === "Escape" && document.querySelector('[data-canvas-settings-popover], [data-image-lighting-panel="true"], [data-image-color-grade-panel="true"]')) return;
            // Let the editor handle its own key. The app-wide history guard at
            // document capture still prevents WKWebView from navigating back.
            if (hasCanvasKeyboardHost()) return;
            const target = event.target instanceof Element ? event.target : null;
            const deleting = event.key === "Delete" || event.key === "Backspace";
            if (deleting && !isTextEditableTarget(event.target)) event.preventDefault();
            if (target?.closest(".canvas-node-toolbar, .canvas-node-toolbar-menu")) return;
            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;
            const isClipboardShortcut = isModifierShortcut && (key === "c" || key === "v" || key === "x");
            if (isClipboardShortcut && !ownsCanvasClipboard(event.target, document.activeElement)) return;
            const isTextEditingTarget = isTextEditableTarget(event.target) || isTextEditableTarget(document.activeElement);

            const allowsWhileTyping = (combo: { mod?: boolean; alt?: boolean; key: string }) =>
                Boolean(combo.mod || combo.alt || /^f([1-9]|1[0-2])$/i.test(combo.key));
            const zoomInCombo = getActiveShortcut("zoom-in");
            if (matchesShortcutEvent(event, zoomInCombo)) {
                if (!isTextEditingTarget) {
                    event.preventDefault();
                    zoomCanvasIn();
                    return;
                }
                if (allowsWhileTyping(zoomInCombo)) {
                    event.preventDefault();
                    return;
                }
            }
            const zoomOutCombo = getActiveShortcut("zoom-out");
            if (matchesShortcutEvent(event, zoomOutCombo)) {
                if (!isTextEditingTarget) {
                    event.preventDefault();
                    zoomCanvasOut();
                    return;
                }
                if (allowsWhileTyping(zoomOutCombo)) {
                    event.preventDefault();
                    return;
                }
            }
            const fitCanvasCombo = getActiveShortcut("fit-canvas");
            if (matchesShortcutEvent(event, fitCanvasCombo)) {
                if (!isTextEditingTarget) {
                    event.preventDefault();
                    fitCanvasContent();
                    return;
                }
                if (allowsWhileTyping(fitCanvasCombo)) {
                    event.preventDefault();
                    return;
                }
            }

            if (isModifierShortcut && !event.altKey && key === "s") {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) void saveCanvasProject();
                return;
            }
            const focusCombo = getActiveShortcut("focus");
            if ((!isTextEditingTarget || allowsWhileTyping(focusCombo)) && matchesShortcutEvent(event, focusCombo)) {
                if (target?.closest("[data-slot='modal-wrap'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], [data-slot='popover'], [data-slot='popconfirm'], .ant-popover")) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) toggleFocusMode();
                return;
            }
            const searchCombo = getActiveShortcut("search");
            if ((!isTextEditingTarget || allowsWhileTyping(searchCombo)) && matchesShortcutEvent(event, searchCombo)) {
                if (target?.closest("[data-slot='modal-wrap'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], [data-slot='popover'], [data-slot='popconfirm'], .ant-popover")) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) onOpenSearch();
                return;
            }
            // 助手开合在输入框里也要能用（面板自己的输入框就是输入框）。
            const assistantCombo = getActiveShortcut("assistant");
            if (onToggleAssistant && (!isTextEditingTarget || allowsWhileTyping(assistantCombo)) && matchesShortcutEvent(event, assistantCombo)) {
                if (target?.closest("[data-slot='modal-wrap'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], [data-slot='popover'], [data-slot='popconfirm'], .ant-popover")) return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) onToggleAssistant?.();
                return;
            }
            if (isTextEditingTarget) return;
            // 画布控件上的普通快捷键交给控件自己；但复制/粘贴属于画布，不能因为
            // 焦点停在控件按钮上就被吞掉。
            if (!isClipboardShortcut && target?.closest("[data-canvas-no-zoom]")) return;
            if (matchesShortcutEvent(event, getActiveShortcut("auto-arrange"))) {
                if (target?.closest("[data-slot='modal-wrap'], [data-slot='dropdown'], [data-slot='dropdown-submenu'], [data-slot='popover'], [data-slot='popconfirm'], .ant-popover")) return;
                event.preventDefault();
                if (!event.repeat) autoArrangeCanvasNodes();
                return;
            }
            if (event.altKey && !isModifierShortcut && key === "l") {
                event.preventDefault();
                if (!event.repeat && selectedNodeIdsRef.current.size > 1) beginBatchConnection();
                return;
            }
            if (event.key === "?" && !isModifierShortcut && !event.altKey) {
                event.preventDefault();
                setShortcutRequestNonce((value) => value + 1);
                return;
            }
            if (matchesShortcutEvent(event, getActiveShortcut("actual-size"))) {
                event.preventDefault();
                zoomToActualSize();
                return;
            }
            if (matchesShortcutEvent(event, getActiveShortcut("fit-selection"))) {
                event.preventDefault();
                fitCanvasSelection();
                return;
            }
            if (isModifierShortcut && !event.altKey && !event.shiftKey && key === "2") {
                event.preventDefault();
                fitCanvasContent();
                return;
            }
            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }
            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }
            if (matchesShortcutEvent(event, getActiveShortcut("select-all"))) {
                event.preventDefault();
                pageUi.getState().setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                pageUi.getState().setSelectedConnectionId(null);
                pageUi.getState().setContextMenu(null);
                cancelSelectionBox();
                return;
            }
            if (isModifierShortcut && !event.altKey && key === "c") {
                if (hasCanvasTextSelection(window.getSelection())) return;
                event.preventDefault();
                copySelectedNodes();
                return;
            }
            if (isModifierShortcut && !event.altKey && !event.shiftKey && key === "x") {
                if (hasCanvasTextSelection(window.getSelection())) return;
                if (!selectedConnectionId && !selectedNodeIdsRef.current.size) return;
                if (hasDeleteOverlay()) return;
                event.preventDefault();
                if (event.repeat) return;
                // 剪切连线直接移除连线；剪切节点先写入画布剪贴板再删除，可立即粘贴到别处。
                if (selectedConnectionId) deleteConnection(selectedConnectionId);
                else {
                    copySelectedNodes();
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                }
                return;
            }
            if (isModifierShortcut && !event.altKey && key === "v") {
                if (event.repeat) { event.preventDefault(); return; }
                // 有些浏览器/焦点状态不会继续派发 paste 事件；内部节点复制必须有 keydown 兜底。
                if (shouldPreferCopiedNodes()) {
                    event.preventDefault();
                    if (pasteCopiedNodes()) return;
                    void navigator.clipboard?.readText?.().then((text) => {
                        if (restoreCopiedNodesFromText(text)) pasteCopiedNodes();
                    }).catch(() => undefined);
                }
                return;
            }
            if (event.key === "Delete" || event.key === "Backspace") {
                // Clicking a static label can leave focus on the body. The mounted
                // settings portal still owns the interaction independently of focus.
                const controls = "[data-canvas-no-zoom], [role='dialog'], [role='menu'], [role='listbox'], [role='switch'], [role='slider']";
                if (event.repeat || target?.closest(controls) || document.activeElement?.closest(controls)
                    || hasDeleteOverlay() || hasCanvasTextSelection(window.getSelection())) return;
                // Backspace has a browser-level history action when it is not
                // consumed. Once the canvas handles deletion, do not let the
                // same key continue to other listeners or navigate away from
                // the project (which can look like the whole canvas vanished).
                event.preventDefault();
                event.stopPropagation();
                // A connection click can leave the connected node selected for
                // paint-order purposes. Treat the explicitly selected edge as
                // the primary target, otherwise Delete unexpectedly removes
                // the node instead of the edge the user just clicked.
                if (selectedConnectionId) deleteConnection(selectedConnectionId);
                else if (selectedNodeIdsRef.current.size) deleteNodes(new Set(selectedNodeIdsRef.current));
                return;
            }
            if (event.key === "Escape") {
                // 沉浸专注：无选中且无弹窗/下拉/右键菜单时，Esc 退出专注；否则保留原有取消选择行为。
                const hasFocusOverlay = Boolean(document.querySelector("[data-slot='modal-root'][data-open='true'] > [data-slot='modal-wrap'], [data-slot='dropdown'][data-open='true'], [data-slot='dropdown-submenu'], .ant-select-dropdown:not(.ant-select-dropdown-hidden), [data-slot='popover'][data-open='true'], [data-slot='popconfirm'][data-open='true'], .ant-popover:not(.ant-popover-hidden), [data-canvas-context-menu]"));
                if (focusMode && !selectedNodeIdsRef.current.size && !hasFocusOverlay) {
                    event.stopPropagation();
                    exitFocusMode();
                    return;
                }
                deselectCanvas();
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setAnnotationNodeId(null);
            }
        };

        const handlePaste = (event: ClipboardEvent) => {
            if (event.defaultPrevented || hasCanvasKeyboardHost() || !ownsCanvasClipboard(event.target, document.activeElement)) return;
            // 节点标记写入失败或仍在写入时避开旧系统图片，其余情况保持系统内容优先。
            event.preventDefault();
            const text = event.clipboardData?.getData("text/plain") || "";
            if (text && restoreCopiedNodesFromText(text) && pasteCopiedNodes()) return;
            if (shouldPreferCopiedNodes() && pasteCopiedNodes()) return;
            void (async () => {
                const handled = await pasteSystemClipboard(undefined, event);
                if (!handled) pasteCopiedNodes();
            })();
        };

        window.addEventListener("keydown", handleKeyDown, true);
        window.addEventListener("paste", handlePaste, true);
        return () => {
            window.removeEventListener("keydown", handleKeyDown, true);
            window.removeEventListener("paste", handlePaste, true);
        };
    }, [pageUi, projectId, enabled, autoArrangeCanvasNodes, beginBatchConnection, cancelSelectionBox, copySelectedNodes, deleteConnection, deleteNodes, deselectCanvas, exitFocusMode, fitCanvasContent, fitCanvasSelection, focusMode, nodesRef, onOpenSearch, onToggleAssistant, pasteCopiedNodes, pasteSystemClipboard, redoCanvas, restoreCopiedNodesFromText, saveCanvasProject, selectedConnectionId, selectedNodeIdsRef, setAnnotationNodeId, setCropNodeId, setInfoNodeId, setMaskEditNodeId, setShortcutRequestNonce, shouldPreferCopiedNodes, toggleFocusMode, undoCanvas, zoomCanvasIn, zoomCanvasOut, zoomToActualSize]);
}
