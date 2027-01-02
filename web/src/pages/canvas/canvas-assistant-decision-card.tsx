import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Crosshair, Eye, FolderOpen, Maximize2, Sparkles, Upload } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { AppModal } from "@/components/ui/product/app-modal";
import { useI18n } from "@/i18n";
import type {
    AssistantPendingDecisionCard,
    DecisionCardSubmissionPayload,
    DecisionMediaItem,
} from "@/services/api/assistant-decision-cards";
import type { CanvasNodeData } from "@/types/canvas";
import { CanvasNodeType } from "@/types/canvas";
import { CanvasAssistantWidgetFrame, type WidgetDraftValue } from "./canvas-assistant-widget-frame";
import "./canvas-assistant-decision-card.css";

type Props = {
    card: AssistantPendingDecisionCard;
    nodes?: CanvasNodeData[];
    busy?: boolean;
    disabled?: boolean;
    feedback?: string;
    onLocateNodes?: (nodeIds: string[]) => void;
    onQuickAttachFiles?: (files: File[]) => void;
    onQuickOpenAssets?: () => void;
    onSubmit: (cardId: string, payload: DecisionCardSubmissionPayload) => Promise<boolean> | void;
};

const CARD_TYPE_BADGES: Record<AssistantPendingDecisionCard["cardType"], [string, string]> = {
    question: ["方向确认", "Direction"],
    asset_input: ["素材供给", "Assets"],
    media_pick: ["候选挑拣", "Pick media"],
    media_compare: ["对比审片", "Compare"],
    plan_choice: ["方案拍板", "Choose plan"],
    interactive_widget: ["互动小工具", "Interactive widget"],
};

function resolveNodePreview(node: CanvasNodeData | undefined): {
    kind: "image" | "video" | "audio" | "none";
    url?: string;
    title?: string;
} {
    if (!node) return { kind: "none" };
    const meta = (node.metadata || {}) as Record<string, unknown>;
    const raw = [meta.previewUrl, meta.thumbnailUrl, meta.url, (node as { content?: unknown }).content].find(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
    ) || "";
    const url = raw.trim();
    const isMediaUrl = Boolean(url && /^(?:https?:|blob:|data:|\/api\/)/i.test(url));
    if (node.type === CanvasNodeType.Image && isMediaUrl) return { kind: "image", url, title: node.title };
    if (node.type === CanvasNodeType.Video && isMediaUrl) return { kind: "video", url, title: node.title };
    if (node.type === CanvasNodeType.Audio && isMediaUrl) return { kind: "audio", url, title: node.title };
    return { kind: "none", title: node.title };
}

export function CanvasAssistantDecisionCard({
    card,
    nodes = [],
    busy = false,
    disabled = false,
    feedback,
    onLocateNodes,
    onQuickAttachFiles,
    onQuickOpenAssets,
    onSubmit,
}: Props) {
    const { l } = useI18n();
    const fileInputId = useId();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
    const badgePair = CARD_TYPE_BADGES[card.cardType];

    // 1. question state
    const [answers, setAnswers] = useState<Record<string, { selectedIds: string[]; useCustom?: boolean; customText?: string }>>(() => {
        const init: Record<string, { selectedIds: string[]; useCustom?: boolean; customText?: string }> = {};
        for (const q of card.questions || []) {
            const rec = q.options.find((o) => o.recommended);
            init[q.id] = { selectedIds: rec ? [rec.id] : [], useCustom: false, customText: "" };
        }
        return init;
    });

    // 2. media_pick state
    const [pickedIds, setPickedIds] = useState<string[]>(() => {
        const rec = (card.items || []).find((it) => it.recommended);
        return rec ? [rec.id] : [];
    });

    // 3. media_compare state
    const [compareVerdict, setCompareVerdict] = useState<"pick" | "rework">("pick");
    const [comparePickedId, setComparePickedId] = useState<string>(() => {
        const rec = (card.items || []).find((it) => it.recommended);
        return rec?.id || card.items?.[0]?.id || "";
    });
    const [compareIssues, setCompareIssues] = useState<string[]>([]);
    const [compareModalOpen, setCompareModalOpen] = useState(false);
    const [zoomedItem, setZoomedItem] = useState<DecisionMediaItem | null>(null);

    // 4. plan_choice state
    const [selectedPlanId, setSelectedPlanId] = useState<string>(() => {
        const rec = (card.options || []).find((o) => o.recommended);
        return rec?.id || card.options?.[0]?.id || "";
    });

    // 5. asset_input state (existing canvas node selection)
    const [selectedCanvasNodeIds, setSelectedCanvasNodeIds] = useState<string[]>([]);

    // 6. interactive_widget live draft state (host owns the single primary submit button)
    const [widgetDraft, setWidgetDraft] = useState<WidgetDraftValue | null>(null);
    const [widgetExpanded, setWidgetExpanded] = useState(false);
    const [widgetReadyPulse, setWidgetReadyPulse] = useState(false);
    const primarySubmitRef = useRef<HTMLButtonElement>(null);
    const pulseTimerRef = useRef<number | null>(null);

    useEffect(() => () => {
        if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
    }, []);

    // shared optional note
    const [note, setNote] = useState("");

    const candidateCanvasNodes = useMemo(() => {
        if (card.cardType !== "asset_input") return [];
        return nodes.filter((n) => {
            if (card.mediaKind === "image") return n.type === CanvasNodeType.Image;
            if (card.mediaKind === "video") return n.type === CanvasNodeType.Video;
            if (card.mediaKind === "audio") return n.type === CanvasNodeType.Audio;
            return n.type === CanvasNodeType.Image || n.type === CanvasNodeType.Video || n.type === CanvasNodeType.Audio;
        }).slice(0, 6);
    }, [card.cardType, card.mediaKind, nodes]);

    const toggleQuestionOption = (qId: string, optId: string, multiSelect: boolean) => {
        setAnswers((prev) => {
            const cur = prev[qId] || { selectedIds: [], useCustom: false, customText: "" };
            if (multiSelect) {
                const exists = cur.selectedIds.includes(optId);
                return { ...prev, [qId]: { ...cur, selectedIds: exists ? cur.selectedIds.filter((id) => id !== optId) : [...cur.selectedIds, optId] } };
            }
            return { ...prev, [qId]: { ...cur, selectedIds: [optId], useCustom: false } };
        });
    };

    const togglePickItem = (itemId: string) => {
        if (card.selectionMode === "multi") {
            setPickedIds((prev) => {
                if (prev.includes(itemId)) return prev.filter((id) => id !== itemId);
                const max = card.maxSelect || (card.items?.length ?? 8);
                return prev.length >= max ? [...prev.slice(1), itemId] : [...prev, itemId];
            });
        } else {
            setPickedIds([itemId]);
        }
    };

    const canSubmit = (() => {
        if (busy || disabled) return false;
        if (card.cardType === "question") {
            return (card.questions || []).every((q) => {
                const ans = answers[q.id];
                return Boolean((ans?.selectedIds?.length || 0) > 0 || (ans?.useCustom && ans.customText?.trim()));
            });
        }
        if (card.cardType === "media_pick") {
            return pickedIds.length >= (card.minSelect || 1);
        }
        if (card.cardType === "media_compare") {
            return compareVerdict === "rework" ? (compareIssues.length > 0 || Boolean(note.trim())) : Boolean(comparePickedId);
        }
        if (card.cardType === "plan_choice") {
            return Boolean(selectedPlanId);
        }
        if (card.cardType === "asset_input") {
            return selectedCanvasNodeIds.length > 0;
        }
        if (card.cardType === "interactive_widget") {
            return Boolean(widgetDraft !== null || note.trim());
        }
        return true;
    })();

    const handlePrimarySubmit = () => {
        if (!canSubmit) return;
        const cleanNote = note.trim() || undefined;
        if (card.cardType === "question") {
            const payloadAnswers: Record<string, { selectedIds: string[]; customText?: string }> = {};
            for (const q of card.questions || []) {
                const ans = answers[q.id];
                payloadAnswers[q.id] = {
                    selectedIds: ans?.selectedIds || [],
                    ...(ans?.useCustom && ans.customText?.trim() ? { customText: ans.customText.trim() } : {}),
                };
            }
            void onSubmit(card.cardId, { action: "submit", answers: payloadAnswers, note: cleanNote });
            return;
        }
        if (card.cardType === "media_pick") {
            void onSubmit(card.cardId, { action: "submit", selectedIds: pickedIds, note: cleanNote });
            return;
        }
        if (card.cardType === "media_compare") {
            void onSubmit(card.cardId, {
                action: "submit",
                verdict: compareVerdict,
                ...(compareVerdict === "pick" ? { pickedId: comparePickedId } : {}),
                ...(compareIssues.length > 0 ? { issueTags: compareIssues } : {}),
                note: cleanNote,
            });
            return;
        }
        if (card.cardType === "plan_choice") {
            void onSubmit(card.cardId, { action: "submit", optionId: selectedPlanId, note: cleanNote });
            return;
        }
        if (card.cardType === "asset_input") {
            void onSubmit(card.cardId, { action: "submit", source: "canvas", nodeIds: selectedCanvasNodeIds, note: cleanNote });
            return;
        }
        if (card.cardType === "interactive_widget") {
            return onSubmit(card.cardId, {
                action: "submit",
                ...(widgetDraft !== null ? { widgetData: widgetDraft.data, ...(widgetDraft.summary ? { widgetSummary: widgetDraft.summary } : {}) } : {}),
                note: cleanNote,
            });
        }
    };

    const acceptAttr = card.mediaKind === "video"
        ? "video/*"
        : card.mediaKind === "audio"
          ? "audio/*"
          : card.mediaKind === "image"
            ? "image/*"
            : "image/*,video/*,audio/*";

    return (
        <div className="canvas-assistant-card dc-card" role="region" aria-label={card.title}>
            <div className="dc-head">
                <span className="dc-head-left">
                    <span className="canvas-assistant-status-dot" data-tone="pending" aria-hidden="true" />
                    <strong className="dc-title">{card.title}</strong>
                </span>
                {card.cardType === "interactive_widget" && card.widgetHtml ? (
                    <button
                        type="button"
                        className="dc-mini-btn"
                        disabled={busy || disabled}
                        onClick={() => setWidgetExpanded(true)}
                    >
                        <Maximize2 size={12} />
                        <span>{l("放大操作", "Expand")}</span>
                    </button>
                ) : (
                    <span className="dc-badge">{badgePair ? l(badgePair[0], badgePair[1]) : card.cardType}</span>
                )}
            </div>
            {card.summary ? <p className="dc-summary">{card.summary}</p> : null}

            {card.cardType === "question" ? (
                <div className="dc-questions">
                    {(card.questions || []).map((q, qIndex) => {
                        const ans = answers[q.id] || { selectedIds: [], useCustom: false, customText: "" };
                        return (
                            <div key={q.id} className="dc-question-block">
                                <div className="dc-question-prompt">
                                    {(card.questions?.length || 0) > 1 && !/^\s*\d+[.)、]/.test(q.prompt) ? `${qIndex + 1}. ` : ""}
                                    {q.prompt}
                                    {q.multiSelect ? <span className="dc-hint">{l("（可多选）", " (multi-select)")}</span> : null}
                                </div>
                                <div className="dc-options-grid">
                                    {q.options.map((opt) => {
                                        const active = ans.selectedIds.includes(opt.id);
                                        return (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                disabled={busy || disabled}
                                                className="dc-option-btn"
                                                data-active={active ? "true" : "false"}
                                                aria-pressed={active}
                                                onClick={() => toggleQuestionOption(q.id, opt.id, Boolean(q.multiSelect))}
                                            >
                                                <span className="dc-option-top">
                                                    <span className="dc-option-label">{opt.label}</span>
                                                    {opt.recommended ? <span className="dc-rec-pill">{l("推荐", "Recommended")}</span> : null}
                                                </span>
                                                {opt.description ? <span className="dc-option-desc">{opt.description}</span> : null}
                                            </button>
                                        );
                                    })}
                                    <button
                                        type="button"
                                        disabled={busy || disabled}
                                        className="dc-option-btn dc-option-other"
                                        data-active={ans.useCustom ? "true" : "false"}
                                        aria-pressed={Boolean(ans.useCustom)}
                                        onClick={() => setAnswers((prev) => ({
                                            ...prev,
                                            [q.id]: {
                                                ...ans,
                                                selectedIds: q.multiSelect ? ans.selectedIds : [],
                                                useCustom: !ans.useCustom,
                                            },
                                        }))}
                                    >
                                        <span className="dc-option-label">{l("其他（自己写）", "Other (custom)")}</span>
                                    </button>
                                </div>
                                {ans.useCustom ? (
                                    <input
                                        type="text"
                                        className="dc-input"
                                        disabled={busy || disabled}
                                        placeholder={l("写下你的想法…", "Write your idea…")}
                                        value={ans.customText || ""}
                                        onChange={(e) => setAnswers((prev) => ({
                                            ...prev,
                                            [q.id]: { ...ans, useCustom: true, customText: e.target.value },
                                        }))}
                                    />
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            ) : null}

            {card.cardType === "asset_input" ? (
                <div className="dc-asset-body">
                    {onQuickAttachFiles ? (
                        <input
                            ref={fileInputRef}
                            id={fileInputId}
                            type="file"
                            accept={acceptAttr}
                            multiple={(card.maxCount || 1) > 1}
                            className="sr-only"
                            onChange={(e) => {
                                const files = e.target.files ? Array.from(e.target.files) : [];
                                if (files.length > 0) {
                                    onQuickAttachFiles(files);
                                    void onSubmit(card.cardId, { action: "cancel", note: l("用户正在通过对话框上传本地素材，请等待下一条带素材的消息后再继续。", "The user is uploading local assets in the composer. Wait for the next message with attachments before continuing.") });
                                }
                                e.target.value = "";
                            }}
                        />
                    ) : null}
                    <div className="dc-asset-actions">
                        <button
                            type="button"
                            className="dc-action-tile"
                            disabled={busy || disabled || !onQuickAttachFiles}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Upload size={14} aria-hidden="true" />
                            <span>{l("上传本地素材", "Upload local assets")}</span>
                        </button>
                        <button
                            type="button"
                            className="dc-action-tile"
                            disabled={busy || disabled || !onQuickOpenAssets}
                            onClick={() => {
                                onQuickOpenAssets?.();
                                void onSubmit(card.cardId, { action: "cancel", note: l("用户正在从资产库挑选素材，请等待下一条带素材的消息后再继续。", "The user is picking assets from the library. Wait for the next message with attachments before continuing.") });
                            }}
                        >
                            <FolderOpen size={14} aria-hidden="true" />
                            <span>{l("从资产库挑选", "Pick from Library")}</span>
                        </button>
                        {card.allowAiFallback !== false ? (
                            <button
                                type="button"
                                className="dc-action-tile dc-action-tile-accent"
                                disabled={busy || disabled}
                                onClick={() => void onSubmit(card.cardId, { action: "submit", source: "ai_fallback", note: note.trim() || undefined })}
                            >
                                <Sparkles size={14} aria-hidden="true" />
                                <span>{card.fallbackLabel || l("先让 AI 帮我生成", "Let AI generate a placeholder")}</span>
                            </button>
                        ) : null}
                    </div>
                    {candidateCanvasNodes.length > 0 ? (
                        <div className="dc-canvas-pick-section">
                            <span className="dc-hint">{l("或直接选用当前画布已有素材：", "Or pick existing canvas assets:")}</span>
                            <div className="dc-chip-row">
                                {candidateCanvasNodes.map((n) => {
                                    const active = selectedCanvasNodeIds.includes(n.id);
                                    return (
                                        <button
                                            key={n.id}
                                            type="button"
                                            className="dc-tag-chip"
                                            data-active={active ? "true" : "false"}
                                            disabled={busy || disabled}
                                            onClick={() => setSelectedCanvasNodeIds((prev) => prev.includes(n.id) ? prev.filter((id) => id !== n.id) : [...prev, n.id])}
                                        >
                                            {n.title || l("画布素材", "Canvas asset")}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {card.cardType === "media_pick" ? (
                <div className="dc-media-grid">
                    {(card.items || []).map((item) => {
                        const active = pickedIds.includes(item.id);
                        const preview = resolveNodePreview(nodeById.get(item.nodeId));
                        return (
                            <div key={item.id} className="dc-media-tile" data-active={active ? "true" : "false"}>
                                <button
                                    type="button"
                                    className="dc-media-select"
                                    disabled={busy || disabled}
                                    aria-pressed={active}
                                    onClick={() => togglePickItem(item.id)}
                                >
                                    <div className="dc-media-thumb">
                                        {preview.kind === "image" && preview.url ? (
                                            <img src={preview.url} alt={item.label} loading="lazy" />
                                        ) : preview.kind === "video" && preview.url ? (
                                            <video src={preview.url} controls muted playsInline preload="metadata" />
                                        ) : preview.kind === "audio" && preview.url ? (
                                            <audio src={preview.url} controls preload="metadata" className="dc-audio" />
                                        ) : (
                                            <span className="dc-media-placeholder">{preview.title || item.label}</span>
                                        )}
                                        {active ? <span className="dc-check-badge"><Check size={12} /></span> : null}
                                    </div>
                                    <div className="dc-media-meta">
                                        <span className="dc-option-label">
                                            {item.label}
                                            {item.recommended ? <span className="dc-rec-pill">{l("推荐", "Recommended")}</span> : null}
                                        </span>
                                        {item.caption ? <span className="dc-option-desc">{item.caption}</span> : null}
                                    </div>
                                </button>
                                <div className="dc-media-tools">
                                    {preview.kind !== "none" ? (
                                        <button type="button" className="dc-mini-btn" title={l("放大预览", "Preview larger")} onClick={() => setZoomedItem(item)}>
                                            <Eye size={12} />
                                        </button>
                                    ) : null}
                                    {onLocateNodes ? (
                                        <button type="button" className="dc-mini-btn" title={l("在画布定位", "Locate on canvas")} onClick={() => onLocateNodes([item.nodeId])}>
                                            <Crosshair size={12} />
                                        </button>
                                    ) : null}
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : null}

            {card.cardType === "media_compare" ? (
                <div className="dc-compare-body">
                    <div className="dc-media-grid">
                        {(card.items || []).map((item) => {
                            const active = compareVerdict === "pick" && comparePickedId === item.id;
                            const preview = resolveNodePreview(nodeById.get(item.nodeId));
                            return (
                                <div key={item.id} className="dc-media-tile" data-active={active ? "true" : "false"}>
                                    <button
                                        type="button"
                                        className="dc-media-select"
                                        disabled={busy || disabled}
                                        onClick={() => {
                                            setCompareVerdict("pick");
                                            setComparePickedId(item.id);
                                        }}
                                    >
                                        <div className="dc-media-thumb">
                                            {preview.kind === "image" && preview.url ? (
                                                <img src={preview.url} alt={item.label} loading="lazy" />
                                            ) : preview.kind === "video" && preview.url ? (
                                                <video src={preview.url} controls muted playsInline preload="metadata" />
                                            ) : preview.kind === "audio" && preview.url ? (
                                                <audio src={preview.url} controls preload="metadata" className="dc-audio" />
                                            ) : (
                                                <span className="dc-media-placeholder">{preview.title || item.label}</span>
                                            )}
                                            {active ? <span className="dc-check-badge"><Check size={12} /></span> : null}
                                        </div>
                                        <div className="dc-media-meta">
                                            <span className="dc-option-label">{item.label}</span>
                                            {item.caption ? <span className="dc-option-desc">{item.caption}</span> : null}
                                        </div>
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    <div className="dc-compare-bar">
                        <button type="button" className="dc-tag-chip" data-active={compareVerdict === "pick" ? "true" : "false"} onClick={() => setCompareVerdict("pick")}>
                            {l("采用选中版本", "Use selected")}
                        </button>
                        <button type="button" className="dc-tag-chip" data-active={compareVerdict === "rework" ? "true" : "false"} onClick={() => setCompareVerdict("rework")}>
                            {l("需要局部返工", "Needs rework")}
                        </button>
                        <button type="button" className="dc-mini-btn dc-ml-auto" onClick={() => setCompareModalOpen(true)}>
                            <Eye size={12} />
                            <span>{l("大图对比", "Compare side by side")}</span>
                        </button>
                    </div>
                    {card.issueTags?.length ? (
                        <div className="dc-chip-row">
                            {card.issueTags.map((tag) => {
                                const active = compareIssues.includes(tag);
                                return (
                                    <button
                                        key={tag}
                                        type="button"
                                        className="dc-tag-chip"
                                        data-active={active ? "true" : "false"}
                                        disabled={busy || disabled}
                                        onClick={() => {
                                            setCompareVerdict("rework");
                                            setCompareIssues((prev) => prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]);
                                        }}
                                    >
                                        {tag}
                                    </button>
                                );
                            })}
                        </div>
                    ) : null}
                </div>
            ) : null}

            {card.cardType === "plan_choice" ? (
                <div className="dc-plans">
                    {(card.options || []).map((opt) => {
                        const active = selectedPlanId === opt.id;
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                className="dc-plan-card"
                                data-active={active ? "true" : "false"}
                                aria-pressed={active}
                                disabled={busy || disabled}
                                onClick={() => setSelectedPlanId(opt.id)}
                            >
                                <div className="dc-plan-top">
                                    <span className="dc-option-label">
                                        {opt.title}
                                        {opt.recommended ? <span className="dc-rec-pill">{l("推荐", "Recommended")}</span> : null}
                                        {opt.badge ? <span className="dc-badge-sub">{opt.badge}</span> : null}
                                    </span>
                                    {opt.estimateText ? <span className="dc-estimate">{opt.estimateText}</span> : null}
                                </div>
                                <span className="dc-option-desc">{opt.description}</span>
                            </button>
                        );
                    })}
                    <div className="dc-disclaimer">{l("仅确认制作方向，后续付费生成仍会按你的审批或预算设置再次确认。", "This only confirms direction. Paid generations will still follow your approval and budget settings.")}</div>
                </div>
            ) : null}

            {card.cardType === "interactive_widget" && card.widgetHtml ? (
                <div className="dc-widget-body">
                    <CanvasAssistantWidgetFrame
                        title={card.title}
                        html={card.widgetHtml}
                        initialState={card.widgetInitialState}
                        initialHeight={card.widgetHeight}
                        disabled={disabled}
                        busy={busy}
                        feedback={feedback}
                        expanded={widgetExpanded}
                        onExpandedChange={setWidgetExpanded}
                        canConfirm={canSubmit}
                        confirmLabel={l("采用此方案并继续", "Use this plan")}
                        note={note}
                        onNoteChange={setNote}
                        onDraftChange={setWidgetDraft}
                        onIntentConfirm={() => {
                            if (widgetExpanded) return;
                            setWidgetReadyPulse(true);
                            requestAnimationFrame(() => primarySubmitRef.current?.focus());
                            if (pulseTimerRef.current !== null) window.clearTimeout(pulseTimerRef.current);
                            pulseTimerRef.current = window.setTimeout(() => {
                                pulseTimerRef.current = null;
                                setWidgetReadyPulse(false);
                            }, 900);
                        }}
                        onConfirmSubmit={() => handlePrimarySubmit()}
                        onSkip={() => void onSubmit(card.cardId, { action: "cancel" })}
                        onRequestRepair={(errorMessage) => {
                            void onSubmit(card.cardId, {
                                action: "submit",
                                widgetError: errorMessage,
                                ...(note.trim() ? { note: note.trim() } : {}),
                            });
                        }}
                    />
                    <div className="dc-disclaimer dc-disclaimer-widget">
                        {l(
                            "本地离线运行，不读取账号、不直接扣费；实际生成前会再次向你确认费用。",
                            "Runs offline without account access or direct billing; paid steps still ask you first.",
                        )}
                    </div>
                </div>
            ) : null}

            {card.cardType !== "question" ? (
                <input
                    type="text"
                    className="dc-input"
                    maxLength={1000}
                    disabled={busy || disabled}
                    placeholder={l("补充一句说明（可选）…", "Add a short note (optional)…")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                />
            ) : null}

            {feedback && !widgetExpanded ? <div className="canvas-assistant-meta canvas-assistant-failed" role="alert">{feedback}</div> : null}

            <div className="dc-footer">
                {card.cardType !== "asset_input" || selectedCanvasNodeIds.length > 0 ? (
                    <Button
                        ref={primarySubmitRef}
                        size="sm"
                        variant="primary"
                        loading={busy}
                        className={widgetReadyPulse ? "dc-btn-primary-pulse" : undefined}
                        disabled={!canSubmit}
                        onClick={() => void handlePrimarySubmit()}
                    >
                        {busy
                            ? l("提交中…", "Submitting…")
                            : card.cardType === "interactive_widget"
                              ? l("采用此方案并继续", "Use this plan")
                              : l("确认提交", "Submit")}
                    </Button>
                ) : null}
                <Button
                    size="sm"
                    disabled={busy || disabled}
                    onClick={() => void onSubmit(card.cardId, { action: "cancel" })}
                >
                    {l("跳过，我直接打字说", "Skip and reply in chat")}
                </Button>
            </div>

            <AppModal
                open={Boolean(zoomedItem)}
                onCancel={() => setZoomedItem(null)}
                footer={null}
                width={760}
                title={zoomedItem?.label || l("素材预览", "Media preview")}
                destroyOnHidden
            >
                {zoomedItem ? (() => {
                    const p = resolveNodePreview(nodeById.get(zoomedItem.nodeId));
                    if (p.kind === "image" && p.url) return <img src={p.url} alt={zoomedItem.label} className="w-full rounded-lg" />;
                    if (p.kind === "video" && p.url) return <video src={p.url} controls autoPlay className="w-full rounded-lg" />;
                    if (p.kind === "audio" && p.url) return <audio src={p.url} controls className="w-full" />;
                    return <p className="text-sm">{zoomedItem.label}</p>;
                })() : null}
            </AppModal>

            <AppModal
                open={compareModalOpen}
                onCancel={() => setCompareModalOpen(false)}
                footer={null}
                width={960}
                title={l(`${card.title} · 并排大图对比`, `${card.title} · Side-by-side compare`)}
                destroyOnHidden
            >
                <div className="grid grid-cols-2 gap-3">
                    {(card.items || []).map((item) => {
                        const p = resolveNodePreview(nodeById.get(item.nodeId));
                        return (
                            <div key={item.id} className="flex flex-col gap-1.5">
                                <strong className="text-xs">{item.label}</strong>
                                {p.kind === "image" && p.url ? (
                                    <img src={p.url} alt={item.label} className="w-full rounded-lg" />
                                ) : p.kind === "video" && p.url ? (
                                    <video src={p.url} controls className="w-full rounded-lg" />
                                ) : p.kind === "audio" && p.url ? (
                                    <audio src={p.url} controls className="w-full" />
                                ) : (
                                    <div className="rounded-lg border p-6 text-center text-xs">{p.title || item.label}</div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </AppModal>
        </div>
    );
}
