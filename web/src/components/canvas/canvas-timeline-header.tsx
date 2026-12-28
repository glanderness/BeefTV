import type { ReactNode } from "react";
import { ArrowLeft, Sparkles } from "lucide-react";
import { Tooltip } from "@/components/ui/base/tooltip";
import { useI18n } from "@/i18n";

export type CanvasTimelineHeaderProps = {
    children: ReactNode;
    saving: boolean;
    finalizingExport: boolean;
    onClose: () => void;
    onRequestAgentEdit?: (prompt: string) => void;
};

const TIMELINE_AGENT_EDIT_PROMPT_ZH =
    "请帮我基于当前画布已就绪的视频/音频素材，先用 media.check / media.review 做本地黑场与静音检查，再自动完成粗剪、叠化转场、多轨音量均衡（-14 LUFS）与字幕校对（如需补「AI生成」合规角标可调用 canvas.video.add_label），最后调用 canvas.timeline.deliver 一次保存时间线、免费本地渲染成片并导出工程包。";

const TIMELINE_AGENT_EDIT_PROMPT_EN =
    "Using the ready video and audio clips on this canvas, run media.check / media.review for black frames and audio drop-outs, assemble a rough cut with smooth transitions, -14 LUFS loudness normalization, and synced subtitles, then call canvas.timeline.deliver to save the timeline, render the final cut, and export the project package.";

/**
 * 剪辑弹窗的返回、工程工具与 Agent 粗剪入口。
 */
export function CanvasTimelineHeader({
    children,
    saving,
    finalizingExport,
    onClose,
    onRequestAgentEdit,
}: CanvasTimelineHeaderProps) {
    const { isEn, l } = useI18n();
    const agentPrompt = isEn ? TIMELINE_AGENT_EDIT_PROMPT_EN : TIMELINE_AGENT_EDIT_PROMPT_ZH;
    return (
        <div className="timeline-heading">
            <div className="flex min-w-0 items-center gap-2">
                <button type="button" aria-label={l("返回", "Back")} title={l("返回画布", "Back to Canvas")} className="timeline-icon"
                    disabled={saving || finalizingExport} onClick={onClose}>
                    <ArrowLeft size={17} />
                </button>
                <span className="truncate text-base font-semibold">{l("剪辑", "Timeline")}</span>
                {children}
            </div>
            {onRequestAgentEdit ? (
                <Tooltip title={l("交给 Agent 粗剪、检查并导出成片", "Let Agent assemble, review, and render the cut")}>
                    <button type="button" className="timeline-agent" data-testid="timeline-agent-auto-edit"
                        aria-label={l("用 Agent 帮你剪辑", "Edit with Agent")} disabled={saving || finalizingExport}
                        onClick={() => onRequestAgentEdit(agentPrompt)}>
                        <Sparkles size={15} />
                        <span>{l("用 Agent 帮你剪辑", "Edit with Agent")}</span>
                    </button>
                </Tooltip>
            ) : null}
        </div>
    );
}
