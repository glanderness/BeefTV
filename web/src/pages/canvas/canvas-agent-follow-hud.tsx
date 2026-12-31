import { useState, type KeyboardEvent } from "react";
import { Crosshair, Eye, EyeOff, Hand, Play, Square } from "lucide-react";

import { useI18n } from "@/i18n";
import type { AssistantPendingTakeover } from "@/services/api/assistant-takeover";
import "./canvas-agent-follow-hud.css";

type CanvasAgentFollowHudProps = {
    visible: boolean;
    working: boolean;
    followEnabled: boolean;
    pausedByUser: boolean;
    statusText: string;
    hasTargetNodes: boolean;
    canTakeover?: boolean;
    pendingTakeover?: AssistantPendingTakeover | null;
    takeoverBusy?: boolean;
    takeoverFeedback?: string | null;
    onJumpToActive: () => void;
    onToggleFollow: () => void;
    onRequestTakeover?: () => void;
    onHandbackTakeover?: (options: { action?: "resume" | "cancel"; userNote?: string }) => Promise<unknown> | void;
};

export function CanvasAgentFollowHud({
    visible,
    working,
    followEnabled,
    pausedByUser,
    statusText,
    hasTargetNodes,
    canTakeover = false,
    pendingTakeover = null,
    takeoverBusy = false,
    takeoverFeedback = null,
    onJumpToActive,
    onToggleFollow,
    onRequestTakeover,
    onHandbackTakeover,
}: CanvasAgentFollowHudProps) {
    const { l } = useI18n();
    const [handbackNote, setHandbackNote] = useState("");

    if (!visible && !pendingTakeover) return null;
    if (!statusText && !pendingTakeover) return null;

    if (pendingTakeover) {
        const heading = pendingTakeover.trigger === "auto_edit" && pendingTakeover.triggerNodeTitle
            ? l(`你正在修改「${pendingTakeover.triggerNodeTitle}」· 助手已暂停`, `Editing "${pendingTakeover.triggerNodeTitle}" · Assistant paused`)
            : l("你正在接管画布 · 助手已暂停", "You have control · Assistant paused");

        const submitHandback = async () => {
            if (takeoverBusy || !onHandbackTakeover) return;
            const note = handbackNote.trim();
            const result = await onHandbackTakeover({ action: "resume", userNote: note || undefined });
            if (result !== null) setHandbackNote("");
        };

        const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submitHandback();
            }
        };

        return (
            <div className="canvas-agent-follow-hud-anchor" data-canvas-no-zoom>
                <div
                    className="canvas-agent-follow-hud canvas-agent-follow-hud-takeover"
                    role="region"
                    aria-label={l("画布接管控制条", "Canvas takeover controls")}
                >
                    <div className="canvas-agent-takeover-row">
                        <span className="canvas-agent-follow-dot" data-state="takeover" aria-hidden="true" />
                        <span className="canvas-agent-follow-summary-text canvas-agent-takeover-title">{heading}</span>
                        <div className="canvas-agent-takeover-actions">
                            <button
                                type="button"
                                className="canvas-agent-follow-toggle canvas-agent-takeover-primary"
                                disabled={takeoverBusy || !onHandbackTakeover}
                                onClick={submitHandback}
                            >
                                <Play className="size-3 shrink-0" aria-hidden="true" />
                                <span>{takeoverBusy ? l("交还中…", "Handing back…") : l("交还助手", "Hand back")}</span>
                            </button>
                            <button
                                type="button"
                                className="canvas-agent-follow-toggle"
                                disabled={takeoverBusy || !onHandbackTakeover}
                                title={l("结束接管并停止本轮助手执行", "End takeover and stop this turn")}
                                onClick={() => {
                                    setHandbackNote("");
                                    onHandbackTakeover?.({ action: "cancel" });
                                }}
                            >
                                <Square className="size-3 shrink-0" aria-hidden="true" />
                                <span>{l("结束本轮", "Stop turn")}</span>
                            </button>
                        </div>
                    </div>
                    <div className="canvas-agent-takeover-note-row">
                        <input
                            type="text"
                            className="canvas-agent-takeover-input"
                            value={handbackNote}
                            disabled={takeoverBusy}
                            placeholder={l("改完点「交还助手」，或输入说明后回车交还", "Click Hand back when done, or type a note and press Enter")}
                            aria-label={l("交还给助手的附言", "Note when handing back to assistant")}
                            onChange={(event) => setHandbackNote(event.target.value)}
                            onKeyDown={handleKeyDown}
                            onPointerDown={(event) => event.stopPropagation()}
                        />
                    </div>
                    {takeoverFeedback ? (
                        <div className="canvas-agent-takeover-feedback" role="alert">{takeoverFeedback}</div>
                    ) : null}
                </div>
            </div>
        );
    }

    const isFollowing = followEnabled && !pausedByUser;
    const toggleState = isFollowing ? "following" : pausedByUser && followEnabled ? "resume" : "paused";
    const toggleLabel = isFollowing
        ? l("跟随中", "Following")
        : pausedByUser && followEnabled
          ? l("回到视角", "Recenter")
          : l("暂停跟随", "Paused");
    const toggleTitle = isFollowing
        ? l("正在自动跟随助手视角，拖动画布或点击可暂停", "Following the assistant view. Drag the canvas or click to pause.")
        : pausedByUser && followEnabled
          ? l("你已接管画布视角，点击回到助手正在操作的节点", "Camera paused. Click to jump back to the assistant's active node.")
          : l("点击开启自动跟随助手视角", "Click to follow the assistant view automatically");

    return (
        <div className="canvas-agent-follow-hud-anchor" data-canvas-no-zoom>
            <div className="canvas-agent-follow-hud" role="status" aria-live="polite">
                <span className="canvas-agent-follow-dot" data-state={working ? "working" : "idle"} aria-hidden="true" />
                <button
                    type="button"
                    className="canvas-agent-follow-summary"
                    data-clickable={hasTargetNodes ? "true" : "false"}
                    title={hasTargetNodes ? l(`${statusText}（点击定位到节点）`, `${statusText} (Click to locate node)`) : statusText}
                    disabled={!hasTargetNodes}
                    onClick={onJumpToActive}
                >
                    <span className="canvas-agent-follow-summary-text">{statusText}</span>
                </button>
                <button
                    type="button"
                    className="canvas-agent-follow-toggle"
                    data-state={toggleState}
                    aria-pressed={isFollowing}
                    title={toggleTitle}
                    onClick={onToggleFollow}
                >
                    {toggleState === "following" ? (
                        <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : toggleState === "resume" ? (
                        <Crosshair className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                        <EyeOff className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{toggleLabel}</span>
                </button>
                {working && canTakeover && onRequestTakeover ? (
                    <button
                        type="button"
                        className="canvas-agent-follow-toggle canvas-agent-takeover-trigger"
                        disabled={takeoverBusy}
                        title={l("暂停助手对画布的写入，你来手动调整后再交还", "Pause assistant edits so you can adjust the canvas manually")}
                        onClick={onRequestTakeover}
                    >
                        <Hand className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{takeoverBusy ? l("接管中…", "Taking over…") : l("我来接管", "Take over")}</span>
                    </button>
                ) : null}
            </div>
        </div>
    );
}
