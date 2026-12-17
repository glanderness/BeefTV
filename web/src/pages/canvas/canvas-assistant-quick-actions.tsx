import { FolderOpen, Sparkles, Upload } from "lucide-react";
import { useId, useRef } from "react";
import type { AssistantPlan } from "@/services/api/agent-assistant";

export type AssistantQuickActionItem =
    | {
        id: string;
        kind: "upload";
        label: string;
        accept: string;
        primary?: boolean;
    }
    | {
        id: string;
        kind: "assets";
        label: string;
    }
    | {
        id: string;
        kind: "reply";
        label: string;
        replyText: string;
        primary?: boolean;
    };

const UPLOAD_REQUEST_RE = /(?:请把|请上传|先上传|拖入|提供|发我|缺少|还没(?:看到|上传|收到)|待提供).{0,20}(?:主角参考图|主角图|人物参考图|人物图|商品图|参考图|定妆图|口播视频|口播原片|参考音频|音频|图片|原片|视频)/u;
const NEEDS_VIDEO_RE = /(?:口播视频|口播原片|上传.*视频|待处理视频)/u;
const NEEDS_AUDIO_RE = /(?:参考音频|干声|音色样本|上传.*音频)/u;
const NEEDS_HERO_DRAFT_RE = /(?:(?:先用生图|先按文字|可以先用生图|也能先用生图|为你先|帮你先|给你先|先帮你|先给你).{0,10}(?:生成|画|出).{0,8}(?:定妆|锚点)[图照]?|需要你描述人物长相)/u;
const AUDIO_CHOICE_RE = /(?:保留原片原声|要不要保留原声|换(?:成|成目标)?中文|另配.*配音)/u;

/**
 * 基于助手最新一轮文本回复与计划步骤，推导用户可一键点击的后续动作，
 * 让缺失参考图、口播视频或声音决策时不必再手打回复。
 */
export function deriveAssistantQuickActions(input: {
    reply: string;
    plan?: AssistantPlan | null;
    hasPendingProposals?: boolean;
}): AssistantQuickActionItem[] {
    if (input.hasPendingProposals) return [];
    const reply = input.reply.trim();
    const needsUserStep = input.plan?.items.find((step) => step.status === "needs_user");
    const combined = `${reply}\n${needsUserStep?.title || ""}\n${needsUserStep?.note || ""}`;
    if (!reply && !needsUserStep) return [];

    const actions: AssistantQuickActionItem[] = [];
    const wantsUpload = UPLOAD_REQUEST_RE.test(combined) || Boolean(needsUserStep);
    if (wantsUpload) {
        const accept = NEEDS_VIDEO_RE.test(combined)
            ? "video/*"
            : NEEDS_AUDIO_RE.test(combined)
                ? "audio/*,image/*"
                : "image/*,video/*,audio/*";
        actions.push({
            id: "quick-upload",
            kind: "upload",
            label: NEEDS_VIDEO_RE.test(combined) ? "上传口播视频" : "上传参考素材",
            accept,
            primary: !NEEDS_HERO_DRAFT_RE.test(combined),
        });
        actions.push({
            id: "quick-assets",
            kind: "assets",
            label: "从资产库选择",
        });
    }

    if (NEEDS_HERO_DRAFT_RE.test(combined)) {
        actions.push({
            id: "quick-generate-anchor",
            kind: "reply",
            label: "先帮我生成定妆图",
            replyText: "我手头暂时没有主角图，请你直接按刚才选择的方向先帮我生成一张主角定妆图给我确认。",
            primary: true,
        });
    }

    if (AUDIO_CHOICE_RE.test(combined)) {
        actions.push({
            id: "quick-keep-audio",
            kind: "reply",
            label: "保留原片原声",
            replyText: "声音保留原片原声，不用分离改配音。",
        });
        actions.push({
            id: "quick-dub-cn",
            kind: "reply",
            label: "改配中文配音",
            replyText: "请先免费分离原片人声保留背景环境音，再帮我配中文旁白/配音。",
        });
    }

    return actions.slice(0, 4);
}

export function CanvasAssistantQuickActions({
    actions,
    disabled,
    onAttachFiles,
    onOpenAssets,
    onReply,
}: {
    actions: readonly AssistantQuickActionItem[];
    disabled?: boolean;
    onAttachFiles?: (files: File[]) => void;
    onOpenAssets?: () => void;
    onReply?: (text: string) => void;
}) {
    const fileInputId = useId();
    const fileInputRef = useRef<HTMLInputElement>(null);

    if (!actions.length) return null;

    const uploadAction = actions.find((item) => item.kind === "upload");

    return (
        <div className="canvas-assistant-quick-actions" role="group" aria-label="快捷下一步">
            {uploadAction && onAttachFiles ? (
                <input
                    ref={fileInputRef}
                    id={fileInputId}
                    type="file"
                    accept={uploadAction.accept}
                    multiple
                    className="sr-only"
                    onChange={(event) => {
                        const files = event.target.files ? Array.from(event.target.files) : [];
                        if (files.length > 0) onAttachFiles(files);
                        event.target.value = "";
                    }}
                />
            ) : null}
            {actions.map((action) => {
                if (action.kind === "upload") {
                    if (!onAttachFiles) return null;
                    return (
                        <button
                            key={action.id}
                            type="button"
                            disabled={disabled}
                            className={`canvas-assistant-quick-btn${action.primary ? " is-primary" : ""}`}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Upload size={12.5} aria-hidden="true" />
                            <span>{action.label}</span>
                        </button>
                    );
                }
                if (action.kind === "assets") {
                    if (!onOpenAssets) return null;
                    return (
                        <button
                            key={action.id}
                            type="button"
                            disabled={disabled}
                            className="canvas-assistant-quick-btn"
                            onClick={onOpenAssets}
                        >
                            <FolderOpen size={12.5} aria-hidden="true" />
                            <span>{action.label}</span>
                        </button>
                    );
                }
                if (!onReply) return null;
                return (
                    <button
                        key={action.id}
                        type="button"
                        disabled={disabled}
                        className={`canvas-assistant-quick-btn${action.primary ? " is-primary" : ""}`}
                        onClick={() => onReply(action.replyText)}
                    >
                        <Sparkles size={12.5} aria-hidden="true" />
                        <span>{action.label}</span>
                    </button>
                );
            })}
        </div>
    );
}
