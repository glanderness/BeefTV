import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, Plus, Sparkles } from "lucide-react";

import { mentionMenuPosition } from "@/components/canvas/canvas-mention-editable-dom";
import type { AssistantSkillSelection } from "@/services/api/agent-assistant";
import type { Skill } from "@/services/api/skills";
import { filterAssistantSlashSkills, findAssistantSlashSkillTrigger, stripAssistantSlashTrigger } from "./canvas-assistant-slash-skill";

export function useAssistantSlashSkill({
    value,
    cursor,
    disabled,
    availableSkills,
    skillsLoading,
    skillsError,
    onChange,
    onSelectSkill,
    onRequestSkills,
    onCaretMove,
}: {
    value: string;
    cursor: number;
    disabled: boolean;
    availableSkills: Skill[];
    skillsLoading: boolean;
    skillsError: string;
    onChange: (value: string) => void;
    onSelectSkill?: (skill: Skill) => void;
    onRequestSkills?: () => void;
    onCaretMove: (offset: number) => void;
}) {
    const [activeIndex, setActiveIndex] = useState(0);
    const [dismissedKey, setDismissedKey] = useState("");
    const requestedRef = useRef(false);

    const trigger = !disabled && onSelectSkill ? findAssistantSlashSkillTrigger(value, cursor) : null;
    const triggerKey = trigger ? `${trigger.start}:${trigger.query}` : "";
    const open = Boolean(trigger && triggerKey !== dismissedKey);
    const skills = useMemo(
        () => (trigger ? filterAssistantSlashSkills(availableSkills, trigger.query) : []),
        [availableSkills, trigger],
    );

    useEffect(() => {
        if (!open) {
            requestedRef.current = false;
            return;
        }
        setActiveIndex(0);
        if (!availableSkills.length && !skillsLoading && !skillsError && onRequestSkills && !requestedRef.current) {
            requestedRef.current = true;
            onRequestSkills();
        }
    }, [availableSkills.length, onRequestSkills, open, skillsError, skillsLoading, trigger?.query]);

    useEffect(() => {
        if (dismissedKey && dismissedKey !== triggerKey) setDismissedKey("");
    }, [dismissedKey, triggerKey]);

    const selectSkill = (skill: Skill) => {
        if (!trigger || !onSelectSkill) return;
        onSelectSkill(skill);
        const stripped = stripAssistantSlashTrigger(value, trigger);
        onChange(stripped.nextValue);
        onCaretMove(stripped.cursor);
        setDismissedKey("");
    };

    const handleBeforeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (!open) return false;
        if (event.key === "Escape") {
            event.preventDefault();
            setDismissedKey(triggerKey);
            return true;
        }
        if (!skills.length) return false;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((index) => (index + 1) % skills.length);
            return true;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((index) => (index - 1 + skills.length) % skills.length);
            return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
            const target = skills[Math.min(activeIndex, skills.length - 1)];
            if (!target) return false;
            event.preventDefault();
            selectSkill(target);
            return true;
        }
        return false;
    };

    return { open, query: trigger?.query || "", skills, activeIndex, setActiveIndex, selectSkill, handleBeforeKeyDown };
}

type Props = {
    open: boolean;
    anchor: HTMLElement | null;
    cursorOffset: number;
    query: string;
    skills: Skill[];
    selectedSkills: AssistantSkillSelection[];
    loading?: boolean;
    error?: string;
    activeIndex: number;
    onActiveIndexChange: (index: number) => void;
    onSelect: (skill: Skill) => void;
    onInstall?: () => void;
    onRetry?: () => void;
};

export function CanvasAssistantSlashMenu({
    open,
    anchor,
    cursorOffset,
    query,
    skills,
    selectedSkills,
    loading = false,
    error = "",
    activeIndex,
    onActiveIndexChange,
    onSelect,
    onInstall,
    onRetry,
}: Props) {
    const activeItemRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, open]);

    if (!open || !anchor || typeof document === "undefined") return null;

    const pos = mentionMenuPosition(anchor, cursorOffset, 300);
    const selectedIds = new Set(selectedSkills.map((item) => item.skillId));

    return createPortal(
        <div
            role="listbox"
            aria-label="快捷选择技能"
            data-canvas-no-zoom="true"
            data-canvas-keyboard-scope="true"
            className="canvas-resource-mention-menu"
            style={{
                position: "fixed",
                left: pos.left,
                top: pos.top,
                width: pos.width,
                transform: pos.showAbove ? "translateY(-100%)" : undefined,
            }}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => event.preventDefault()}
        >
            <div className="canvas-resource-mention-section-title flex items-center justify-between gap-2 px-2.5 py-1.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted-foreground)]">
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{query ? `匹配技能 “/${query}”` : "选择技能挂载到本轮对话"}</span>
                </span>
                {onInstall ? (
                    <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[12px] text-[var(--accent)] hover:bg-[var(--muted)]"
                        onClick={onInstall}
                    >
                        <Plus size={12} aria-hidden="true" />
                        <span>安装</span>
                    </button>
                ) : null}
            </div>

            <div className="canvas-resource-mention-scroll thin-scrollbar" style={{ maxHeight: Math.max(120, pos.maxHeight - 40) }}>
                {loading && !skills.length ? (
                    <div className="px-3 py-4 text-center text-[12px] text-[var(--muted-foreground)]">正在读取已安装技能…</div>
                ) : error ? (
                    <div className="flex flex-col items-center gap-2 px-3 py-4 text-center text-[12px] text-[var(--muted-foreground)]">
                        <span>{error}</span>
                        {onRetry ? (
                            <button
                                type="button"
                                className="rounded-[var(--r-sm)] border border-[var(--border)] px-2 py-0.5 text-[12px] text-[var(--foreground)]"
                                onClick={onRetry}
                            >
                                重试
                            </button>
                        ) : null}
                    </div>
                ) : !skills.length ? (
                    <div className="px-3 py-4 text-center text-[12px] text-[var(--muted-foreground)]">
                        {query ? `没有找到匹配“${query}”的已安装技能` : "还没有已安装技能"}
                    </div>
                ) : skills.map((skill, index) => {
                    const active = index === activeIndex;
                    const selected = selectedIds.has(skill.skillId);
                    const label = skill.skillName?.trim() || skill.skillId;
                    return (
                        <button
                            key={skill.skillId}
                            ref={active ? activeItemRef : null}
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-slash-skill-id={skill.skillId}
                            className={`canvas-resource-mention-item${active ? " is-active" : ""}`}
                            onMouseEnter={() => onActiveIndexChange(index)}
                            onClick={() => onSelect(skill)}
                        >
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
                                <span className="flex items-center gap-1.5">
                                    <span className="truncate text-[13px] font-medium leading-5 text-[var(--foreground)]">{label}</span>
                                    {skill.sourceType === "builtin" ? (
                                        <span className="shrink-0 rounded-full bg-[var(--muted)] px-1.5 py-0.5 text-[12px] leading-4 text-[var(--muted-foreground)]">官方</span>
                                    ) : null}
                                </span>
                                {skill.description ? (
                                    <span className="line-clamp-1 text-[12px] leading-[18px] text-[var(--muted-foreground)]">{skill.description}</span>
                                ) : null}
                            </span>
                            {selected ? <Check size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" /> : null}
                        </button>
                    );
                })}
            </div>
        </div>,
        document.body,
    );
}
