import { AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignHorizontalJustifyStart, AlignHorizontalSpaceAround, AlignHorizontalSpaceBetween, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceAround, AlignVerticalSpaceBetween, Film, FolderPlus, FolderTree, Grid3X3, LayoutTemplate, Link2, LoaderCircle, Play, Sparkles, Workflow } from "lucide-react";

import { l } from "@/i18n";
import { registerToolbarTools, type ToolDefinition } from "@/lib/canvas/tool-registry";

export const selectionToolbarTools: ToolDefinition[] = [
    { id: "selection-ask-assistant", toolbar: "selection", category: "selection", label: () => l("问助手", "Ask Agent"), icon: <Sparkles />, defaultVisible: true, defaultOrder: 5, applicable: (ctx) => Boolean(ctx.handlers.onAskAssistant), run: (ctx) => ctx.handlers.onAskAssistant?.() },
    {
        id: "selection-run-selected",
        toolbar: "selection",
        category: "selection",
        label: (ctx) => ctx.runningSelection ? l("运行中...", "Running…") : l(`运行选中 (${ctx.runnableSelectedCount ?? 0})`, `Run Selected (${ctx.runnableSelectedCount ?? 0})`),
        icon: (ctx) => ctx.runningSelection ? <LoaderCircle className="animate-spin" /> : <Play />,
        defaultVisible: true,
        defaultOrder: 8,
        applicable: (ctx) => Boolean(ctx.handlers.onRunSelected) && (ctx.runnableSelectedCount ?? 0) > 0,
        disabled: (ctx) => Boolean(ctx.runningSelection),
        run: (ctx) => ctx.handlers.onRunSelected?.(),
    },
    { id: "selection-align-left", toolbar: "selection", category: "layout", label: () => l("左对齐", "Align Left"), icon: <AlignHorizontalJustifyStart />, defaultVisible: true, defaultOrder: 10, run: (ctx) => ctx.handlers.onAlign("left") },
    { id: "selection-align-center-x", toolbar: "selection", category: "layout", label: () => l("水平居中", "Align Center"), icon: <AlignHorizontalJustifyCenter />, defaultVisible: true, defaultOrder: 20, run: (ctx) => ctx.handlers.onAlign("centerX") },
    { id: "selection-align-right", toolbar: "selection", category: "layout", label: () => l("右对齐", "Align Right"), icon: <AlignHorizontalJustifyEnd />, defaultVisible: true, defaultOrder: 30, run: (ctx) => ctx.handlers.onAlign("right") },
    { id: "selection-align-top", toolbar: "selection", category: "layout", label: () => l("顶对齐", "Align Top"), icon: <AlignVerticalJustifyStart />, defaultVisible: true, defaultOrder: 40, run: (ctx) => ctx.handlers.onAlign("top") },
    { id: "selection-align-center-y", toolbar: "selection", category: "layout", label: () => l("垂直居中", "Align Middle"), icon: <AlignVerticalJustifyCenter />, defaultVisible: true, defaultOrder: 50, run: (ctx) => ctx.handlers.onAlign("centerY") },
    { id: "selection-align-bottom", toolbar: "selection", category: "layout", label: () => l("底对齐", "Align Bottom"), icon: <AlignVerticalJustifyEnd />, defaultVisible: true, defaultOrder: 60, run: (ctx) => ctx.handlers.onAlign("bottom") },
    { id: "selection-distribute-x", toolbar: "selection", category: "layout", label: () => l("水平等距", "Distribute Horizontally"), icon: <AlignHorizontalSpaceBetween />, defaultVisible: true, defaultOrder: 70, disabled: (ctx) => ctx.selectedCount < 3, run: (ctx) => ctx.handlers.onAlign("distributeX") },
    { id: "selection-distribute-y", toolbar: "selection", category: "layout", label: () => l("垂直等距", "Distribute Vertically"), icon: <AlignVerticalSpaceBetween />, defaultVisible: true, defaultOrder: 80, disabled: (ctx) => ctx.selectedCount < 3, run: (ctx) => ctx.handlers.onAlign("distributeY") },
    { id: "selection-arrange-row", toolbar: "selection", category: "arrange", label: () => l("横向排列", "Arrange Row"), icon: <AlignHorizontalSpaceAround />, defaultVisible: false, defaultOrder: 90, run: (ctx) => ctx.handlers.onArrange("row") },
    { id: "selection-arrange-column", toolbar: "selection", category: "arrange", label: () => l("纵向排列", "Arrange Column"), icon: <AlignVerticalSpaceAround />, defaultVisible: false, defaultOrder: 100, run: (ctx) => ctx.handlers.onArrange("column") },
    { id: "selection-arrange-grid", toolbar: "selection", category: "arrange", label: () => l("宫格排列", "Arrange Grid"), icon: <Grid3X3 />, defaultVisible: false, defaultOrder: 110, run: (ctx) => ctx.handlers.onArrange("grid") },
    { id: "selection-arrange-flow", toolbar: "selection", category: "arrange", label: () => l("按连线整理", "Auto Layout"), icon: <Workflow />, defaultVisible: false, defaultOrder: 120, run: (ctx) => ctx.handlers.onArrange("flow") },
    { id: "selection-create-storyboard", toolbar: "selection", category: "selection", label: () => l("创建分镜组", "Create Storyboard"), icon: <LayoutTemplate />, defaultVisible: true, defaultOrder: 130, disabled: (ctx) => ctx.selectedCount < 2, run: (ctx) => ctx.handlers.onCreateStoryboard() },
    { id: "selection-pack-folder", toolbar: "selection", category: "selection", label: () => l("创建分组", "Group Selection"), icon: <FolderPlus />, defaultVisible: true, defaultOrder: 135, applicable: (ctx) => Boolean(ctx.handlers.onPackToFolder), disabled: (ctx) => ctx.selectedCount < 1, run: (ctx) => ctx.handlers.onPackToFolder?.() },
    { id: "selection-create-reference-group", toolbar: "selection", category: "selection", label: () => l("创建引用组", "Reference Group"), icon: <FolderTree />, defaultVisible: false, defaultOrder: 140, disabled: (ctx) => ctx.selectedCount < 2, run: (ctx) => ctx.handlers.onCreateReferenceGroup() },
    { id: "selection-batch-connect", toolbar: "selection", category: "selection", label: () => l("批量连接", "Connect Nodes"), icon: <Link2 />, defaultVisible: true, defaultOrder: 145, disabled: (ctx) => ctx.selectedCount < 2, run: (ctx) => ctx.handlers.onBatchConnect() },
    {
        id: "selection-merge-videos",
        workflow: { operationId: "video.merge", outputType: "video" },
        toolbar: "selection",
        category: "selection",
        label: (ctx) => l(`合并选中视频（${ctx.selectedVideoCount}）`, `Merge Videos (${ctx.selectedVideoCount})`),
        icon: (ctx) => ctx.mergingVideos ? <LoaderCircle className="animate-spin" /> : <Film />,
        defaultVisible: true,
        defaultOrder: 150,
        applicable: (ctx) => ctx.selectedVideoCount >= 2,
        disabled: (ctx) => ctx.mergingVideos,
        run: (ctx) => ctx.handlers.onMergeVideos(),
    },
];

registerToolbarTools(selectionToolbarTools);
