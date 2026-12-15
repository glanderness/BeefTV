import { ArrowUpRight, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { applyShowcaseHintToDraft, type CreateShowcaseCase, type ShowcaseReplacementHint } from "./create-showcase-cases";

export const LAUNCHPAD_COMPOSER_TARGET_SELECTOR = '[data-launchpad-composer-target="true"]';
export const SHOWCASE_STARTER_PREFIX = "showcase:";

function prefersReducedMotion(): boolean {
    if (typeof window === "undefined" || typeof document === "undefined") return true;
    if (document.documentElement.classList.contains("no-motion")) return true;
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export function animateShowcaseFlyToComposer(
    sourceEl: HTMLElement | null,
    targetSelector = LAUNCHPAD_COMPOSER_TARGET_SELECTOR,
): () => void {
    if (!sourceEl || prefersReducedMotion() || typeof document === "undefined") {
        return () => {};
    }
    const targetEl = document.querySelector<HTMLElement>(targetSelector);
    if (!targetEl) {
        return () => {};
    }

    const sourceRect = sourceEl.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    if (sourceRect.width <= 0 || sourceRect.height <= 0 || targetRect.width <= 0 || targetRect.height <= 0) {
        return () => {};
    }

    const ghost = document.createElement("div");
    if (typeof ghost.animate !== "function" || typeof targetEl.animate !== "function") {
        return () => {};
    }
    ghost.setAttribute("aria-hidden", "true");
    ghost.className = "launchpad-showcase-fly-ghost";
    ghost.style.width = `${Math.round(sourceRect.width)}px`;
    ghost.style.height = `${Math.round(sourceRect.height)}px`;
    ghost.style.left = `${Math.round(sourceRect.left)}px`;
    ghost.style.top = `${Math.round(sourceRect.top)}px`;

    const destinationX = targetRect.left + Math.min(48, targetRect.width * 0.14);
    const destinationY = targetRect.top + Math.min(26, targetRect.height * 0.25);
    const deltaX = destinationX - sourceRect.left;
    const deltaY = destinationY - sourceRect.top;

    document.body.appendChild(ghost);

    let ghostRemoved = false;
    let cancelled = false;
    let ghostAnimation: Animation | null = null;
    let targetAnimation: Animation | null = null;

    const removeGhostOnly = () => {
        if (ghostRemoved) return;
        ghostRemoved = true;
        ghost.remove();
    };

    const cleanup = () => {
        if (cancelled) return;
        cancelled = true;
        ghostAnimation?.cancel();
        targetAnimation?.cancel();
        removeGhostOnly();
    };

    try {
        ghostAnimation = ghost.animate(
            [
                { transform: "translate3d(0, 0, 0) scale(1)", opacity: 0.92 },
                { transform: `translate3d(${Math.round(deltaX * 0.56)}px, ${Math.round(deltaY * 0.52 - 18)}px, 0) scale(0.56)`, opacity: 0.78, offset: 0.52 },
                { transform: `translate3d(${Math.round(deltaX)}px, ${Math.round(deltaY)}px, 0) scale(0.18)`, opacity: 0 },
            ],
            {
                duration: 360,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                fill: "forwards",
            },
        );
        targetAnimation = targetEl.animate(
            [
                { transform: "scale(1)" },
                { transform: "scale(1.014)", offset: 0.45 },
                { transform: "scale(1)" },
            ],
            {
                duration: 320,
                delay: 140,
                easing: "cubic-bezier(0.34, 1.32, 0.64, 1)",
            },
        );
        // Only remove the flying ghost when it finishes so the target spring pulse (delay 140ms + 320ms) finishes smoothly.
        ghostAnimation.addEventListener("finish", removeGhostOnly, { once: true });
        ghostAnimation.addEventListener("cancel", cleanup, { once: true });
    } catch {
        cleanup();
    }

    return cleanup;
}

export function focusLaunchpadComposer(targetSelector = LAUNCHPAD_COMPOSER_TARGET_SELECTOR) {
    if (typeof document === "undefined") return;
    const targetEl = document.querySelector<HTMLElement>(targetSelector);
    if (!targetEl) return;
    targetEl.scrollIntoView?.({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    const input = targetEl.querySelector<HTMLElement>('textarea, [role="textbox"]');
    input?.focus({ preventScroll: true });
}

type UseLaunchpadShowcaseOptions = {
    cases?: readonly CreateShowcaseCase[];
    draft: string;
    setDraft: (updater: string | ((current: string) => string)) => void;
    activeStarterId: string | null;
    onApplyTemplate: (item: CreateShowcaseCase, overridePrompt?: string) => void;
    onClearTemplate?: () => void;
    onAttachFiles?: (files: File[]) => void;
};

export function useLaunchpadShowcase({
    cases,
    draft,
    setDraft,
    activeStarterId,
    onApplyTemplate,
    onClearTemplate,
    onAttachFiles,
}: UseLaunchpadShowcaseOptions) {
    const [appliedHintState, setAppliedHintState] = useState<{ caseId: string; hintId: string; value: string } | null>(null);
    const [previewCaseId, setPreviewCaseId] = useState<string | null>(null);
    const flyCleanupRef = useRef<(() => void) | null>(null);
    const pendingSourceRef = useRef<{ caseId: string; sourceEl: HTMLElement | null; hint: ShowcaseReplacementHint | null } | null>(null);
    const cardElementMapRef = useRef<Record<string, HTMLElement | null>>({});

    useEffect(() => () => {
        flyCleanupRef.current?.();
        flyCleanupRef.current = null;
        pendingSourceRef.current = null;
    }, []);

    const previewIndex = previewCaseId && cases?.length
        ? cases.findIndex((item) => item.id === previewCaseId)
        : -1;
    const previewCase = previewIndex >= 0 && cases ? (cases[previewIndex] ?? null) : null;

    const activeCaseId = activeStarterId?.startsWith(SHOWCASE_STARTER_PREFIX)
        ? activeStarterId.slice(SHOWCASE_STARTER_PREFIX.length)
        : null;
    const activeCase = activeCaseId ? (cases?.find((item) => item.id === activeCaseId) ?? null) : null;
    const explicitHint = appliedHintState && activeCase && appliedHintState.caseId === activeCase.id
        ? appliedHintState
        : null;
    const inferredHint = !explicitHint && activeCase
        ? (activeCase.replacementHints.find((hint) => draft.includes(hint.value)) ?? null)
        : null;
    const appliedHintId = explicitHint?.hintId ?? inferredHint?.id ?? null;
    const appliedHintValue = explicitHint?.value ?? inferredHint?.value ?? null;

    const openPreview = useCallback((item: CreateShowcaseCase, sourceEl: HTMLElement | null) => {
        cardElementMapRef.current[item.id] = sourceEl;
        setPreviewCaseId(item.id);
    }, []);

    const closePreview = useCallback(() => {
        setPreviewCaseId(null);
    }, []);

    const stepPreview = useCallback((delta: -1 | 1) => {
        if (!cases?.length || previewIndex < 0) return;
        const nextIndex = previewIndex + delta;
        if (nextIndex < 0 || nextIndex >= cases.length) return;
        setPreviewCaseId(cases[nextIndex]!.id);
    }, [cases, previewIndex]);

    const applyShowcaseSelection = useCallback((options: {
        item: CreateShowcaseCase;
        hint: ShowcaseReplacementHint | null;
        file?: File | null;
    }) => {
        const { item, hint, file } = options;
        const resolvedPrompt = hint
            ? applyShowcaseHintToDraft(item.promptTemplate, item.slotPlaceholder, null, hint.value)
            : item.promptTemplate;
        pendingSourceRef.current = {
            caseId: item.id,
            sourceEl: cardElementMapRef.current[item.id] ?? null,
            hint,
        };
        setPreviewCaseId(null);
        onApplyTemplate(item, resolvedPrompt);
        if (file) {
            onAttachFiles?.([file]);
        }
    }, [onApplyTemplate, onAttachFiles]);

    const selectCase = useCallback((item: CreateShowcaseCase, sourceEl: HTMLElement | null) => {
        openPreview(item, sourceEl);
    }, [openPreview]);

    const handleTemplateApplied = useCallback((starterId?: string) => {
        if (!starterId?.startsWith(SHOWCASE_STARTER_PREFIX)) {
            pendingSourceRef.current = null;
            return;
        }
        const caseId = starterId.slice(SHOWCASE_STARTER_PREFIX.length);
        const pending = pendingSourceRef.current;
        pendingSourceRef.current = null;
        const sourceEl = pending && pending.caseId === caseId ? pending.sourceEl : null;

        flyCleanupRef.current?.();
        flyCleanupRef.current = sourceEl ? animateShowcaseFlyToComposer(sourceEl) : null;
        setAppliedHintState(
            pending && pending.caseId === caseId && pending.hint
                ? { caseId, hintId: pending.hint.id, value: pending.hint.value }
                : null,
        );
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => focusLaunchpadComposer());
        } else {
            focusLaunchpadComposer();
        }
    }, []);

    const cancelPendingSelection = useCallback(() => {
        pendingSourceRef.current = null;
    }, []);

    const applyHint = useCallback((hint: ShowcaseReplacementHint) => {
        if (!activeCase) return;
        setDraft((current) => applyShowcaseHintToDraft(current, activeCase.slotPlaceholder, appliedHintValue, hint.value));
        setAppliedHintState({ caseId: activeCase.id, hintId: hint.id, value: hint.value });
        focusLaunchpadComposer();
    }, [activeCase, appliedHintValue, setDraft]);

    const clearCase = useCallback(() => {
        if (!activeCase) return;
        const currentCase = activeCase;
        const expectedTemplateWithHint = appliedHintValue
            ? currentCase.promptTemplate.replace(currentCase.slotPlaceholder, appliedHintValue)
            : currentCase.promptTemplate;
        if (draft === currentCase.promptTemplate || draft === expectedTemplateWithHint) {
            setDraft("");
        }
        onClearTemplate?.();
        setAppliedHintState(null);
    }, [activeCase, appliedHintValue, draft, onClearTemplate, setDraft]);

    const resetShowcase = useCallback(() => {
        flyCleanupRef.current?.();
        flyCleanupRef.current = null;
        pendingSourceRef.current = null;
        setPreviewCaseId(null);
        setAppliedHintState(null);
    }, []);

    return {
        activeCase,
        appliedHintId,
        previewCase,
        canPreviewPrev: previewIndex > 0,
        canPreviewNext: previewIndex >= 0 && Boolean(cases && previewIndex < cases.length - 1),
        openPreview,
        closePreview,
        stepPreview,
        applyShowcaseSelection,
        selectCase,
        handleTemplateApplied,
        cancelPendingSelection,
        applyHint,
        clearCase,
        resetShowcase,
    };
}

export function LaunchpadShowcaseActiveBar({
    activeCase,
    appliedHintId,
    disabled,
    onApplyHint,
    onClear,
}: {
    activeCase: CreateShowcaseCase;
    appliedHintId: string | null;
    disabled?: boolean;
    onApplyHint: (hint: ShowcaseReplacementHint) => void;
    onClear: () => void;
}) {
    return (
        <div className="launchpad-showcase-active-bar" data-testid="launchpad-showcase-active-bar">
            <div className="launchpad-showcase-active-row">
                <span className="launchpad-showcase-active-chip">
                    <Sparkles size={13} aria-hidden="true" />
                    <span className="launchpad-showcase-active-label">
                        参考案例：{activeCase.title}
                    </span>
                    <button
                        type="button"
                        className="launchpad-showcase-active-dismiss"
                        aria-label="移除参考案例"
                        disabled={disabled}
                        onClick={onClear}
                    >
                        <X size={12} aria-hidden="true" />
                    </button>
                </span>
                <span className="launchpad-showcase-active-meta">
                    {activeCase.badge || `${activeCase.defaultVideoModel} · ${activeCase.durationLabel}`}
                </span>
            </div>
            {activeCase.replacementHints.length > 0 ? (
                <div className="launchpad-showcase-hint-row" role="group" aria-label="快捷替换槽位">
                    <span className="launchpad-showcase-hint-caption">点选直接替换：</span>
                    {activeCase.replacementHints.map((hint) => {
                        const selected = appliedHintId === hint.id;
                        return (
                            <button
                                key={hint.id}
                                type="button"
                                className="launchpad-showcase-hint-pill"
                                aria-pressed={selected}
                                disabled={disabled}
                                onClick={() => onApplyHint(hint)}
                            >
                                <span>{hint.label}</span>
                                <ArrowUpRight size={11} aria-hidden="true" />
                            </button>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
