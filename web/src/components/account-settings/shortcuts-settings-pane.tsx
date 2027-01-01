import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import { Kbd } from "@/components/ui/base/kbd";
import { useI18n } from "@/i18n";
import {
    findShortcutConflict,
    formatShortcutKeys,
    resolveShortcutCombo,
    SHORTCUT_DEFINITIONS,
    SHORTCUT_DEFINITION_MAP,
    SHORTCUT_GROUP_LABELS,
    SHORTCUT_GROUP_LABELS_EN,
    shortcutFromKeyboardEvent,
    useShortcutsStore,
    type ShortcutActionId,
    type ShortcutGroup,
} from "@/stores/use-shortcuts-store";
import { Button } from "@/components/ui/base/buttons";

const GROUP_ORDER: readonly ShortcutGroup[] = ["assistant", "canvas", "timeline"];

export function ShortcutsSettingsPane() {
    const { l, isEn } = useI18n();
    const overrides = useShortcutsStore((state) => state.overrides);
    const setShortcut = useShortcutsStore((state) => state.setShortcut);
    const resetShortcut = useShortcutsStore((state) => state.resetShortcut);
    const resetAll = useShortcutsStore((state) => state.resetAll);

    const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
    const [feedback, setFeedback] = useState<string>("");

    useEffect(() => {
        if (!recordingId) return;
        const onKeyDown = (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") {
                setRecordingId(null);
                setFeedback("");
                return;
            }
            const activeDef = SHORTCUT_DEFINITION_MAP.get(recordingId);
            const parsed = shortcutFromKeyboardEvent(event, { requiresModifier: activeDef?.requiresModifier });
            if (!parsed) return;
            if ("error" in parsed) {
                setFeedback(parsed.error);
                return;
            }
            const conflict = findShortcutConflict(recordingId, parsed.combo, overrides);
            if (conflict) {
                const conflictTitle = isEn ? conflict.titleEn : conflict.title;
                setFeedback(
                    isEn
                        ? `Conflicts with "${conflictTitle}". Choose a different key combination.`
                        : `与「${conflictTitle}」按键冲突，请先更换或改用其他组合`,
                );
                return;
            }
            setShortcut(recordingId, parsed.combo);
            setRecordingId(null);
            setFeedback("");
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [isEn, overrides, recordingId, setShortcut]);

    const customizedCount = Object.keys(overrides).length;
    const groupLabels = isEn ? SHORTCUT_GROUP_LABELS_EN : SHORTCUT_GROUP_LABELS;

    return (
        <div className="space-y-6">
            <div className="account-setting-row">
                <div>
                    <h3>{l("自定义快捷键", "Custom Shortcuts")}</h3>
                    <p>{l("点击任意快捷键键帽即可录制新组合，修改后立即在画布、AI 助手与时间线生效。", "Click any keycap to record a new shortcut. Changes apply immediately across Canvas, Agent, and Timeline.")}</p>
                </div>
                <Button size="sm" disabled={customizedCount === 0} onClick={() => { resetAll(); setRecordingId(null); setFeedback(""); }}>
                    {l("恢复全部默认", "Reset All")}
                </Button>
            </div>

            {feedback ? (
                <div role="status" className="rounded-[var(--r-md)] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300">
                    {feedback}
                </div>
            ) : null}

            {GROUP_ORDER.map((group) => {
                const items = SHORTCUT_DEFINITIONS.filter((def) => def.group === group);
                return (
                    <div key={group} className="space-y-2">
                        <h4 className="text-xs font-medium text-[var(--muted-foreground)]">{groupLabels[group]}</h4>
                        <div className="divide-y divide-[var(--border)] rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--card)]">
                            {items.map((def) => {
                                const combo = resolveShortcutCombo(def.id, overrides);
                                const isCustomized = Boolean(overrides[def.id]);
                                const isRecording = recordingId === def.id;
                                const keys = formatShortcutKeys(combo);
                                const title = isEn ? def.titleEn : def.title;
                                const description = isEn ? def.descriptionEn : def.description;
                                return (
                                    <div key={def.id} className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                                        <div className="min-w-0">
                                            <div className="text-[13px] font-medium text-[var(--foreground)]">{title}</div>
                                            <div className="text-xs text-[var(--muted-foreground)]">{description}</div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            <button
                                                type="button"
                                                data-testid={`shortcut-record-${def.id}`}
                                                data-shortcut-recording={isRecording ? "true" : undefined}
                                                aria-pressed={isRecording}
                                                onClick={() => {
                                                    setFeedback("");
                                                    setRecordingId(isRecording ? null : def.id);
                                                }}
                                                className="inline-flex h-8 min-w-[96px] items-center justify-center gap-1 rounded-[var(--r-md)] border px-2.5 text-xs transition-colors hover:border-[var(--ring)]"
                                                style={{
                                                    borderColor: isRecording ? "var(--primary)" : "var(--border)",
                                                    background: isRecording ? "color-mix(in srgb, var(--primary) 12%, transparent)" : "var(--background)",
                                                    color: "var(--foreground)",
                                                }}
                                            >
                                                {isRecording ? (
                                                    <span className="text-[11px] font-medium text-[var(--primary)]">{l("按下按键…", "Press keys…")}</span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-0.5">
                                                        {keys.map((token, idx) => (
                                                            <Kbd key={`${def.id}-${idx}`}>{token}</Kbd>
                                                        ))}
                                                    </span>
                                                )}
                                            </button>
                                            {isCustomized ? (
                                                <button
                                                    type="button"
                                                    aria-label={l(`恢复默认：${title}`, `Reset ${title} to default`)}
                                                    title={l("恢复默认", "Reset to default")}
                                                    onClick={() => {
                                                        resetShortcut(def.id);
                                                        if (isRecording) setRecordingId(null);
                                                        setFeedback("");
                                                    }}
                                                    className="grid size-7 place-items-center rounded-[var(--r-sm)] text-[var(--muted-foreground)] hover:bg-[var(--surface-hover)] hover:text-[var(--foreground)]"
                                                >
                                                    <RotateCcw className="size-3.5" />
                                                </button>
                                            ) : (
                                                <span className="w-7" aria-hidden="true" />
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
