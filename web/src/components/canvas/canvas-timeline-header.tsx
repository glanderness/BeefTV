import { Tooltip } from "antd";
import { ArrowLeft, Clapperboard, Sparkles } from "lucide-react";
import type { CanvasTheme } from "@/lib/canvas-theme";

export type CanvasTimelineHeaderProps = {
    theme: CanvasTheme;
    advancedMode: boolean;
    onChangeAdvancedMode: (next: boolean) => void;
    saving: boolean;
    finalizingExport: boolean;
    onClose: () => void;
    onRequestAgentEdit?: (prompt: string) => void;
};

const TIMELINE_AGENT_EDIT_PROMPT =
    "请帮我基于当前画布已就绪的视频/音频素材，先用 media.check / media.review 做本地黑场与静音检查，再自动完成粗剪、叠化转场、多轨音量均衡（-14 LUFS）与字幕校对（如需补「AI生成」合规角标可调用 canvas.video.add_label），最后调用 canvas.timeline.deliver 一次保存时间线、免费本地渲染成片并导出工程包。";

/**
 * 多轨时间线弹窗顶部标题栏：提供「精简审片 | 高级剪辑」视图切换与 Agent 一键粗剪入口。
 */
export function CanvasTimelineHeader({
    theme,
    advancedMode,
    onChangeAdvancedMode,
    saving,
    finalizingExport,
    onClose,
    onRequestAgentEdit,
}: CanvasTimelineHeaderProps) {
    const modeTabStyle = (active: boolean) => (
        active
            ? {
                  background: theme.accent.primary,
                  color: theme.accent.onPrimary,
              }
            : {
                  background: "transparent",
                  color: theme.node.muted,
              }
    );

    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 pr-10">
            <button
                type="button"
                disabled={saving || finalizingExport}
                onClick={onClose}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                style={{ borderColor: theme.toolbar.border, background: theme.node.fill, color: theme.node.text }}
            >
                <ArrowLeft className="size-3.5" />
                <span>返回</span>
            </button>
            <span className="grid size-8 shrink-0 place-items-center rounded-lg" style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}>
                <Clapperboard className="size-4" />
            </span>
            <div className="min-w-0">
                <div className="truncate text-[var(--fs-heading-lg)] font-medium leading-6">多轨时间线</div>
            </div>
            <div
                role="tablist"
                aria-label="时间线视图模式"
                className="inline-flex shrink-0 items-center rounded-lg border p-0.5"
                style={{ borderColor: theme.toolbar.border, background: theme.node.fill }}
            >
                <button
                    type="button"
                    role="tab"
                    aria-selected={!advancedMode}
                    data-testid="timeline-mode-simple"
                    onClick={() => onChangeAdvancedMode(false)}
                    className="h-6 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                    style={modeTabStyle(!advancedMode)}
                >
                    精简审片
                </button>
                <Tooltip title="展开完整剪辑工具：画幅与帧率、音量/淡入淡出、转场、快捷键，以及导出达芬奇 / PR / FCP 工程">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={advancedMode}
                        data-testid="timeline-mode-advanced"
                        onClick={() => onChangeAdvancedMode(true)}
                        className="h-6 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                        style={modeTabStyle(advancedMode)}
                    >
                        高级剪辑
                    </button>
                </Tooltip>
            </div>
            {onRequestAgentEdit ? (
                <button
                    type="button"
                    data-testid="timeline-agent-auto-edit"
                    disabled={saving || finalizingExport}
                    onClick={() => {
                        onClose();
                        onRequestAgentEdit(TIMELINE_AGENT_EDIT_PROMPT);
                    }}
                    className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                    style={{ borderColor: theme.accent.primary, background: theme.accent.primarySoft, color: theme.accent.primary }}
                >
                    <Sparkles className="size-3.5" />
                    <span>Agent 一键粗剪与过审</span>
                </button>
            ) : null}
        </div>
    );
}
