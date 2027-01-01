import { l, useI18n } from "@/i18n";
import { FileText, Link2, Music2, X } from "lucide-react";

import {
    musicModeDisabledReason,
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
    connectedRefKind,
    theme,
    onChange,
}: {
    availableModes: CanvasMusicMode[];
    selectedMode: CanvasMusicMode;
    connectedRefKind?: "audio" | "visual";
    theme: CanvasTheme;
    onChange: (mode: CanvasMusicMode) => void;
}) {
    useI18n();
    if (connectedRefKind === "audio" && availableModes.includes("remix")) {
        return (
            <span
                role="status"
                aria-label={l("当前为改词翻唱模式", "Remix mode active")}
                title={l("已连入参考音频，断开连线可恢复写歌", "Reference audio connected. Disconnect to return to songwriting")}
                data-canvas-no-drag
                data-canvas-no-zoom
                data-music-mode="remix"
                data-music-mode-badge="true"
                className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium leading-none"
                style={{
                    background: theme.toolbar.activeBg,
                    color: theme.toolbar.activeText,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <span aria-hidden="true">♪</span>
                <span>{musicModeLabel("remix")}</span>
            </span>
        );
    }
    if (connectedRefKind === "visual" && availableModes.includes("soundtrack")) {
        return (
            <span
                role="status"
                aria-label={l("当前为画面配乐模式", "Soundtrack mode active")}
                title={l("已连入画面素材，断开连线可恢复写歌", "Visual media connected. Disconnect to return to songwriting")}
                data-canvas-no-drag
                data-canvas-no-zoom
                data-music-mode="soundtrack"
                data-music-mode-badge="true"
                className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium leading-none"
                style={{
                    background: theme.toolbar.activeBg,
                    color: theme.toolbar.activeText,
                }}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <span>{musicModeLabel("soundtrack")}</span>
            </span>
        );
    }
    const primaryModes = (["prompt", "lyrics"] as const).filter((mode) => availableModes.includes(mode));
    const showInstrumentalToggle = availableModes.includes("instrumental");
    if (primaryModes.length <= 1 && !showInstrumentalToggle) return null;
    const isInstrumental = selectedMode === "instrumental";
    const refCounts = {
        audioCount: connectedRefKind === "audio" ? 1 : 0,
        imageCount: connectedRefKind === "visual" ? 1 : 0,
        videoCount: 0,
    };
    const instrumentalDisabledReason = musicModeDisabledReason("instrumental", refCounts);
    const instrumentalDisabled = Boolean(instrumentalDisabledReason);
    return (
        <div
            data-canvas-no-drag
            data-canvas-no-zoom
            className="inline-flex shrink-0 items-center gap-1.5"
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            {primaryModes.length > 0 ? (
                <div
                    role="tablist"
                    aria-label={l("音乐创作模式", "Music creation mode")}
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full p-0.5"
                    style={{ background: theme.toolbar.itemHover }}
                >
                    {primaryModes.map((mode) => {
                        const active = selectedMode === mode;
                        const disabledReason = musicModeDisabledReason(mode, refCounts);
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
            ) : null}
            {showInstrumentalToggle ? (
                <button
                    type="button"
                    aria-pressed={isInstrumental}
                    disabled={instrumentalDisabled}
                    title={instrumentalDisabledReason}
                    data-music-mode="instrumental"
                    className={`h-6 shrink-0 rounded-full border px-2 text-xs font-medium leading-none transition-colors ${instrumentalDisabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"}`}
                    style={{
                        borderColor: isInstrumental ? theme.toolbar.activeBg : theme.toolbar.border,
                        background: isInstrumental ? theme.toolbar.activeBg : "transparent",
                        color: isInstrumental ? theme.toolbar.activeText : theme.node.muted,
                    }}
                    onClick={() => {
                        if (!instrumentalDisabled) {
                            onChange(isInstrumental ? (primaryModes[0] ?? "prompt") : "instrumental");
                        }
                    }}
                >
                    {musicModeLabel("instrumental")}
                </button>
            ) : null}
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
    useI18n();
    const label = kind === "audio" ? l("请先连入 1 段要改词或混音的参考音频", "Connect a reference audio clip to remix") : l("请先连入 1 张图片或 1 段视频作为配乐画面", "Connect an image or video to score");
    const actionLabel = pickConnectActive ? (kind === "audio" ? l("点击画布音频…", "Click a canvas audio…") : l("点击画布素材…", "Click canvas media…")) : kind === "audio" ? l("连线音频", "Link audio") : l("连线素材", "Link media");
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
    useI18n();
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
                            title={l(`将「${firstQuickTextNode.title || "文本节点"}」用作歌词（未绑定的文本节点不参与生成）`, `Use "${firstQuickTextNode.title || "Text node"}" as lyrics (unbound text nodes are ignored)`)}
                            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-xs font-medium transition-opacity hover:opacity-85"
                            style={{
                                background: theme.toolbar.activeBg,
                                color: theme.node.text,
                            }}
                            onClick={() => onBindTextNode(firstQuickTextNode.id)}
                        >
                            <FileText className="size-3 shrink-0" aria-hidden="true" />
                            <span>{l(`用作歌词（${firstQuickTextNode.title || "文本节点"}）`, `Use as lyrics (${firstQuickTextNode.title || "Text node"})`)}</span>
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
                            <span className="truncate">{l(`已绑定「${boundTextNode.title || "文本节点"}」作为歌词`, `Bound "${boundTextNode.title || "Text node"}" as lyrics`)}</span>
                        </div>
                        <p className="line-clamp-3 whitespace-pre-wrap break-words" style={{ color: theme.node.muted }}>
                            {boundText || l("该文本节点当前为空，请先填写歌词内容", "This text node is empty. Add lyrics first.")}
                        </p>
                    </div>
                    <button
                        type="button"
                        aria-label={l("解除歌词节点绑定", "Unbind lyrics node")}
                        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1.5 text-xs font-medium transition-opacity hover:opacity-85"
                        style={{ color: theme.node.muted }}
                        onClick={onClearBoundTextNode}
                    >
                        <X className="size-3" aria-hidden="true" />
                        <span>{l("解除", "Unbind")}</span>
                    </button>
                </div>
            ) : (
                <textarea
                    data-canvas-keyboard-scope
                    aria-label={l("歌词", "Lyrics")}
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
