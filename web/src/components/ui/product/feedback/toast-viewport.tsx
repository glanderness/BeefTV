import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { CELADON_EASE, isCeladonMotionReduced } from "@/lib/motion";
import { cn } from "@/lib/utils";

export type ToastTone = "success" | "error" | "warning" | "info" | "loading";

export type ToastItem = {
    id: string;
    key?: string;
    tone: ToastTone;
    content: ReactNode;
    className?: string;
    onClose?: () => void;
};

function ToastIcon({ tone }: { tone: ToastTone }) {
    if (tone === "success") return <CheckCircle2 className="size-4 shrink-0 text-status-success" aria-hidden />;
    if (tone === "error") return <XCircle className="size-4 shrink-0 text-status-error" aria-hidden />;
    if (tone === "warning") return <AlertTriangle className="size-4 shrink-0 text-status-warning" aria-hidden />;
    if (tone === "loading") return <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />;
    return <Info className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

export function ToastViewport({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: string) => void }) {
    if (typeof document === "undefined") return null;
    const reduced = isCeladonMotionReduced();

    return createPortal(
        <div
            data-slot="toast-viewport"
            className="pointer-events-none fixed inset-x-0 top-4 z-[var(--z-max)] flex flex-col items-center gap-2 px-4"
        >
            <AnimatePresence initial={false}>
                {items.map((item) => (
                    <motion.div
                        key={item.id}
                        layout={!reduced}
                        data-slot="toast"
                        data-tone={item.tone}
                        role={item.tone === "error" ? "alert" : "status"}
                        aria-live={item.tone === "error" ? "assertive" : "polite"}
                        initial={reduced ? { opacity: 1 } : { opacity: 0, y: -10, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.96 }}
                        transition={reduced ? { duration: 0.01 } : { duration: 0.18, ease: CELADON_EASE.out }}
                        onClick={() => { if (item.tone !== "loading") onDismiss(item.id); }}
                        className={cn(
                            "pointer-events-auto flex max-w-[min(460px,calc(100vw-32px))] items-center gap-2 rounded-full border border-border bg-surface-strong px-3.5 py-2 text-caption font-medium text-foreground shadow-[var(--elevation-overlay)]",
                            item.tone !== "loading" && "cursor-pointer",
                            item.className,
                        )}
                    >
                        <ToastIcon tone={item.tone} />
                        <span className="min-w-0 break-words leading-snug">{item.content}</span>
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>,
        document.body,
    );
}
