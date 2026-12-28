import { Cable, Clock3, Eraser, Hand, Keyboard, MousePointer2, Palette, Plus, Redo2, ScanFace, Trash2, Undo2 } from "lucide-react";

import { l } from "@/i18n";
import { registerToolbarTools, type ToolDefinition } from "@/lib/canvas/tool-registry";
import type { CanvasToolMode } from "@/types/canvas";

const canvasModeOptions = [
    { id: "box-select", label: "区域选择", icon: <MousePointer2 />, value: "box-select" },
    { id: "move", label: "抓手工具", icon: <Hand />, value: "move" },
];

export const mainToolbarTools: ToolDefinition[] = [
    {
        id: "tool-appearance",
        toolbar: "main",
        category: "appearance",
        label: () => l("画布外观", "Appearance"),
        icon: <Palette />,
        defaultVisible: true,
        defaultOrder: 48,
        expands: true,
        active: (ctx) => ctx.appearancePanelOpen,
        run: (ctx, event) => ctx.handlers.onToggleAppearancePanel(event!),
    },
    {
        id: "tool-canvas-mode",
        toolbar: "main",
        category: "navigation",
        label: () => l("抓手 / 框选", "Pan / Select"),
        icon: <MousePointer2 />,
        defaultVisible: true,
        defaultOrder: 20,
        switchGroup: {
            value: (ctx) => ctx.canvasTool,
            options: canvasModeOptions,
            onChange: (ctx, value) => ctx.handlers.onToolChange(value as CanvasToolMode),
        },
        run: (ctx) => ctx.handlers.onToolChange(ctx.canvasTool === "move" ? "box-select" : "move"),
    },
    {
        id: "tool-undo",
        toolbar: "main",
        category: "history",
        label: () => l("撤销", "Undo"),
        icon: <Undo2 />,
        defaultVisible: false,
        defaultOrder: 60,
        disabled: (ctx) => !ctx.canUndo,
        run: (ctx) => ctx.handlers.onUndo(),
    },
    {
        id: "tool-redo",
        toolbar: "main",
        category: "history",
        label: () => l("重做", "Redo"),
        icon: <Redo2 />,
        defaultVisible: false,
        defaultOrder: 70,
        disabled: (ctx) => !ctx.canRedo,
        run: (ctx) => ctx.handlers.onRedo(),
    },
    {
        id: "tool-add",
        toolbar: "main",
        category: "create",
        label: () => l("添加节点", "Add Node"),
        icon: <Plus />,
        defaultVisible: true,
        defaultOrder: 10,
        prominent: true,
        expands: true,
        active: (ctx) => ctx.addPanelOpen,
        run: (ctx, event) => ctx.handlers.onToggleAddPanel(event!),
    },
    {
        id: "tool-assets",
        toolbar: "main",
        category: "resource",
        // 底部左下角 CanvasAssetTray 已常驻带计数的“资产管理”入口，中央 Dock 默认不再重复展示。
        // 保留 tool-assets id 以兼容既有工具注册与插件引用。
        label: () => l("资产管理", "Assets"),
        icon: <Cable />,
        defaultVisible: false,
        defaultOrder: 30,
        applicable: (ctx) => !ctx.isProjectLinked,
        run: (ctx) => ctx.handlers.onOpenMyAssets(),
    },
    {
        id: "tool-portrait-studio",
        toolbar: "main",
        category: "resource",
        label: () => l("人像造型室", "Portrait Studio"),
        icon: <ScanFace />,
        // Keep the primary dock at the LibTV reference width; the studio
        // remains available from the project/asset surfaces and toolbar settings.
        defaultVisible: false,
        defaultOrder: 45,
        run: (ctx) => ctx.handlers.onOpenProjectCharacters(),
    },
    {
        id: "tool-generation-history",
        toolbar: "main",
        category: "resource",
        label: () => l("生成历史", "Generation History"),
        icon: <Clock3 />,
        defaultVisible: true,
        defaultOrder: 55,
        run: (ctx) => ctx.handlers.onOpenGenerationHistory(),
    },
    {
        id: "tool-shortcuts",
        toolbar: "main",
        category: "navigation",
        label: () => l("画布快捷键", "Keyboard Shortcuts"),
        icon: <Keyboard />,
        defaultVisible: true,
        defaultOrder: 75,
        run: (ctx) => ctx.handlers.onOpenShortcuts(),
    },
    {
        id: "tool-delete",
        toolbar: "main",
        category: "danger",
        label: (ctx) => ctx.selectedCount > 1 ? l(`删除 ${ctx.selectedCount} 个节点`, `Delete ${ctx.selectedCount} nodes`) : l("删除选中节点", "Delete Selected"),
        icon: <Trash2 />,
        // LibTV keeps destructive actions out of the default bottom dock;
        // they remain available through the node/canvas context menus and
        // can be re-enabled from toolbar settings.
        defaultVisible: false,
        defaultOrder: 80,
        danger: true,
        applicable: (ctx) => ctx.selectedCount > 0,
        run: (ctx) => ctx.handlers.onDeleteSelected(),
    },
    {
        id: "tool-clear",
        toolbar: "main",
        category: "danger",
        label: () => l("清空画布", "Clear Canvas"),
        icon: <Eraser />,
        defaultVisible: false,
        defaultOrder: 90,
        danger: true,
        run: (ctx) => ctx.handlers.onClear(),
    },
];

registerToolbarTools(mainToolbarTools);
