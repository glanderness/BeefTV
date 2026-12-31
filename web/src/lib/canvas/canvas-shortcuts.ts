export type CanvasShortcutItem = {
    id: string;
    title: string;
    titleEn: string;
    keys: string[][];
};

export const CANVAS_SHORTCUTS: CanvasShortcutItem[] = [
    { id: "search", title: "搜索画布节点", titleEn: "Search nodes", keys: [["⌘", "F"]] },
    { id: "assistant", title: "打开／关闭助手", titleEn: "Toggle Agent panel", keys: [["⌘", "J"]] },
    { id: "assistant-quote", title: "引用选区／区域到助手", titleEn: "Attach selection to Agent", keys: [["⌘", "L"]] },
    { id: "focus", title: "进入专注模式", titleEn: "Focus mode", keys: [["⌘", "Shift", "F"]] },
    { id: "move-tool", title: "切换移动工具", titleEn: "Select / Move tool", keys: [["V"]] },
    { id: "hand-tool", title: "切换抓手工具", titleEn: "Hand / Pan tool", keys: [["H"]] },
    { id: "select-all", title: "全选节点", titleEn: "Select all nodes", keys: [["⌘", "A"]] },
    { id: "zoom-in", title: "放大画布", titleEn: "Zoom in", keys: [["⌘", "+"]] },
    { id: "zoom-out", title: "缩小画布", titleEn: "Zoom out", keys: [["⌘", "−"]] },
    { id: "actual-size", title: "恢复 100%", titleEn: "Zoom to 100%", keys: [["⌘", "1"]] },
    { id: "fit-canvas", title: "适应全部节点", titleEn: "Fit all nodes", keys: [["⌘", "0"], ["⌘", "2"]] },
    { id: "fit-selection", title: "适应选中节点", titleEn: "Fit selection", keys: [["⌘", "3"]] },
    { id: "escape", title: "关闭节点搜索", titleEn: "Close search", keys: [["Esc"]] },
];
