import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const markdownComponents: Components = {
    table: ({ children }) => <div className="canvas-assistant-table-scroll" role="region" aria-label="回复表格" tabIndex={0}>
        <table>{children}</table>
    </div>,
};

/** 一次渲染完整 Markdown，再逐行露出正文，避免因半个语法块反复排版。 */
export const CanvasAssistantReply = memo(function CanvasAssistantReply({ text, reveal = false, onRevealEnd }: {
    text: string;
    reveal?: boolean;
    onRevealEnd?: () => void;
}) {
    const frameRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const frame = frameRef.current;
        const content = contentRef.current;
        if (!reveal || !frame || !content) return;
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            onRevealEnd?.();
            return;
        }
        const height = content.getBoundingClientRect().height;
        if (height <= 0) return;

        frame.dataset.revealing = "true";
        content.inert = true;
        const duration = Math.min(2600, Math.max(240, height / 0.52));
        const motion = frame.animate([{ height: "0px" }, { height: `${height}px` }], { duration, easing: "linear" });
        const stop = () => {
            resize.disconnect();
            motion.onfinish = null;
            motion.cancel();
            delete frame.dataset.revealing;
            content.inert = false;
        };
        const finish = () => {
            stop();
            onRevealEnd?.();
        };
        motion.onfinish = finish;
        const resize = new ResizeObserver(() => {
            if (Math.abs(content.getBoundingClientRect().height - height) > 1) finish();
        });
        resize.observe(content);
        return stop;
    }, [onRevealEnd, reveal, text]);

    if (!text) return null;
    return (
        <div ref={frameRef} className="canvas-assistant-reply-frame">
            <div ref={contentRef} className="canvas-assistant-reply">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{text}</ReactMarkdown>
            </div>
        </div>
    );
});

export function useAssistantReplyReveal(canvasId: string, turnId: string | undefined, receiving: boolean) {
    const [record, setRecord] = useState({ canvasId, turnId, receiving, revealId: undefined as string | undefined });
    if (record.canvasId !== canvasId || record.turnId !== turnId || record.receiving !== receiving) {
        const sameCanvas = record.canvasId === canvasId;
        const revealId = !sameCanvas ? undefined : record.turnId === turnId ? record.revealId : record.receiving ? turnId : undefined;
        setRecord({ canvasId, turnId, receiving, revealId });
    }
    const clearReveal = useCallback(() => {
        setRecord(current => current.revealId === undefined ? current : { ...current, revealId: undefined });
    }, []);
    return { revealId: record.revealId, clearReveal };
}
