import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { Blocks, BookOpen, Ellipsis, GitBranch, History, PanelRight, SquarePen, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { useI18n } from "@/i18n";
import type { AssistantSessionSummary } from "@/services/api/agent-assistant";
import { useCanvasAssistantVoiceDirector } from "./canvas-assistant-voice-control";
import { Tooltip } from "@/components/ui/base/tooltip";

export type VoiceDirectorHeaderProps = {
    nodeCount: number;
    readOnly?: boolean;
    busy: boolean;
    lastTurnId?: string;
    lastTurnCancelled?: boolean;
    lastTurnError?: string;
    hasPendingProposal?: boolean;
    lastSummary: string;
    onDispatch: (instruction: string) => void;
    onSteer: (instruction: string) => void;
    onCancel: () => void;
};

type Props = {
    isPage: boolean;
    canvasId: string;
    canvasTitle: string;
    pageHeaderActions?: ReactNode;
    voiceDirector?: VoiceDirectorHeaderProps;
    onRenameProject?: (title: string) => Promise<void>;
    sessions: readonly AssistantSessionSummary[];
    sessionId: string | null;
    sessionsDisabled: boolean;
    sessionsMenuOpen: boolean;
    onSessionsMenuOpenChange: (open: boolean) => void;
    onOpenBible: () => void;
    onStartNewSession: () => void;
    onActivateSession: (sessionId: string) => void;
    onDeleteSession: (sessionId: string) => void;
    onCloseSidebar: () => void;
};

export function CanvasGlobalRightToggle({
    expanded,
    onToggle,
}: {
    expanded: boolean;
    onToggle: () => void;
}) {
    const { l } = useI18n();
    const label = expanded ? l("收起右侧助手栏", "Collapse Agent panel") : l("展开右侧助手栏", "Expand Agent panel");
    return (
        <Tooltip title={l(`${label}（Ctrl/Cmd + J）`, `${label} (Ctrl/Cmd + J)`)} placement="bottomRight">
            <button
                type="button"
                data-testid="workspace-right-assistant-toggle"
                aria-label={label}
                aria-pressed={expanded}
                aria-keyshortcuts="Control+J Meta+J"
                onClick={onToggle}
                className={expanded ? "canvas-assistant-icon-btn" : "canvas-global-right-toggle"}
                data-active={expanded ? "true" : undefined}
            >
                <PanelRight size={16} aria-hidden="true" />
            </button>
        </Tooltip>
    );
}

export function CanvasAssistantHeader({
    isPage,
    canvasId,
    canvasTitle,
    pageHeaderActions,
    voiceDirector,
    onRenameProject,
    sessions,
    sessionId,
    sessionsDisabled,
    sessionsMenuOpen,
    onSessionsMenuOpenChange,
    onOpenBible,
    onStartNewSession,
    onActivateSession,
    onDeleteSession,
    onCloseSidebar,
}: Props) {
    const { l } = useI18n();
    const navigate = useNavigate();
    const voice = useCanvasAssistantVoiceDirector({
        canvasId,
        canvasTitle,
        nodeCount: voiceDirector?.nodeCount ?? 0,
        readOnly: voiceDirector?.readOnly,
        assistantBusy: Boolean(voiceDirector?.busy),
        lastTurnId: voiceDirector?.lastTurnId,
        lastTurnCancelled: voiceDirector?.lastTurnCancelled,
        lastTurnError: voiceDirector?.lastTurnError,
        hasPendingProposal: voiceDirector?.hasPendingProposal,
        lastAssistantSummary: voiceDirector?.lastSummary ?? "",
        onDispatch: voiceDirector?.onDispatch ?? (() => {}),
        onSteer: voiceDirector?.onSteer ?? (() => {}),
        onCancelTask: voiceDirector?.onCancel ?? (() => {}),
    });
    const sessionItems: MenuProps["items"] = sessions.length
        ? sessions.map((item) => {
              const displayTitle = item.title || l("还没有内容的对话", "Empty chat");
              const deleteTitle = item.title || l("新对话", "New chat");
              return {
                  key: item.sessionId,
                  disabled: sessionsDisabled,
                  label: (
                      <div className="canvas-assistant-session-row">
                          <span className="canvas-assistant-session-title">
                              {item.forkedFrom ? (
                                  <span className="canvas-assistant-branch-badge">
                                      <GitBranch size={10} aria-hidden="true" />
                                      {l("分支", "Branch")}
                                  </span>
                              ) : null}
                              <span className="canvas-assistant-session-title-text">{displayTitle}</span>
                          </span>
                          <button
                              type="button"
                              className="canvas-assistant-session-delete"
                              aria-label={l(`删除会话 ${deleteTitle}`, `Delete chat ${deleteTitle}`)}
                              title={l("删除对话", "Delete chat")}
                              disabled={sessionsDisabled}
                              onClick={(event) => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onDeleteSession(item.sessionId);
                              }}
                          >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                      </div>
                  ),
                  onClick: () => onActivateSession(item.sessionId),
              };
          })
        : [{ key: "empty", label: l("还没有别的对话", "No other chats yet"), disabled: true }];

    if (!isPage) {
        const items: MenuProps["items"] = [
            { key: "new", icon: <SquarePen size={15} />, label: l("新对话", "New Chat"), disabled: sessionsDisabled, onClick: onStartNewSession },
            { key: "bible", icon: <BookOpen size={15} />, label: l("创作设定集", "Creative Bible"), onClick: onOpenBible },
            { key: "skills", icon: <Blocks size={15} />, label: l("技能市场", "Skill Store"), onClick: () => void navigate("/skills") },
            { type: "divider" },
            { type: "group", label: l("历史对话", "Chat History"), children: sessionItems },
        ];
        return (
            <>
                <header className="canvas-assistant-header">
                    <div className="canvas-assistant-heading">
                        <h2><span className="canvas-assistant-brand">BeefTV Agent</span></h2>
                    </div>
                    <div className="canvas-assistant-header-group">
                        {voice.headerButton}
                        <Dropdown
                            open={sessionsMenuOpen}
                            onOpenChange={onSessionsMenuOpenChange}
                            trigger={["click"]}
                            placement="bottomRight"
                            menu={{
                                items,
                                selectedKeys: sessionId ? [sessionId] : [],
                                onClick: () => onSessionsMenuOpenChange(false),
                                className: "canvas-assistant-sidebar-menu",
                            }}
                        >
                            <button type="button" className="canvas-assistant-icon-btn" aria-label={l("Agent 更多操作", "More agent actions")}
                                aria-haspopup="menu" aria-expanded={sessionsMenuOpen} data-active={sessionsMenuOpen ? "true" : undefined}>
                                <Ellipsis size={17} aria-hidden="true" />
                            </button>
                        </Dropdown>
                        <CanvasGlobalRightToggle expanded onToggle={onCloseSidebar} />
                    </div>
                </header>
                {voice.statusStrip}
            </>
        );
    }

    return (
        <>
            <header className="canvas-assistant-header">
                <div className="canvas-assistant-heading">
                    {canvasId && onRenameProject ? (
                        <AssistantProjectTitle key={canvasId} title={canvasTitle} onRename={onRenameProject} />
                    ) : <h2>{canvasId ? canvasTitle : "BeefTV Agent"}</h2>}
                    {pageHeaderActions}
                </div>
                {canvasId ? (
                    <div className="canvas-assistant-header-group">
                        {voice.headerButton}
                        <Tooltip title={l("项目创作设定集（角色、画风与禁忌，助手与外部工具共用）", "Creative Bible (shared characters, visual style, and guardrails)")}>
                            <button
                                type="button"
                                className="canvas-assistant-header-pill"
                                aria-label={l("创作设定集", "Creative Bible")}
                                onClick={onOpenBible}
                            >
                                <BookOpen aria-hidden="true" />
                                <span className="canvas-assistant-header-pill-label">{l("设定集", "Bible")}</span>
                            </button>
                        </Tooltip>
                        <Dropdown
                            disabled={sessionsDisabled}
                            open={sessionsMenuOpen && !sessionsDisabled}
                            onOpenChange={(next) => onSessionsMenuOpenChange(next && !sessionsDisabled)}
                            trigger={["click"]}
                            placement="bottomRight"
                            menu={{ items: sessionItems, selectedKeys: sessionId ? [sessionId] : [] }}
                        >
                            <Tooltip title={sessionsMenuOpen && !sessionsDisabled ? "" : l("历史对话", "Chat History")}>
                                <button
                                    type="button"
                                    className="canvas-assistant-icon-btn"
                                    aria-label={l("历史对话", "Chat History")}
                                    data-active={sessionsMenuOpen && !sessionsDisabled ? "true" : undefined}
                                    disabled={sessionsDisabled}
                                >
                                        <History aria-hidden="true" />
                                </button>
                            </Tooltip>
                        </Dropdown>
                    </div>
                ) : null}
            </header>
            {voice.statusStrip}
        </>
    );
}

function AssistantProjectTitle({ title, onRename }: { title: string; onRename: (title: string) => Promise<void> }) {
    const { l } = useI18n();
    const [draft, setDraft] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const editingRef = useRef(false);
    const restoreFocusRef = useRef(false);
    const buttonRef = useRef<HTMLButtonElement>(null);

    useLayoutEffect(() => {
        if (draft !== null || !restoreFocusRef.current) return;
        restoreFocusRef.current = false;
        buttonRef.current?.focus({ preventScroll: true });
    }, [draft]);

    const start = () => {
        if (saving) return;
        editingRef.current = true;
        setDraft(title);
    };

    const finish = (save: boolean, restoreFocus = false) => {
        if (!editingRef.current) return;
        editingRef.current = false;
        restoreFocusRef.current = restoreFocus;
        const nextTitle = draft?.trim();
        setDraft(null);
        if (!save || !nextTitle || nextTitle === title) return;
        setSaving(true);
        void onRename(nextTitle).finally(() => setSaving(false));
    };

    return (
        <h2 className="canvas-assistant-project-title" data-editing={draft !== null || undefined}>
            {draft !== null ? (
                <input
                    className="canvas-assistant-project-title-input"
                    type="text"
                    aria-label={l("重命名项目", "Rename project")}
                    value={draft}
                    autoFocus
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                    onBlur={() => finish(true)}
                    onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                        if (event.key !== "Enter" && event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        finish(event.key === "Enter", true);
                    }}
                />
            ) : (
                <button
                    ref={buttonRef}
                    type="button"
                    className="canvas-assistant-project-title-button"
                    title={title}
                    aria-description={l("双击或按 Enter 重命名项目", "Double-click or press Enter to rename project")}
                    aria-keyshortcuts="F2"
                    aria-disabled={saving || undefined}
                    onDoubleClick={start}
                    onClick={(event) => { if (event.detail === 0) start(); }}
                    onKeyDown={(event) => {
                        if (event.key !== "F2") return;
                        event.preventDefault();
                        start();
                    }}
                >
                    {title}
                </button>
            )}
        </h2>
    );
}
