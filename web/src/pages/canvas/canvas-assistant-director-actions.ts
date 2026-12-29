import type { AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import { formatVideoTimestampLabel } from "@/lib/canvas/canvas-video-timestamp";
import type {
    AgentChatReference,
    AssistantAttachment,
    AssistantSkillSelection,
    CreateAssistantMandateInput,
} from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";

export { formatVideoTimestampLabel };

export type DirectorStyleStarter = {
    id: string;
    label: string;
    hint: string;
    draft: string;
};

/** 对应官方技能 beeftv-director-styles 的 5 套旗舰导演风格起手模板。 */
export const DIRECTOR_STYLE_STARTERS: readonly DirectorStyleStarter[] = [
    {
        id: "cinematic-action",
        label: "电影实拍动作",
        hint: "16:9 · 强光影动势与拟音",
        draft: "请读取导演风格模板库，按「电影级实拍动作」风格帮我拍一条约 30 秒的 16:9 短片。先花 0 元用简短导演简报和我确认三段剧情与试样策略，我的主题是：",
    },
    {
        id: "dark-fantasy",
        label: "暗黑奇幻史诗",
        hint: "16:9 · 体积雾与巨物尺度",
        draft: "请读取导演风格模板库，按「暗黑奇幻史诗」风格帮我拍一条约 30 秒的 16:9 短片（含主角三视图锚点与高潮接镜）。先用简短导演简报和我确认，主题是：",
    },
    {
        id: "tech-doc",
        label: "自然/科技纪录",
        hint: "长焦观察 · 统一克制旁白",
        draft: "请读取导演风格模板库，按「自然 / 科技硬核纪录」风格帮我拍一条约 45 秒的短片（统一旁白音色 + 克制 BGM）。先用简短导演简报和我确认，主题是：",
    },
    {
        id: "pixar-twist",
        label: "皮克斯 3D 反转",
        hint: "角色表演 · 喜剧停顿反转",
        draft: "请读取导演风格模板库，按「皮克斯风 3D 反转动画」风格帮我拍一条约 25 秒的短片（先锁主角 3D 三视图，再做反转爆点）。先用简短导演简报和我确认，主题是：",
    },
    {
        id: "portrait-minidoc",
        label: "电影人物微纪录",
        hint: "50mm 窗光 · 手部 B-roll",
        draft: "请读取导演风格模板库，按「电影感人物微纪录」风格帮我拍一条约 30 秒的短片（50mm 自然窗光 + 贴耳独白与生活环境音）。先用简短导演简报和我确认，主题是：",
    },
];

export type AssistantComposerRequest = {
    id: number;
    text: string;
    handoffKey?: string;
    nodeIds?: string[];
    references?: AgentChatReference[];
    attachments?: AssistantAttachment[];
    files?: File[];
    /** Ephemeral region/stage capture uploads bound directly to a quote chip (skip asset library & render inline spinner on the quote card). */
    quoteUploads?: Array<{ quoteId: string; file: File }>;
    quotes?: AssistantComposerQuote[];
    skills?: AssistantSkillSelection[];
    initialMandate?: CreateAssistantMandateInput;
    optOutDefaultMandate?: boolean;
    autoSend?: boolean;
    insertNodeTokens?: boolean;
    focusOnly?: boolean;
};

/** 图片涂鸦标注完成后，「发给助手重做」发给助手的精准返工指令。 */
export function buildAnnotationReworkPrompt(sourceNode: Pick<CanvasNodeData, "id">, annotatedNodeId: string, instruction?: string): string {
    const base = `我刚在 @[node:${sourceNode.id}] 上画了修改标注，标注图已保存为 @[node:${annotatedNodeId}]。请先看标注图确认我圈出或写明的位置，然后只针对标注部位重修原图（保持其他画面与角色一致），具体修改要求：`;
    const clean = instruction?.trim();
    return clean ? `${base}${clean}` : base;
}

/** 视频播放器点击「让助手改这一秒」后，发给助手的时间点局部精修指令。 */
export function buildVideoTimestampReworkPrompt(node: Pick<CanvasNodeData, "id">, seconds: number, instruction?: string): string {
    const clamped = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const ms = Math.round(clamped * 1000);
    const label = formatVideoTimestampLabel(clamped);
    const base = `请重点查看 @[node:${node.id}] 第 ${label}（约 ${ms}ms）附近的画面、动作与声音，我想局部调整这里：`;
    const clean = instruction?.trim();
    return clean ? `${base}${clean}` : base;
}
