import { create } from "zustand";
import { l as pickLocale } from "@/i18n";

export type ShortcutGroup = "assistant" | "canvas" | "timeline";

export type ShortcutCombo = {
    /** Canonical lowercase key: "a"-"z", "0"-"9", "=", "-", " ", "enter", "escape", etc. */
    key: string;
    mod?: boolean;
    shift?: boolean;
    alt?: boolean;
};

export type ShortcutActionId =
    | "assistant"
    | "assistant-quote"
    | "assistant-region"
    | "search"
    | "focus"
    | "move-tool"
    | "hand-tool"
    | "select-all"
    | "zoom-in"
    | "zoom-out"
    | "actual-size"
    | "fit-canvas"
    | "fit-selection"
    | "auto-arrange"
    | "timeline-play"
    | "timeline-split"
    | "timeline-trim-left"
    | "timeline-trim-right";

export type ShortcutDefinition = {
    id: ShortcutActionId;
    group: ShortcutGroup;
    title: string;
    titleEn: string;
    description: string;
    descriptionEn: string;
    defaultCombo: ShortcutCombo;
    /** Global / input-active shortcuts require a modifier (⌘/Ctrl/Alt) or F1-F12 so typing in text fields is never hijacked. */
    requiresModifier?: boolean;
};

export const SHORTCUT_GROUP_LABELS: Record<ShortcutGroup, string> = {
    assistant: "创作助手 (Agent)",
    canvas: "画布视图与工具",
    timeline: "多轨时间线",
};

export const SHORTCUT_GROUP_LABELS_EN: Record<ShortcutGroup, string> = {
    assistant: "BeefTV Agent",
    canvas: "Canvas View & Tools",
    timeline: "Timeline",
};

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
    // 创作助手
    { id: "assistant", group: "assistant", title: "打开／关闭助手", titleEn: "Toggle Agent Panel", description: "在画布或任意工作台内一键展开/收起右侧 BeefTV Agent", descriptionEn: "Show or hide the BeefTV Agent sidebar", defaultCombo: { key: "j", mod: true }, requiresModifier: true },
    { id: "assistant-quote", group: "assistant", title: "引用选区／对象到助手", titleEn: "Send Selection to Agent", description: "把划选文字、当前打开的面板或选中节点注入右侧 Agent", descriptionEn: "Attach selected text, panel, or node context to the Agent", defaultCombo: { key: "l", mod: true }, requiresModifier: true },
    { id: "assistant-region", group: "assistant", title: "全画布框选画面问助手", titleEn: "Capture Region for Agent", description: "在画布、3D 导演台、时间线、角色卡或看图器任意区域拖框/点选发给 Agent", descriptionEn: "Drag or click any region on the canvas, 3D stage, timeline, or viewer to ask the Agent", defaultCombo: { key: "l", mod: true, shift: true }, requiresModifier: true },
    // 画布
    { id: "search", group: "canvas", title: "搜索画布节点", titleEn: "Search Nodes", description: "按标题或内容快速定位画布节点", descriptionEn: "Find canvas nodes by title or prompt", defaultCombo: { key: "f", mod: true }, requiresModifier: true },
    { id: "focus", group: "canvas", title: "进入／退出专注模式", titleEn: "Toggle Focus Mode", description: "收起周边栏，专注查看画布", descriptionEn: "Collapse side panels to focus on the canvas", defaultCombo: { key: "f", mod: true, shift: true }, requiresModifier: true },
    { id: "move-tool", group: "canvas", title: "切换移动／框选工具", titleEn: "Select / Move Tool", description: "切换为默认选择与拖拽模式", descriptionEn: "Switch to default selection and move tool", defaultCombo: { key: "v" } },
    { id: "hand-tool", group: "canvas", title: "切换抓手工具", titleEn: "Hand / Pan Tool", description: "拖拽平移整个画布视口", descriptionEn: "Drag to pan around the canvas", defaultCombo: { key: "h" } },
    { id: "select-all", group: "canvas", title: "全选节点", titleEn: "Select All Nodes", description: "选中当前画布全部节点", descriptionEn: "Select every node on the current canvas", defaultCombo: { key: "a", mod: true }, requiresModifier: true },
    { id: "zoom-in", group: "canvas", title: "放大画布", titleEn: "Zoom In", description: "增大画布缩放比例", descriptionEn: "Increase canvas zoom level", defaultCombo: { key: "=", mod: true }, requiresModifier: true },
    { id: "zoom-out", group: "canvas", title: "缩小画布", titleEn: "Zoom Out", description: "减小画布缩放比例", descriptionEn: "Decrease canvas zoom level", defaultCombo: { key: "-", mod: true }, requiresModifier: true },
    { id: "actual-size", group: "canvas", title: "恢复 100%", titleEn: "Zoom to 100%", description: "将画布缩放重置为 100%", descriptionEn: "Reset canvas zoom to 100%", defaultCombo: { key: "1", mod: true }, requiresModifier: true },
    { id: "fit-canvas", group: "canvas", title: "适应全部节点", titleEn: "Fit All Nodes", description: "自动缩放居中展示全部画布节点", descriptionEn: "Center and fit all nodes in view", defaultCombo: { key: "0", mod: true }, requiresModifier: true },
    { id: "fit-selection", group: "canvas", title: "适应选中节点", titleEn: "Fit Selection", description: "将当前选中节点居中放大到视口内", descriptionEn: "Zoom to fit the selected nodes", defaultCombo: { key: "3", mod: true }, requiresModifier: true },
    { id: "auto-arrange", group: "canvas", title: "一键整理画布布局", titleEn: "Auto Arrange Layout", description: "按连接关系自动排布画布节点", descriptionEn: "Automatically organize nodes by connections", defaultCombo: { key: "f", alt: true, shift: true }, requiresModifier: true },
    // 时间线
    { id: "timeline-play", group: "timeline", title: "播放／暂停预览", titleEn: "Play / Pause Preview", description: "在多轨时间线内切换播放状态", descriptionEn: "Toggle timeline playback", defaultCombo: { key: " " } },
    { id: "timeline-split", group: "timeline", title: "在播放头分割片段", titleEn: "Split Clip at Playhead", description: "切分当前选中的时间线片段", descriptionEn: "Split the selected clip at the playhead", defaultCombo: { key: "b", mod: true }, requiresModifier: true },
    { id: "timeline-trim-left", group: "timeline", title: "裁剪至播放头左侧", titleEn: "Trim Start to Playhead", description: "将片段起点收齐到当前播放头", descriptionEn: "Trim clip start to the playhead", defaultCombo: { key: "q" } },
    { id: "timeline-trim-right", group: "timeline", title: "裁剪至播放头右侧", titleEn: "Trim End to Playhead", description: "将片段终点收齐到当前播放头", descriptionEn: "Trim clip end to the playhead", defaultCombo: { key: "w" } },
] as const;

export const SHORTCUT_DEFINITION_MAP = new Map<ShortcutActionId, ShortcutDefinition>(
    SHORTCUT_DEFINITIONS.map((def) => [def.id, def]),
);

const STORAGE_KEY = "beeftv:shortcuts:v1";

export type ShortcutOverrides = Partial<Record<ShortcutActionId, ShortcutCombo>>;

const IS_MAC_PLATFORM =
    typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

export function normalizeShortcutKey(rawKey: string, code?: string, altKey?: boolean): string {
    const lower = rawKey.toLowerCase();
    // Ignore IME composition keys so Chinese IME `key === "Process"` never maps to physical `KeyV`/`KeyH`.
    if (lower === "process" || lower === "unidentified" || lower === "dead") return "";
    if (code === "NumpadAdd") return "=";
    if (code === "NumpadSubtract") return "-";
    if (code === "Numpad0") return "0";
    if (code === "Space" || rawKey === " ") return " ";
    if (lower === "+") return "=";
    if (lower === "_") return "-";
    // On macOS, Option+letter produces special chars (e.g. Option+F -> "ƒ"); fall back to physical code only then.
    const isNonAsciiSingle = rawKey.length === 1 && rawKey.charCodeAt(0) > 127;
    if ((altKey || isNonAsciiSingle) && code) {
        if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
        if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    }
    return lower;
}

export function sameShortcutCombo(a: ShortcutCombo, b: ShortcutCombo): boolean {
    return (
        normalizeShortcutKey(a.key) === normalizeShortcutKey(b.key) &&
        Boolean(a.mod) === Boolean(b.mod) &&
        Boolean(a.shift) === Boolean(b.shift) &&
        Boolean(a.alt) === Boolean(b.alt)
    );
}

export function matchesShortcutEvent(
    event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
    combo: ShortcutCombo,
): boolean {
    const hasMod = Boolean(event.metaKey || event.ctrlKey);
    if (hasMod !== Boolean(combo.mod)) return false;
    if (Boolean(event.altKey) !== Boolean(combo.alt)) return false;
    // Allow Shift when typing "+" on keyboards where "+" requires Shift+"=".
    const keyNorm = normalizeShortcutKey(event.key, event.code, event.altKey);
    if (!keyNorm) return false;
    const targetNorm = normalizeShortcutKey(combo.key);
    const allowShiftForPlus = targetNorm === "=" && event.key === "+";
    if (!allowShiftForPlus && Boolean(event.shiftKey) !== Boolean(combo.shift)) return false;
    return keyNorm === targetNorm;
}

const RESERVED_MOD_KEYS = new Set(["q", "w", "r", "t", "n", "c", "v", "x", "z", "y", "s", "k", ","]);
const MODIFIER_ONLY_KEYS = new Set(["meta", "control", "shift", "alt", "os", "dead", "process", "unidentified"]);
const DISALLOWED_BIND_KEYS = new Set(["escape", "tab", "enter", "backspace", "delete"]);

/** Converts a live keydown event into a valid customizable ShortcutCombo (or null if ignored/reserved). */
export function shortcutFromKeyboardEvent(
    event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
    options?: { requiresModifier?: boolean },
): { combo: ShortcutCombo } | { error: string } | null {
    const rawLower = event.key.toLowerCase();
    if (MODIFIER_ONLY_KEYS.has(rawLower)) return null;
    if (DISALLOWED_BIND_KEYS.has(rawLower)) {
        return rawLower === "escape" || rawLower === "tab" ? null : { error: pickLocale("不能将回车或删除键设为快捷键", "Enter, Backspace, and Delete cannot be bound as shortcuts.") };
    }
    const key = normalizeShortcutKey(event.key, event.code, event.altKey);
    const mod = Boolean(event.metaKey || event.ctrlKey);
    const shift = Boolean(event.shiftKey);
    const alt = Boolean(event.altKey);
    if (mod && !shift && !alt && RESERVED_MOD_KEYS.has(key)) {
        return { error: pickLocale("这是系统或编辑器的保留快捷键，请换一个按键组合", "That key combination is reserved by the browser or system.") };
    }
    if (!key) return null;
    const isFunctionKey = /^f([1-9]|1[0-2])$/.test(key);
    if (options?.requiresModifier && !mod && !alt && !isFunctionKey) {
        return { error: pickLocale("该全局快捷键需包含 ⌘ / Ctrl / Alt 修饰键（或 F1–F12），避免影响正常打字", "Global shortcuts require ⌘ / Ctrl / Alt (or F1–F12) so typing is unaffected.") };
    }
    return { combo: { key, ...(mod ? { mod: true } : {}), ...(shift ? { shift: true } : {}), ...(alt ? { alt: true } : {}) } };
}

function displayKeyToken(key: string): string {
    const norm = normalizeShortcutKey(key);
    if (norm === " ") return "Space";
    if (norm === "=") return "+";
    if (norm === "-") return "−";
    if (norm.length === 1) return norm.toUpperCase();
    if (norm === "arrowleft") return "←";
    if (norm === "arrowright") return "→";
    if (norm === "arrowup") return "↑";
    if (norm === "arrowdown") return "↓";
    return norm[0]!.toUpperCase() + norm.slice(1);
}

export function formatShortcutKeys(combo: ShortcutCombo, isMac = IS_MAC_PLATFORM): string[] {
    const parts: string[] = [];
    if (combo.mod) parts.push(isMac ? "⌘" : "Ctrl");
    if (combo.alt) parts.push(isMac ? "⌥" : "Alt");
    if (combo.shift) parts.push(isMac ? "⇧" : "Shift");
    parts.push(displayKeyToken(combo.key));
    return parts;
}

export function formatShortcutLabel(combo: ShortcutCombo, isMac = IS_MAC_PLATFORM): string {
    const keys = formatShortcutKeys(combo, isMac);
    return isMac ? keys.join("") : keys.join("+");
}

export function resolveShortcutCombo(id: ShortcutActionId, overrides: ShortcutOverrides): ShortcutCombo {
    return overrides[id] ?? SHORTCUT_DEFINITION_MAP.get(id)!.defaultCombo;
}

export function findShortcutConflict(
    actionId: ShortcutActionId,
    combo: ShortcutCombo,
    overrides: ShortcutOverrides,
): ShortcutDefinition | null {
    const currentDef = SHORTCUT_DEFINITION_MAP.get(actionId);
    if (!currentDef) return null;
    for (const def of SHORTCUT_DEFINITIONS) {
        if (def.id === actionId) continue;
        // Timeline-only shortcuts don't conflict with main-canvas-only shortcuts; assistant shortcuts are global.
        const sharesScope =
            def.group === currentDef.group || def.group === "assistant" || currentDef.group === "assistant";
        if (!sharesScope) continue;
        const active = resolveShortcutCombo(def.id, overrides);
        if (sameShortcutCombo(active, combo)) return def;
    }
    return null;
}

function readPersistedOverrides(): ShortcutOverrides {
    if (typeof window === "undefined") return {};
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object") return {};
        const valid: ShortcutOverrides = {};
        for (const def of SHORTCUT_DEFINITIONS) {
            const entry = parsed[def.id];
            if (entry && typeof entry === "object" && typeof (entry as ShortcutCombo).key === "string" && (entry as ShortcutCombo).key.length > 0) {
                const c = entry as ShortcutCombo;
                valid[def.id] = {
                    key: normalizeShortcutKey(c.key),
                    ...(c.mod ? { mod: true } : {}),
                    ...(c.shift ? { shift: true } : {}),
                    ...(c.alt ? { alt: true } : {}),
                };
            }
        }
        return valid;
    } catch {
        return {};
    }
}

function writePersistedOverrides(overrides: ShortcutOverrides) {
    if (typeof window === "undefined") return;
    try {
        if (Object.keys(overrides).length === 0) {
            window.localStorage.removeItem(STORAGE_KEY);
        } else {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
        }
    } catch {
        // Ignore quota / privacy mode storage failures.
    }
}

type ShortcutsStoreState = {
    overrides: ShortcutOverrides;
    setShortcut: (id: ShortcutActionId, combo: ShortcutCombo) => void;
    resetShortcut: (id: ShortcutActionId) => void;
    resetAll: () => void;
};

export const useShortcutsStore = create<ShortcutsStoreState>((set) => ({
    overrides: readPersistedOverrides(),
    setShortcut: (id, combo) =>
        set((state) => {
            const def = SHORTCUT_DEFINITION_MAP.get(id);
            const next: ShortcutOverrides = { ...state.overrides };
            if (def && sameShortcutCombo(def.defaultCombo, combo)) {
                delete next[id];
            } else {
                next[id] = combo;
            }
            writePersistedOverrides(next);
            return { overrides: next };
        }),
    resetShortcut: (id) =>
        set((state) => {
            if (!(id in state.overrides)) return state;
            const next: ShortcutOverrides = { ...state.overrides };
            delete next[id];
            writePersistedOverrides(next);
            return { overrides: next };
        }),
    resetAll: () => {
        writePersistedOverrides({});
        set({ overrides: {} });
    },
}));

export function getActiveShortcut(id: ShortcutActionId): ShortcutCombo {
    return resolveShortcutCombo(id, useShortcutsStore.getState().overrides);
}

export function useShortcutCombo(id: ShortcutActionId): ShortcutCombo {
    const override = useShortcutsStore((state) => state.overrides[id]);
    return override ?? SHORTCUT_DEFINITION_MAP.get(id)!.defaultCombo;
}
