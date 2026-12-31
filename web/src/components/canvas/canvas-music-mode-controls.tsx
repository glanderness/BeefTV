import { FileText, Link2, Music2, X } from "lucide-react";

import {
    musicModeLabel,
    musicTextNodeContent,
    type CanvasMusicMode,
    type MusicModeMeta,
} from "@/lib/audio-music-modes";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasNodeData } from "@/types/canvas";

export function CanvasMusicModeSwitcher({
    availableModes,
    selectedMode,
    disabledModes,
    theme,
    onChange,
}: {
    availableModes: CanvasMusicMode[];
    selectedMode: CanvasMusicMode;
    disabledModes?: Partial<Record<CanvasMusicMode, string>>;
    theme: CanvasTheme;
    onChange: (mode: CanvasMusicMode) => void;
}) {
    if (availableModes.length <= 1) return null;
    return (
        <div
            role="tablist"
            aria-label="音乐创作模式"
            data-canvas-no-drag
            data-canvas-no-zoom
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full p-0.5"
            style={{ background: theme.toolbar.itemHover }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {availableModes.map((mode) => {
                const active = selectedMode === mode;
                const disabledReason = disabledModes?.[mode];
                const disabled = Boolean(disabledReason);
                return (
                    <button
                        key={mode}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        disabled={disabled}
                        title={disabledReason}
                        data-music-mode={mode}
                        className={`h-5 rounded-full px-2 text-xs font-medium leading-none transition-colors ${disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"}`}
                        style={{
                            background: active ? theme.toolbar.activeBg : "transparent",
                            color: active ? theme.toolbar.activeText : theme.node.muted,
                        }}
                        onClick={() => {
                            if (!disabled) onChange(mode);
                        }}
                    >
                        {musicModeLabel(mode)}
                    </button>
                );
            })}
        </div>
    );
}

export function CanvasMusicReferenceBanner({
    kind,
    pickConnectActive,
    theme,
    onTogglePickConnect,
}: {
    kind: "audio" | "visual";
    pickConnectActive: boolean;
    theme: CanvasTheme;
    onTogglePickConnect: () => void;
}) {
    const label = kind === "audio" ? "请先连入 1 段要改词或混音的参考音频" : "请先连入 1 张图片或 1 段视频作为配乐画面";
    const actionLabel = pickConnectActive ? (kind === "audio" ? "点击画布音频…" : "点击画布素材…") : kind === "audio" ? "连线音频" : "连线素材";
    return (
        <div
            data-testid="canvas-music-reference-banner"
            data-canvas-keyboard-scope
            data-canvas-no-zoom
            className="mx-2.5 mb-1.5 mt-1 flex items-center justify-between gap-2 rounded-[var(--r-md)] border px-2.5 py-1.5 text-xs"
            style={{ borderColor: theme.toolbar.border, background: theme.toolbar.itemHover, color: theme.node.muted }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <span className="inline-flex min-w-0 items-center gap-1.5">
                <Music2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
            </span>
            <button
                type="button"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors"
                style={{
                    borderColor: pickConnectActive ? theme.node.activeStroke : theme.toolbar.border,
                    color: theme.node.text,
                    background: pickConnectActive ? theme.toolbar.activeBg : "transparent",
                }}
                onClick={onTogglePickConnect}
            >
                <Link2 className="size-3" aria-hidden="true" />
                <span>{actionLabel}</span>
            </button>
        </div>
    );
}

export function CanvasMusicLyricsInlineField({
    meta,
    lyrics,
    maxChars,
    boundTextNode,
    availableTextNodes,
    theme,
    onLyricsChange,
    onBindTextNode,
    onClearBoundTextNode,
}: {
    meta: MusicModeMeta;
    lyrics: string;
    maxChars: number;
    boundTextNode?: CanvasNodeData;
    availableTextNodes: ReadonlyArray<CanvasNodeData>;
    theme: CanvasTheme;
    onLyricsChange: (value: string) => void;
    onBindTextNode: (nodeId: string) => void;
    onClearBoundTextNode: () => void;
}) {
    if (!meta.lyricsVisible) return null;
    const boundText = boundTextNode ? musicTextNodeContent(boundTextNode) : "";
    const activeText = boundTextNode ? boundText : lyrics;
    const charCount = Array.from(activeText).length;
    const exceeded = charCount > maxChars;
    const missingRequired = meta.lyricsRequired && !activeText.trim();
    const firstQuickTextNode = !boundTextNode && !lyrics.trim() ? availableTextNodes[0] : undefined;

    return (
        <div
            data-testid="canvas-music-lyrics-field"
            data-canvas-keyboard-scope
            className="mx-2.5 mt-1.5 space-y-1.5 border-t pt-2"
            style={{ borderColor: theme.toolbar.border }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                    className="text-xs font-medium"
                    style={{ color: missingRequired ? "var(--status-warning)" : theme.node.text }}
                >
                    {meta.lyricsLabel}
                </span>
                <div className="flex items-center gap-2">
                    {firstQuickTextNode ? (
                        <button
                            type="button"
                            data-testid="canvas-music-use-text-node"
                            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-xs font-medium transition-opacity hover:opacity-85"
                            style={{
                                background: theme.toolbar.activeBg,
                                color: theme.node.text,
                            }}
                            onClick={() => onBindTextNode(firstQuickTextNode.id)}
                        >
                            <FileText className="size-3 shrink-0" aria-hidden="true" />
                            <span>用「{firstQuickTextNode.title || "文本节点"}」作歌词</span>
                        </button>
                    ) : null}
                    <span
                        className="text-xs tabular-nums"
                        style={{ color: exceeded ? theme.accent.danger : theme.node.muted }}
                    >
                        {charCount}/{maxChars}
                    </span>
                </div>
            </div>

            {boundTextNode ? (
                <div
                    data-testid="canvas-music-bound-lyrics"
                    className="flex items-start justify-between gap-2 rounded-[var(--r-md)] border px-2.5 py-2 text-xs leading-5"
                    style={{
                        borderColor: theme.toolbar.border,
                        background: theme.toolbar.itemHover,
                        color: theme.node.text,
                    }}
                >
                    <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 font-medium">
                            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">已绑定「{boundTextNode.title || "文本节点"}」作为歌词</span>
                        </div>
                        <p className="line-clamp-3 whitespace-pre-wrap break-words" style={{ color: theme.node.muted }}>
                            {boundText || "该文本节点当前为空，请先填写歌词内容"}
                        </p>
                    </div>
                    <button
                        type="button"
                        aria-label="解除歌词节点绑定"
                        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 text-xs font-medium transition-opacity hover:opacity-85"
                        style={{ color: theme.node.muted }}
                        onClick={onClearBoundTextNode}
                    >
                        <X className="size-3" aria-hidden="true" />
                        <span>解除</span>
                    </button>
                </div>
            ) : (
                <textarea
                    data-canvas-keyboard-scope
                    aria-label="歌词"
                    maxLength={maxChars}
                    value={lyrics}
                    placeholder={meta.lyricsPlaceholder}
                    className="thin-scrollbar block h-24 w-full resize-y rounded-[var(--r-md)] border px-2.5 py-2 text-[13px] leading-5 focus-visible:outline focus-visible:outline-1"
                    style={{
                        borderColor: missingRequired ? "var(--status-warning)" : theme.toolbar.border,
                        background: theme.toolbar.itemHover,
                        color: theme.node.text,
                        outlineColor: theme.node.activeStroke,
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                    onChange={(event) => onLyricsChange(event.target.value)}
                />
            )}

            {meta.helperNote ? (
                <p className="pb-0.5 text-xs leading-4" style={{ color: theme.node.muted }}>
                    {meta.helperNote}
                </p>
            ) : null}
        </div>
    );
}
