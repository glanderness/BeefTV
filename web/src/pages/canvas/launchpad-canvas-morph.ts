import { useLayoutEffect, useRef, type RefObject } from "react";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import type { CreateAssistantMandateInput } from "@/services/api/agent-assistant";
import { formatBeefTVBudgetAmount, type BeefTVConnectionSummary } from "@/services/api/beeftv-connection";

export type LaunchpadComposerRect = {
    left: number;
    top: number;
    width: number;
    height: number;
    borderRadius?: number;
};

export type LaunchpadMorphOptions = {
    sourceRect: LaunchpadComposerRect;
    sidebarEl: HTMLElement;
    stageEl?: HTMLElement | null;
    promptPreview?: string;
    mandateAmountCny?: number;
    connection?: BeefTVConnectionSummary | null;
    onFinish?: () => void;
};

const CONSUMED_MORPH_KEYS = new Set<string>();

function prefersReducedMotion(): boolean {
    if (typeof document !== "undefined" && document.documentElement?.classList?.contains("no-motion")) {
        return true;
    }
    return typeof window !== "undefined"
        && typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function measureLaunchpadComposerRect(root?: ParentNode | null): LaunchpadComposerRect | null {
    if (typeof document === "undefined") return null;
    const scope = root ?? document;
    const host = scope.querySelector<HTMLElement>('[data-launchpad-composer-target="true"]');
    if (!host) return null;
    const box = host.querySelector<HTMLElement>(".canvas-assistant-composer") ?? host;
    const rect = box.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 32) return null;
    const computedRadius = Number.parseFloat(window.getComputedStyle(box).borderRadius || "20");
    const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
    const clampedTop = rect.bottom < 48 || rect.top > viewportHeight - 48
        ? Math.max(72, Math.round(viewportHeight * 0.36))
        : Math.max(24, Math.min(rect.top, viewportHeight - rect.height - 16));
    const clampedLeft = Math.max(16, Math.min(rect.left, Math.max(16, viewportWidth - rect.width - 16)));
    return {
        left: clampedLeft,
        top: clampedTop,
        width: rect.width,
        height: rect.height,
        borderRadius: Number.isFinite(computedRadius) && computedRadius > 0 ? computedRadius : 20,
    };
}

/**
 * 首页居中 Agent 对话框 → 画布右侧停靠栏的共享元素 FLIP 过渡编排：
 * 全程仅驱动 compositor 友好的 transform / opacity，不阻塞点击，并严格遵守 prefers-reduced-motion。
 */
export function runLaunchpadToCanvasMorph({
    sourceRect,
    sidebarEl,
    stageEl,
    promptPreview,
    mandateAmountCny,
    connection,
    onFinish,
}: LaunchpadMorphOptions): () => void {
    if (
        typeof document === "undefined"
        || typeof Element === "undefined"
        || typeof Element.prototype.animate !== "function"
        || document.documentElement?.classList?.contains("no-motion")
    ) {
        onFinish?.();
        return () => undefined;
    }

    const animations: Animation[] = [];
    const reduced = prefersReducedMotion();

    if (reduced) {
        animations.push(
            sidebarEl.animate([{ opacity: 0 }, { opacity: 1 }], {
                duration: 180,
                easing: "ease-out",
                fill: "none",
            }),
        );
        if (stageEl) {
            animations.push(
                stageEl.animate([{ opacity: 0.4 }, { opacity: 1 }], {
                    duration: 180,
                    easing: "ease-out",
                    fill: "none",
                }),
            );
        }
        let cleaned = false;
        const cancelAll = () => {
            if (cleaned) return;
            cleaned = true;
            for (const anim of animations) {
                try { anim.cancel(); } catch { /* ignore */ }
            }
        };
        void Promise.allSettled(animations.map((anim) => anim.finished)).then(() => {
            if (cleaned) return;
            cancelAll();
            onFinish?.();
        });
        return cancelAll;
    }

    const dockedComposer = sidebarEl.querySelector<HTMLElement>(".canvas-assistant-composer");
    const targetEl = dockedComposer ?? sidebarEl;
    const targetRect = targetEl.getBoundingClientRect();
    if (targetRect.width < 40 || targetRect.height < 32 || sourceRect.width < 40 || sourceRect.height < 32) {
        onFinish?.();
        return () => undefined;
    }

    const dx = targetRect.left - sourceRect.left;
    const dy = targetRect.top - sourceRect.top;
    const sx = Math.max(0.25, Math.min(2.5, targetRect.width / sourceRect.width));
    const sy = Math.max(0.25, Math.min(2.5, targetRect.height / sourceRect.height));

    // 1. 共享元素漂浮对话卡片（从首页居中原位平滑飞入画布右侧停靠位）
    const card = document.createElement("div");
    card.className = "canvas-launchpad-morph-card";
    card.setAttribute("data-testid", "launchpad-canvas-morph-card");
    card.setAttribute("aria-hidden", "true");
    card.style.left = `${sourceRect.left}px`;
    card.style.top = `${sourceRect.top}px`;
    card.style.width = `${sourceRect.width}px`;
    card.style.height = `${sourceRect.height}px`;
    card.style.borderRadius = `${sourceRect.borderRadius ?? 20}px`;

    const textBody = document.createElement("div");
    textBody.className = "canvas-launchpad-morph-text";
    textBody.textContent = (promptPreview || "").trim() || "正在进入导演工作台…";
    card.appendChild(textBody);

    const footer = document.createElement("div");
    footer.className = "canvas-launchpad-morph-footer";
    const statusPill = document.createElement("span");
    statusPill.className = "canvas-launchpad-morph-pill";
    const dot = document.createElement("span");
    dot.className = "canvas-launchpad-morph-dot";
    statusPill.appendChild(dot);
    const pillLabel = document.createElement("span");
    pillLabel.textContent = mandateAmountCny && mandateAmountCny > 0
        ? `免确认额度 · 剩 ${formatBeefTVBudgetAmount(mandateAmountCny, connection)}`
        : "正在进入导演工作台";
    statusPill.appendChild(pillLabel);
    footer.appendChild(statusPill);
    card.appendChild(footer);

    document.body.appendChild(card);

    const springEasing = "cubic-bezier(0.22, 1, 0.36, 1)";
    const duration = 500;
    const midSx = (1 + (sx - 1) * 0.44).toFixed(4);
    const midSy = (1 + (sy - 1) * 0.44).toFixed(4);
    const flight = card.animate(
        [
            { transform: "translate3d(0px, 0px, 0px) scale(1, 1)" },
            { transform: `translate3d(${(dx * 0.48).toFixed(1)}px, ${(dy * 0.44 - 10).toFixed(1)}px, 0px) scale(${midSx}, ${midSy})`, offset: 0.46 },
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` },
        ],
        {
            duration,
            easing: springEasing,
            fill: "forwards",
        },
    );
    animations.push(flight);

    // 卡片外壳在落地最后 28% 区间平滑淡出交接给真实停靠输入框，避免重影
    animations.push(
        card.animate(
            [
                { opacity: 1, offset: 0 },
                { opacity: 0.96, offset: 0.72 },
                { opacity: 0, offset: 1 },
            ],
            {
                duration,
                easing: "ease-out",
                fill: "forwards",
            },
        ),
    );

    // 内部预览文字与状态胶囊在起飞前半程柔和淡出（右侧消息气泡同步出现），彻底避免非等比缩放导致文字压扁
    animations.push(
        textBody.animate(
            [
                { opacity: 1 },
                { opacity: 0 },
            ],
            {
                duration: 210,
                easing: "ease-out",
                fill: "forwards",
            },
        ),
    );
    animations.push(
        footer.animate(
            [
                { opacity: 1 },
                { opacity: 0 },
            ],
            {
                duration: 240,
                easing: "ease-out",
                fill: "forwards",
            },
        ),
    );

    // 2. 右侧栏本体同步从右侧轻柔滑入承接漂浮卡片
    animations.push(
        sidebarEl.animate(
            [
                { opacity: 0, transform: "translate3d(32px, 0px, 0px) scale(0.992)" },
                { opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
            ],
            {
                duration: 430,
                delay: 40,
                easing: springEasing,
                fill: "both",
            },
        ),
    );

    // 3. 真实的右侧底部输入框先隐身，等漂浮卡片落地时无缝交接，避免重影
    if (dockedComposer) {
        animations.push(
            dockedComposer.animate(
                [
                    { opacity: 0, offset: 0 },
                    { opacity: 0, offset: 0.65 },
                    { opacity: 1, offset: 1 },
                ],
                {
                    duration,
                    easing: "ease-out",
                    fill: "both",
                },
            ),
        );
    }

    // 4. 无限画布舞台轻盈景深展开
    if (stageEl) {
        animations.push(
            stageEl.animate(
                [
                    { opacity: 0.18, transform: "scale(0.978)" },
                    { opacity: 1, transform: "scale(1)" },
                ],
                {
                    duration: 460,
                    easing: springEasing,
                    fill: "both",
                },
            ),
        );
        const hudEl = stageEl.querySelector<HTMLElement>(".canvas-agent-follow-hud");
        if (hudEl) {
            animations.push(
                hudEl.animate(
                    [
                        { opacity: 0, transform: "translate3d(0px, -14px, 0px) scale(0.94)" },
                        { opacity: 1, transform: "translate3d(0px, 0px, 0px) scale(1)" },
                    ],
                    {
                        duration: 380,
                        delay: 120,
                        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
                        fill: "both",
                    },
                ),
            );
        }
    }

    let cleaned = false;
    const cleanup = (completed: boolean) => {
        if (cleaned) return;
        cleaned = true;
        for (const anim of animations) {
            try { anim.cancel(); } catch { /* ignore */ }
        }
        card.remove();
        if (completed) onFinish?.();
    };

    void flight.finished.then(() => cleanup(true), () => cleanup(false));
    const fallbackTimer = window.setTimeout(() => cleanup(true), 900);

    return () => {
        window.clearTimeout(fallbackTimer);
        cleanup(false);
    };
}

type UseLaunchpadHandoffMorphOptions = {
    isPage: boolean;
    dockable: boolean;
    canvasId?: string | null;
    handoffFromLaunchpad?: boolean;
    handoffKey?: string;
    handoffSourceRect?: LaunchpadComposerRect;
    sidebarRef: RefObject<HTMLDivElement | null>;
    pendingRequestText?: string;
    pendingRequestAutoSend?: boolean;
    pendingRequestMandate?: CreateAssistantMandateInput;
    activeMandate?: { maxAmountCny?: number } | null;
    pendingUserText?: string | null;
    streaming: boolean;
    turnCount: number;
};

/**
 * 管理首页到画布右侧栏交接时的共享元素 FLIP 动效与首帧乐观态：
 * 1. 通过模块级 CONSUMED_MORPH_KEYS 防止同路由关闭/重开侧栏重播，但仅在动画播完时记为已消费，兼容 React.StrictMode 双挂载；
 * 2. 通过 ref 隔离动效预览文本与请求消费时序，避免 pendingComposerRequest 被消费后误中断 520ms 过渡动画；
 * 3. 当自动发送失败/中止/回退草稿（!pendingRequestAutoSend && !streaming）时立即清空乐观态与临时预算显示。
 */
export function useLaunchpadHandoffMorph({
    isPage,
    dockable,
    canvasId,
    handoffFromLaunchpad,
    handoffKey,
    handoffSourceRect,
    sidebarRef,
    pendingRequestText,
    pendingRequestAutoSend,
    pendingRequestMandate,
    activeMandate,
    pendingUserText,
    streaming,
    turnCount,
}: UseLaunchpadHandoffMorphOptions) {
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const mandateFallbackRef = useRef<CreateAssistantMandateInput | null>(null);
    const textFallbackRef = useRef<string>("");
    const playedInMountRef = useRef(false);

    if (handoffFromLaunchpad && pendingRequestAutoSend) {
        if (pendingRequestText && !textFallbackRef.current) {
            textFallbackRef.current = pendingRequestText;
        }
        if (pendingRequestMandate && !mandateFallbackRef.current) {
            mandateFallbackRef.current = pendingRequestMandate;
        }
    }
    if (activeMandate || !handoffFromLaunchpad || (!pendingRequestAutoSend && !streaming)) {
        mandateFallbackRef.current = null;
    }
    if (pendingUserText || turnCount > 0 || !handoffFromLaunchpad || (!pendingRequestAutoSend && !streaming)) {
        textFallbackRef.current = "";
    }

    const previewRef = useRef({
        text: "",
        mandateAmountCny: undefined as number | undefined,
        connection: null as BeefTVConnectionSummary | null,
    });
    previewRef.current = {
        text: pendingRequestText || textFallbackRef.current || pendingUserText || "",
        mandateAmountCny: pendingRequestMandate?.maxAmountCny ?? mandateFallbackRef.current?.maxAmountCny ?? activeMandate?.maxAmountCny,
        connection: beefConnection,
    };

    const morphKey = handoffSourceRect
        ? `${canvasId || "canvas"}:${handoffKey || `${handoffSourceRect.left}:${handoffSourceRect.top}`}`
        : "";
    const shouldMorph = Boolean(!isPage && dockable && handoffFromLaunchpad && handoffSourceRect && morphKey && !CONSUMED_MORPH_KEYS.has(morphKey));

    useLayoutEffect(() => {
        if (!shouldMorph || !handoffSourceRect || !sidebarRef.current) return;
        const stageEl = sidebarRef.current.closest("main")?.querySelector<HTMLElement>("[data-canvas-editor]") ?? null;
        return runLaunchpadToCanvasMorph({
            sourceRect: handoffSourceRect,
            sidebarEl: sidebarRef.current,
            stageEl,
            promptPreview: previewRef.current.text,
            mandateAmountCny: previewRef.current.mandateAmountCny,
            connection: previewRef.current.connection,
            onFinish: () => {
                playedInMountRef.current = true;
                if (CONSUMED_MORPH_KEYS.size > 64) CONSUMED_MORPH_KEYS.clear();
                CONSUMED_MORPH_KEYS.add(morphKey);
            },
        });
    }, [handoffSourceRect, morphKey, shouldMorph, sidebarRef]);

    return {
        optimisticHandoffText: textFallbackRef.current || undefined,
        fallbackPendingMandate: !activeMandate ? mandateFallbackRef.current : null,
        shouldMorph,
        suppressCssEntry: shouldMorph || playedInMountRef.current,
    };
}
