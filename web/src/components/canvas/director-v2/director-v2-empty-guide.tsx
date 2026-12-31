import { useState } from "react";
import { PlayCircle, Sparkles, Wand2, X } from "lucide-react";

import { DIRECTOR_QUICK_PROMPTS } from "@/lib/director-v2/prompt-stage";

type DirectorV2QuickPromptBarProps = {
    isEmptyStage: boolean;
    readOnly: boolean;
    lastSummary?: string | null;
    onApplyPrompt: (prompt: string) => void;
    onAskAssistant?: (prompt: string) => void;
    onStartInteractiveTour: () => void;
    onDismiss: () => void;
};

/**
 * Quiet, non-blocking bottom prompt bar that replaces the old stiff modal onboarding card:
 * lets novices type 1 sentence (or click an inspiration chip) to auto-block cast, poses & shots
 * in 3D, or launch the live animated spotlight tour over the real controls.
 */
export function DirectorV2QuickPromptBar({
    isEmptyStage,
    readOnly,
    lastSummary,
    onApplyPrompt,
    onAskAssistant,
    onStartInteractiveTour,
    onDismiss,
}: DirectorV2QuickPromptBarProps) {
    const [prompt, setPrompt] = useState("");

    const submit = () => {
        const trimmed = prompt.trim();
        if (!trimmed || readOnly) return;
        onApplyPrompt(trimmed);
        setPrompt("");
    };

    return (
        <div
            data-testid="director-v2-empty-guide"
            data-tour-id="director-prompt-bar"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-enter mb-2 flex w-[min(660px,100%)] flex-col gap-2 rounded-2xl p-2.5 text-[12px]"
        >
            <div className="flex items-center gap-1.5">
                <span
                    className="grid size-7 shrink-0 place-items-center rounded-xl text-sky-400"
                    style={{ background: "var(--director-chip-bg)" }}
                >
                    <Wand2 className="size-3.5" />
                </span>
                <input
                    value={prompt}
                    disabled={readOnly}
                    aria-label="一句话自动摆戏"
                    placeholder="说一句剧情自动摆戏，如：雨夜巷口两人对峙，全景切环绕"
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            submit();
                        }
                    }}
                    className="h-7 min-w-0 flex-1 bg-transparent px-1 text-[12px] outline-none placeholder:opacity-75 disabled:opacity-45"
                />
                <button
                    type="button"
                    data-testid="director-prompt-apply"
                    disabled={readOnly || !prompt.trim()}
                    onClick={submit}
                    className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-xl px-2.5 text-[11px] font-semibold disabled:opacity-40"
                    style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                >
                    <span>自动摆戏</span>
                </button>
                {onAskAssistant ? (
                    <button
                        type="button"
                        disabled={readOnly}
                        title="把剧情交给右侧 AI 助手深度编排"
                        onClick={() =>
                            onAskAssistant(
                                prompt.trim()
                                    ? `请在当前 3D 导演片场里帮我按这段剧情排好场景、角色动作和多镜运镜：${prompt.trim()}`
                                    : "请帮我在当前 3D 导演片场里编排一场 2 镜电影感分镜，并教我如何导出成片。",
                            )
                        }
                        className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-xl border px-2 text-[11px] font-medium disabled:opacity-40"
                        style={{
                            borderColor: "var(--director-glass-border)",
                            background: "var(--director-chip-bg)",
                        }}
                    >
                        <Sparkles className="size-3 text-sky-400" />
                        <span>问助手</span>
                    </button>
                ) : null}
                <button
                    type="button"
                    data-testid="director-launch-tour"
                    title="播放 3D 片场交互式动画教程"
                    onClick={onStartInteractiveTour}
                    className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-xl border px-2 text-[11px] font-medium"
                    style={{
                        borderColor: "var(--director-glass-border)",
                        background: "var(--director-chip-bg)",
                    }}
                >
                    <PlayCircle className="size-3.5 text-sky-400" />
                    <span>动画教程</span>
                </button>
                <button
                    type="button"
                    aria-label="收起快捷摆戏栏"
                    onClick={onDismiss}
                    className="director-btn-spring grid size-6 shrink-0 place-items-center rounded-full opacity-70 hover:opacity-100"
                    style={{ background: "var(--director-chip-bg)" }}
                >
                    <X className="size-3.5" />
                </button>
            </div>

            {isEmptyStage ? (
                <div className="flex flex-wrap items-center gap-1.5 pl-1">
                    <span className="text-[11px]" style={{ color: "var(--director-hud-faint)" }}>
                        试试一键摆戏：
                    </span>
                    {DIRECTOR_QUICK_PROMPTS.map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            data-testid={`director-quick-preset-${preset.id}`}
                            disabled={readOnly}
                            onClick={() => onApplyPrompt(preset.prompt)}
                            className="director-btn-spring rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors hover:border-[var(--director-glass-border-strong)] disabled:opacity-40"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            {preset.label}
                        </button>
                    ))}
                </div>
            ) : lastSummary ? (
                <div className="flex items-center justify-between gap-2 pl-1 text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                    <span>{lastSummary}</span>
                </div>
            ) : null}
        </div>
    );
}

/** Backwards-compatible alias for tests or callers importing the previous symbol. */
export const DirectorV2EmptyGuide = DirectorV2QuickPromptBar;
