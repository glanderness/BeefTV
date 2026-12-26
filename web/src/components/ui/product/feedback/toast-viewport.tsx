import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { CELADON_EASE, isCeladonMotionReduced } from "@/lib/motion";
import { cn } from "@/lib/utils";
import "./feedback.css";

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
    if (tone === "success") return <CheckCircle2 data-slot="toast-icon" data-tone={tone} className="size-4" aria-hidden />;
    if (tone === "error") return <XCircle data-slot="toast-icon" data-tone={tone} className="size-4" aria-hidden />;
    if (tone === "warning") return <AlertTriangle data-slot="toast-icon" data-tone={tone} className="size-4" aria-hidden />;
    if (tone === "loading") return <Loader2 data-slot="toast-icon" data-tone={tone} data-slot-spin="true" className="size-4 animate-spin" aria-hidden />;
    return <Info data-slot="toast-icon" data-tone={tone} className="size-4" aria-hidden />;
}

export function ToastViewport({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: string) => void }) {
    if (typeof document === "undefined") return null;
    const reduced = isCeladonMotionReduced();

    return createPortal(
        <div
            data-slot="toast-viewport"
            style={{ position: "fixed", top: 18, left: 0, right: 0, zIndex: "var(--z-max, 2000)", pointerEvents: "none" }}
        >
            <AnimatePresence initial={false}>
                {items.map((item) => (
                    <motion.div
                        key={item.id}
                        layout={!reduced}
                        data-slot="toast"
                        data-tone={item.tone}
                        data-dismissible={item.tone !== "loading" ? "true" : undefined}
                        role={item.tone === "error" ? "alert" : "status"}
                        aria-live={item.tone === "error" ? "assertive" : "polite"}
                        initial={reduced ? { opacity: 1 } : { opacity: 0, y: -10, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.96 }}
                        transition={reduced ? { duration: 0.01 } : { duration: 0.18, ease: CELADON_EASE.out }}
                        onClick={() => { if (item.tone !== "loading") onDismiss(item.id); }}
                        className={cn(item.className)}
                    >
                        <ToastIcon tone={item.tone} />
                        <span data-slot="toast-content">{item.content}</span>
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>,
        document.body,
    );
}
