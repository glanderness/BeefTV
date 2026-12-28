import { Play, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import {
    buildShowcaseUserDraft,
    shouldSeedShowcaseReferenceVideo,
    type CreateShowcaseCase,
    type ShowcaseReplacementHint,
} from "./create-showcase-cases";
import { CanvasAssistantTemplatePicker } from "../canvas/canvas-assistant-template-picker";
import { ShowcaseTheaterModal } from "./showcase-theater-modal";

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
    readyForQuickSend?: boolean;
    onQuickSend?: () => void;
    onImportTemplateBundle?: (item: CreateShowcaseCase, signal?: AbortSignal) => Promise<boolean | void> | boolean | void;
};

export function useLaunchpadShowcase({
    cases,
    draft,
    setDraft,
    activeStarterId,
    onApplyTemplate,
    onClearTemplate,
    onAttachFiles,
    readyForQuickSend = false,
    onQuickSend,
    onImportTemplateBundle,
}: UseLaunchpadShowcaseOptions) {
    const { isEn } = useI18n();
    const [appliedHintState, setAppliedHintState] = useState<{ caseId: string; hint: ShowcaseReplacementHint } | null>(null);
    const [previewCaseId, setPreviewCaseId] = useState<string | null>(null);
    const [quickTryPending, setQuickTryPending] = useState(false);
    const [importingTemplateBundle, setImportingTemplateBundle] = useState(false);
    const importingBundleRef = useRef(false);
    const importAbortRef = useRef<AbortController | null>(null);
    const flyCleanupRef = useRef<(() => void) | null>(null);
    const pendingSourceRef = useRef<{ caseId: string; sourceEl: HTMLElement | null; hint: ShowcaseReplacementHint | null; skipFly?: boolean } | null>(null);
    const cardElementMapRef = useRef<Record<string, HTMLElement | null>>({});

    useEffect(() => () => {
        importAbortRef.current?.abort();
        importAbortRef.current = null;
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
        ? appliedHintState.hint
        : null;
    const inferredHint = !explicitHint && activeCase
        ? (activeCase.replacementHints.find((hint) => draft.includes(hint.label) || draft.includes(hint.value)) ?? null)
        : null;
    const appliedHint = explicitHint ?? inferredHint;
    const appliedHintId = appliedHint?.id ?? null;

    const openPreview = useCallback((item: CreateShowcaseCase, sourceEl: HTMLElement | null) => {
        cardElementMapRef.current[item.id] = sourceEl;
        setPreviewCaseId(item.id);
    }, []);

    const closePreview = useCallback(() => {
        if (importingBundleRef.current) {
            importAbortRef.current?.abort();
        }
        setPreviewCaseId(null);
    }, []);

    const importTemplateBundle = useCallback(async (item: CreateShowcaseCase) => {
        if (!onImportTemplateBundle || importingBundleRef.current) return;
        const controller = new AbortController();
        importAbortRef.current = controller;
        importingBundleRef.current = true;
        setImportingTemplateBundle(true);
        try {
            const imported = await onImportTemplateBundle(item, controller.signal);
            if (imported !== false && !controller.signal.aborted) {
                setPreviewCaseId(null);
            }
        } catch {
            // Caller surfaces actionable error toast; keep modal open on failure unless aborted.
        } finally {
            if (importAbortRef.current === controller) {
                importAbortRef.current = null;
                importingBundleRef.current = false;
                setImportingTemplateBundle(false);
            }
        }
    }, [onImportTemplateBundle]);

    const stepPreview = useCallback((delta: -1 | 1) => {
        if (importingBundleRef.current) return;
        if (!cases?.length || previewIndex < 0) return;
        const nextIndex = previewIndex + delta;
        if (nextIndex < 0 || nextIndex >= cases.length) return;
        setPreviewCaseId(cases[nextIndex]!.id);
    }, [cases, previewIndex]);

    const applyShowcaseSelection = useCallback((options: {
        item: CreateShowcaseCase;
        hint: ShowcaseReplacementHint | null;
        file?: File | null;
        files?: File[];
        quickSend?: boolean;
    }) => {
        const { item, hint, file, files, quickSend } = options;
        const resolvedPrompt = buildShowcaseUserDraft(item, hint, isEn);
        pendingSourceRef.current = {
            caseId: item.id,
            sourceEl: cardElementMapRef.current[item.id] ?? null,
            hint,
            skipFly: Boolean(quickSend),
        };
        setPreviewCaseId(null);
        setQuickTryPending(Boolean(quickSend));
        onApplyTemplate(item, resolvedPrompt);
        const pickedFiles = files?.length ? files : (file ? [file] : []);
        if (pickedFiles.length > 0) {
            onAttachFiles?.(pickedFiles);
        }
    }, [isEn, onApplyTemplate, onAttachFiles]);

    useEffect(() => {
        if (!quickTryPending || !readyForQuickSend || !activeCase) return;
        setQuickTryPending(false);
        onQuickSend?.();
    }, [activeCase, onQuickSend, quickTryPending, readyForQuickSend]);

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
        const sourceEl = pending && pending.caseId === caseId && !pending.skipFly ? pending.sourceEl : null;

        flyCleanupRef.current?.();
        flyCleanupRef.current = sourceEl ? animateShowcaseFlyToComposer(sourceEl) : null;
        setAppliedHintState(
            pending && pending.caseId === caseId && pending.hint
                ? { caseId, hint: pending.hint }
                : null,
        );
        if (!pending?.skipFly) {
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => focusLaunchpadComposer());
            } else {
                focusLaunchpadComposer();
            }
        }
    }, []);

    const cancelPendingSelection = useCallback(() => {
        pendingSourceRef.current = null;
    }, []);

    const applyHint = useCallback((hint: ShowcaseReplacementHint) => {
        if (!activeCase) return;
        setDraft(buildShowcaseUserDraft(activeCase, hint, isEn));
        setAppliedHintState({ caseId: activeCase.id, hint });
        focusLaunchpadComposer();
    }, [activeCase, isEn, setDraft]);

    const clearCase = useCallback(() => {
        if (!activeCase) return;
        const defaultDraft = buildShowcaseUserDraft(activeCase, null, isEn);
        const hintDraft = appliedHint ? buildShowcaseUserDraft(activeCase, appliedHint, isEn) : null;
        if (draft === defaultDraft || (hintDraft && draft === hintDraft) || draft === activeCase.promptTemplate) {
            setDraft("");
        }
        onClearTemplate?.();
        setAppliedHintState(null);
    }, [activeCase, appliedHint, draft, isEn, onClearTemplate, setDraft]);

    const resetShowcase = useCallback(() => {
        flyCleanupRef.current?.();
        flyCleanupRef.current = null;
        pendingSourceRef.current = null;
        setQuickTryPending(false);
        setPreviewCaseId(null);
        setAppliedHintState(null);
    }, []);

    return {
        activeCase,
        appliedHint,
        appliedHintId,
        previewCase,
        importingTemplateBundle,
        canImportTemplateBundle: Boolean(onImportTemplateBundle),
        canPreviewPrev: previewIndex > 0,
        canPreviewNext: previewIndex >= 0 && Boolean(cases && previewIndex < cases.length - 1),
        openPreview,
        closePreview,
        stepPreview,
        applyShowcaseSelection,
        importTemplateBundle,
        selectCase,
        handleTemplateApplied,
        cancelPendingSelection,
        applyHint,
        clearCase,
        resetShowcase,
    };
}

export function LaunchpadShowcaseRefCard({
    activeCase,
    appliedHint,
    disabled,
    onReopenPreview,
    onClear,
}: {
    activeCase: CreateShowcaseCase;
    appliedHint?: ShowcaseReplacementHint | null;
    disabled?: boolean;
    onReopenPreview?: () => void;
    onClear: () => void;
}) {
    const kindPrefix = shouldSeedShowcaseReferenceVideo(activeCase)
        ? "同款原片"
        : activeCase.mode === "prompt_direct"
            ? "模型直出配方"
            : activeCase.slotMediaKind === "video"
                ? "口播精剪配方"
                : "同款参考配方";
    const metaText = appliedHint
        ? `${kindPrefix} · ${appliedHint.label}`
        : `${kindPrefix} · ${activeCase.durationLabel}`;

    return (
        <div className="launchpad-showcase-ref-strip" data-testid="launchpad-showcase-ref-card">
            <div className="launchpad-showcase-ref-card">
                <button
                    type="button"
                    className="launchpad-showcase-ref-trigger"
                    disabled={disabled || !onReopenPreview}
                    onClick={onReopenPreview}
                    title="点击回看同款样片或切换方向"
                >
                    <span className="launchpad-showcase-ref-thumb" aria-hidden="true">
                        <img src={activeCase.posterUrl} alt="" />
                        <span className="launchpad-showcase-ref-play">
                            <Play size={9} fill="currentColor" strokeWidth={0} />
                        </span>
                    </span>
                    <span className="launchpad-showcase-ref-info">
                        <span className="launchpad-showcase-ref-title">{activeCase.title}</span>
                        <span className="launchpad-showcase-ref-meta">{metaText}</span>
                    </span>
                </button>
                <button
                    type="button"
                    className="launchpad-showcase-ref-dismiss"
                    aria-label="移除参考案例"
                    disabled={disabled}
                    onClick={onClear}
                >
                    <X size={12} aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}

export const LaunchpadShowcaseActiveBar = LaunchpadShowcaseRefCard;

export function LaunchpadShowcaseTheaterModalBridge({
    showcase,
}: {
    showcase: ReturnType<typeof useLaunchpadShowcase>;
}) {
    return (
        <ShowcaseTheaterModal
            open={Boolean(showcase.previewCase)}
            item={showcase.previewCase}
            canPrev={showcase.canPreviewPrev}
            canNext={showcase.canPreviewNext}
            onPrev={() => showcase.stepPreview(-1)}
            onNext={() => showcase.stepPreview(1)}
            onClose={showcase.closePreview}
            onTrySameStyle={({ item, hint, file, files }) => showcase.applyShowcaseSelection({ item, hint, file, files, quickSend: true })}
            onFillComposer={({ item, hint, file, files }) => showcase.applyShowcaseSelection({ item, hint, file, files, quickSend: false })}
            onImportTemplateBundle={showcase.canImportTemplateBundle ? showcase.importTemplateBundle : undefined}
            importingTemplateBundle={showcase.importingTemplateBundle}
        />
    );
}

export function LaunchpadShowcaseTemplateMenu({
    showcase,
    cases,
    onClose,
}: {
    showcase: ReturnType<typeof useLaunchpadShowcase>;
    cases: readonly CreateShowcaseCase[];
    onClose: () => void;
}) {
    return (
        <CanvasAssistantTemplatePicker
            templates={cases}
            activeId={showcase.activeCase?.id}
            onSelect={(item) => {
                showcase.applyShowcaseSelection({ item, hint: null });
                onClose();
            }}
            onPreview={(item) => {
                onClose();
                showcase.openPreview(item, null);
            }}
        />
    );
}
