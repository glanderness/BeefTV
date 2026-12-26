import { Download, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

type Props = {
    kind: "image" | "video";
    onDownload: () => Promise<string | void>;
};

export function MediaDownloadButton({ kind, onDownload }: Props) {
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
    const label = kind === "image" ? "下载原图" : "下载视频";

    useEffect(() => {
        if (!feedback) return;
        const timer = window.setTimeout(() => setFeedback(null), feedback.error ? 4500 : 2800);
        return () => window.clearTimeout(timer);
    }, [feedback]);

    const download = async () => {
        if (busy) return;
        setFeedback(null);
        setBusy(true);
        try {
            const notice = await onDownload();
            if (notice?.trim()) setFeedback({ error: false, text: notice });
        } catch (err) {
            const text = err instanceof Error && err.message.trim() ? err.message.trim() : "下载失败，请重试";
            setFeedback({ error: true, text });
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <button
                type="button"
                data-testid={`canvas-${kind}-download`}
                aria-label={label}
                aria-busy={busy}
                aria-disabled={busy}
                className="viewer-tool viewer-reveal"
                onClick={download}
            >
                {busy ? <LoaderCircle className="size-4 motion-safe:animate-spin" /> : <Download className="size-4" />}
                <span className="viewer-reveal-label">{label}</span>
            </button>
            {feedback && (
                <span data-testid="media-export-feedback" role={feedback.error ? "alert" : "status"} className="viewer-export-feedback">
                    {feedback.text}
                </span>
            )}
        </>
    );
}
