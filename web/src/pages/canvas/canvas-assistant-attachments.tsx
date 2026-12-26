import { Popover } from "@/components/ui/base/popover";
import { Select } from "@/components/ui/base/select";
import { File, FileCode, FileSpreadsheet, FileText, Film, Image, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
import { resourceStorageKey } from "@/services/api/resources";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { cacheResourceObjectUrl, peekCachedResourceObjectUrl } from "@/services/resource-blob-cache";
import { captureCanvasVideoPosterBlobUrl, resolveServerVideoPosterUrl } from "@/services/canvas-video-preview";
import { ASSISTANT_ATTACHMENT_PURPOSES, assistantAttachmentPurposes, attachmentRangeError, isAssistantVisualAttachment } from "@/services/assistant-attachments";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import "./canvas-assistant-media-attachments.css";
import { Button } from "@/components/ui/base/buttons";
import { InputNumber } from "@/components/ui/base/input";

const VIDEO_PREVIEW_DELAY_MS = 250;
const PREVIEW_MEDIA_CLASS = "canvas-node-reference-hover-image";

function formatAttachmentBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "已保存文件";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileExtensionLabel(name: string): string {
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || dot >= name.length - 1) return "文件";
    return name.slice(dot + 1, dot + 9).toUpperCase();
}

function FileAttachmentIcon({ name }: { name: string }) {
    const ext = fileExtensionLabel(name).toLowerCase();
    if (["csv", "tsv", "xls", "xlsx"].includes(ext)) return <FileSpreadsheet size={18} aria-hidden="true" />;
    if (["json", "jsonl", "yaml", "yml", "xml", "html", "htm", "js", "jsx", "ts", "tsx", "py", "go", "rs", "sql", "sh", "css"].includes(ext)) {
        return <FileCode size={18} aria-hidden="true" />;
    }
    if (["txt", "md", "markdown", "doc", "docx", "pdf", "ppt", "pptx", "srt", "vtt", "ass", "lrc", "log"].includes(ext)) {
        return <FileText size={18} aria-hidden="true" />;
    }
    return <File size={18} aria-hidden="true" />;
}

function AttachmentPreview({ attachment }: { attachment: AssistantAttachment }) {
    const storageKey = resourceStorageKey(attachment.resourceId);
    const identity = `${attachment.kind}:${attachment.resourceId}`;
    const [retry, setRetry] = useState(0);
    const [preview, setPreview] = useState<{ identity: string; url: string; error: boolean } | null>(null);
    useEffect(() => {
        let cancelled = false;
        setPreview(null);
        if (attachment.kind === "file") return;
        const load = async () => {
            return cacheResourceObjectUrl(storageKey);
        };
        void load().then(url => {
            if (!cancelled) setPreview({ identity, url, error: !url });
        }).catch(() => {
            if (!cancelled) setPreview({ identity, url: "", error: true });
        });
        return () => { cancelled = true; };
    }, [attachment.kind, identity, retry, storageKey]);
    if (attachment.kind === "file") {
        return (
            <div className="canvas-assistant-file-card">
                <span className="canvas-assistant-file-icon"><FileAttachmentIcon name={attachment.name} /></span>
                <span className="canvas-assistant-file-meta">
                    <span className="canvas-assistant-file-ext">{fileExtensionLabel(attachment.name)}</span>
                    <span className="canvas-assistant-meta">{formatAttachmentBytes(attachment.bytes)}</span>
                </span>
            </div>
        );
    }
    const current = preview?.identity === identity ? preview : null;
    const url = current?.url || peekCachedResourceObjectUrl(storageKey);
    if (current?.error) return <span className="canvas-assistant-meta" role="status">预览暂时无法显示<Button size="sm" onClick={() => setRetry(value => value + 1)}>重读预览</Button></span>;
    if (!url) return <span className="canvas-assistant-meta" role="status">正在读取预览…</span>;
    const onError = () => setPreview({ identity, url: "", error: true });
    return attachment.kind === "image" ? <img src={url} alt={attachment.name} loading="lazy" onError={onError} />
        : <audio src={url} aria-label={attachment.name} controls preload="metadata" onError={onError} />;
}

function AttachmentOptions({ attachment, onChange }: {
    attachment: AssistantAttachment;
    onChange?: (attachment: AssistantAttachment) => void;
}) {
    const error = attachmentRangeError(attachment);
    const supportsRange = attachment.kind === "audio";
    const editableKind = attachment.kind === "audio" || attachment.kind === "file" ? attachment.kind : null;
    const purposeLabel = (purpose: unknown) => ASSISTANT_ATTACHMENT_PURPOSES.find(item => item.value === purpose)?.label;
    return <>
        {attachment.kind !== "file" ? (
            <span className="canvas-assistant-meta">{attachment.bytes > 0 ? formatAttachmentBytes(attachment.bytes) : "已保存素材"}{attachment.durationMs ? ` · ${(attachment.durationMs / 1000).toFixed(1)} 秒` : ""}</span>
        ) : null}
        {onChange && editableKind ? <Select size="small" aria-label={`${attachment.name} 的用途`} value={attachment.purpose} options={assistantAttachmentPurposes(editableKind)}
            labelRender={({ value }) => purposeLabel(value) || value}
            onChange={purpose => onChange({ ...attachment, purpose })} /> : <span className="canvas-assistant-meta">{purposeLabel(attachment.purpose) || "仅分析"}</span>}
        {attachment.kind === "audio" && onChange ? <div className="canvas-assistant-attachment-range">
            <InputNumber size="sm" min={0} changeOnBlur={false} aria-label={`${attachment.name} 起始秒`} placeholder="起始秒" value={attachment.start} onChange={start => onChange({ ...attachment, start: start ?? undefined })} />
            <span>—</span><InputNumber size="sm" min={0} changeOnBlur={false} aria-label={`${attachment.name} 结束秒`} placeholder="结束秒" value={attachment.end} onChange={end => onChange({ ...attachment, end: end ?? undefined })} />
        </div> : supportsRange && (attachment.start !== undefined || attachment.end !== undefined) ? <span className="canvas-assistant-meta">{attachment.start ?? 0} — {attachment.end} 秒</span> : null}
        {error ? <span className="canvas-assistant-meta" role="status">{error}</span> : null}
    </>;
}

function VideoAttachmentPoster({ storageKey, alt = "", className }: { storageKey: string; alt?: string; className?: string }) {
    const [serverPosterFailed, setServerPosterFailed] = useState(false);
    const [capturedPoster, setCapturedPoster] = useState("");
    const serverPoster = serverPosterFailed ? "" : resolveServerVideoPosterUrl({ metadata: { storageKey } });

    useEffect(() => {
        if (serverPoster) return;
        const controller = new AbortController();
        let url = "";
        void captureCanvasVideoPosterBlobUrl({ metadata: { storageKey } }, { signal: controller.signal }).then(poster => {
            if (controller.signal.aborted) {
                if (poster) URL.revokeObjectURL(poster);
                return;
            }
            url = poster;
            setCapturedPoster(poster);
        }).catch(() => undefined);
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [serverPoster, storageKey]);

    const poster = serverPoster || capturedPoster;
    if (!poster) return alt ? <span className="canvas-assistant-meta">正在读取视频预览…</span> : <Film size={22} aria-hidden="true" />;
    return <img src={poster} alt={alt} className={className} loading={alt ? "eager" : "lazy"} decoding="async" onError={() => {
        if (serverPoster) setServerPosterFailed(true);
        else setCapturedPoster("");
    }} />;
}

function VideoAttachmentHoverPlayback({ storageKey, name }: { storageKey: string; name: string }) {
    const playback = useResourceVideoPlayback(storageKey, "");
    const videoRef = useRef<HTMLVideoElement>(null);
    const [playingUrl, setPlayingUrl] = useState("");

    useEffect(() => {
        const video = videoRef.current;
        if (!video || !playback.url || playback.error) return;
        video.src = playback.url;
        void video.play().catch(() => undefined);
        return () => {
            video.pause();
            video.removeAttribute("src");
            video.load();
        };
    }, [playback.url, playback.error]);

    if (!playback.url || playback.error) return null;
    return <video
        key={playback.url}
        ref={videoRef}
        className={`${PREVIEW_MEDIA_CLASS} canvas-assistant-hover-player`}
        aria-label={`预览 ${name}`}
        data-playing={playingUrl === playback.url}
        muted
        playsInline
        preload="metadata"
        onPlaying={() => setPlayingUrl(playback.url)}
        {...playback.videoFallbackProps}
    />;
}

function MediaAttachmentTile({ attachment, index, onReference, onPreview, onRemove }: {
    attachment: AssistantAttachment;
    index: number;
    onReference?: () => void;
    onPreview?: () => void;
    onRemove?: () => void;
}) {
    const [previewOpen, setPreviewOpen] = useState(false);
    const [videoHovered, setVideoHovered] = useState(false);
    const [playPreview, setPlayPreview] = useState(false);
    const storageKey = resourceStorageKey(attachment.resourceId);
    const isVideo = attachment.kind === "video";
    const label = `${isVideo ? "视频" : "图片"} ${index}`;
    const activate = onReference || onPreview;
    const thumbnail = <>
        {isVideo ? <VideoAttachmentPoster storageKey={storageKey} /> : <CachedResourceImage storageKey={storageKey} previewSize={256} alt="" fallback={<Image size={22} aria-hidden="true" />} />}
        <span className="canvas-assistant-media-order" aria-hidden="true">{index}</span>
    </>;
    const stopPlayback = useCallback(() => {
        setVideoHovered(false);
        setPlayPreview(false);
    }, []);

    useEffect(() => {
        if (!videoHovered) return;
        const timer = window.setTimeout(() => setPlayPreview(true), VIDEO_PREVIEW_DELAY_MS);
        window.addEventListener("blur", stopPlayback);
        document.addEventListener("visibilitychange", stopPlayback);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener("blur", stopPlayback);
            document.removeEventListener("visibilitychange", stopPlayback);
        };
    }, [videoHovered, stopPlayback]);

    return (
        <Popover
            open={previewOpen}
            onOpenChange={open => {
                setPreviewOpen(open);
                if (!open) stopPlayback();
            }}
            trigger={["hover", "focus"]}
            mouseEnterDelay={0.18}
            mouseLeaveDelay={0}
            placement="top"
            arrow={false}
            destroyOnHidden
            classNames={{ container: "app-unframed-popover" }}
            styles={{
                root: { pointerEvents: "none", filter: "none" },
                container: { padding: 0, border: 0, background: "transparent", boxShadow: "none" },
                content: { padding: 0 },
            }}
            content={isVideo
                ? <div className="canvas-assistant-video-hover">
                    <VideoAttachmentPoster storageKey={storageKey} alt={attachment.name} className={PREVIEW_MEDIA_CLASS} />
                    {previewOpen && playPreview ? <VideoAttachmentHoverPlayback storageKey={storageKey} name={attachment.name} /> : null}
                </div>
                : <CachedResourceImage eager storageKey={storageKey} previewSize={512} alt={attachment.name} className={PREVIEW_MEDIA_CLASS}
                    fallback={<span className="canvas-assistant-meta">预览暂不可用</span>}
                    loadingFallback={<span className="canvas-assistant-meta">正在读取预览…</span>} />}
        >
            <div
                className="canvas-assistant-media-tile"
                onPointerEnter={event => {
                    if (isVideo && event.pointerType === "mouse" && !event.buttons && !document.hidden
                        && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) setVideoHovered(true);
                }}
                onPointerLeave={stopPlayback}
                onPointerCancel={stopPlayback}
                onKeyDown={event => {
                    if (event.key !== "Escape") return;
                    setPreviewOpen(false);
                    stopPlayback();
                }}
            >
                {activate ? (
                    <button
                        type="button"
                        className="canvas-assistant-media-thumb"
                        aria-label={onReference ? `引用 ${label} · ${attachment.name}` : `预览 ${attachment.name}`}
                        aria-haspopup={onPreview ? "dialog" : undefined}
                        onMouseDown={event => { if (onReference) event.preventDefault(); }}
                        onClick={() => {
                            setPreviewOpen(false);
                            stopPlayback();
                            activate();
                        }}
                    >{thumbnail}</button>
                ) : (
                    <div className="canvas-assistant-media-thumb" role="img" aria-label={`预览 ${attachment.name}`} tabIndex={0}>
                        {thumbnail}
                    </div>
                )}
                {onRemove ? <button type="button" className="canvas-assistant-media-remove" aria-label={`移除 ${attachment.name}`} onClick={onRemove}>
                    <X size={14} aria-hidden="true" />
                </button> : null}
            </div>
        </Popover>
    );
}

export type PendingAssistantUpload = {
    id: string;
    file: File;
    busy: boolean;
    error?: string;
    quoteId?: string;
    skipAssetLibrary?: boolean;
};

function isVisualUploadFile(file: File): boolean {
    const type = file.type.toLowerCase();
    return type.startsWith("image/") || type.startsWith("video/");
}

function PendingVisualUploadTile({
    upload,
    onRemove,
}: {
    upload: PendingAssistantUpload;
    onRemove?: () => void;
}) {
    const isImage = upload.file.type.toLowerCase().startsWith("image/");
    const [blobUrl, setBlobUrl] = useState("");
    useEffect(() => {
        if (!isImage || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
            setBlobUrl("");
            return;
        }
        const url = URL.createObjectURL(upload.file);
        setBlobUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [isImage, upload.file]);

    return (
        <div className="canvas-assistant-media-tile" data-uploading={upload.busy ? "true" : undefined} data-upload-error={upload.error ? "true" : undefined}>
            <div className="canvas-assistant-media-thumb" role="status" aria-label={upload.busy ? `正在上传 ${upload.file.name}` : `${upload.file.name} 上传失败`}>
                {blobUrl ? <img src={blobUrl} alt={upload.file.name} /> : isImage ? <Image size={20} aria-hidden="true" /> : <Film size={20} aria-hidden="true" />}
                {upload.busy ? (
                    <span className="canvas-assistant-media-loading-mask" aria-hidden="true">
                        <Loader2 size={18} className="animate-spin text-white" />
                    </span>
                ) : null}
            </div>
            {onRemove && !upload.busy ? (
                <button type="button" className="canvas-assistant-media-remove" aria-label={`移除 ${upload.file.name}`} onClick={onRemove}>
                    <X size={14} aria-hidden="true" />
                </button>
            ) : null}
        </div>
    );
}

export function CanvasAssistantAttachmentThumbnails({ attachments, pendingUploads, hiddenResourceIds, onReference, onRemove, onRemoveUpload }: {
    attachments: AssistantAttachment[];
    pendingUploads?: readonly PendingAssistantUpload[];
    hiddenResourceIds?: ReadonlySet<string>;
    onReference?: (attachment: AssistantAttachment) => void;
    onRemove?: (index: number) => void;
    onRemoveUpload?: (id: string) => void;
}) {
    const [preview, setPreview] = useState<AssistantAttachment | null>(null);
    const media = attachments.map((attachment, index) => ({ attachment, index }))
        .filter(({ attachment }) => isAssistantVisualAttachment(attachment) && !hiddenResourceIds?.has(attachment.resourceId));
    const visualPending = (pendingUploads || []).filter((item) => !item.quoteId && isVisualUploadFile(item.file));
    if (!media.length && !visualPending.length) return null;
    const occurrences = new Map<string, number>();
    return <>
        <div className="canvas-assistant-media-strip" role="group" aria-label="图片与视频附件">
            {media.map(({ attachment, index }, mediaIndex) => {
                const source = `${attachment.resourceId}:${attachment.mentionId ?? attachment.assetId ?? attachment.nodeId ?? ""}`;
                const occurrence = occurrences.get(source) ?? 0;
                occurrences.set(source, occurrence + 1);
                return <MediaAttachmentTile
                    key={`${source}:${occurrence}`}
                    attachment={attachment}
                    index={mediaIndex + 1}
                    onReference={onReference ? () => onReference(attachment) : undefined}
                    onPreview={!onRemove && attachment.kind === "image" ? () => setPreview(attachment) : undefined}
                    onRemove={onRemove ? () => onRemove(index) : undefined}
                />;
            })}
            {visualPending.map((item) => (
                <PendingVisualUploadTile
                    key={`pending:${item.id}`}
                    upload={item}
                    onRemove={onRemoveUpload ? () => onRemoveUpload(item.id) : undefined}
                />
            ))}
        </div>
        {preview ? <AppModal open title={preview.name} styles={{ title: { overflowWrap: "anywhere" } }} width={720} footer={null} onCancel={() => setPreview(null)}>
            <div className="canvas-assistant-message-preview"><AttachmentPreview attachment={preview} /></div>
        </AppModal> : null}
    </>;
}

export function CanvasAssistantAttachments({ attachments, pendingUploads, hiddenResourceIds, onChange, onReference, onRemove, onRetryUpload, onRemoveUpload }: {
    attachments: AssistantAttachment[];
    pendingUploads?: readonly PendingAssistantUpload[];
    hiddenResourceIds?: ReadonlySet<string>;
    onChange?: (index: number, attachment: AssistantAttachment) => void;
    onRemove?: (index: number) => void;
    onReference?: (attachment: AssistantAttachment) => void;
    onRetryUpload?: (upload: PendingAssistantUpload) => void;
    onRemoveUpload?: (id: string) => void;
}) {
    const cards = attachments.map((attachment, index) => ({ attachment, index }))
        .filter(({ attachment }) => !isAssistantVisualAttachment(attachment) && !hiddenResourceIds?.has(attachment.resourceId));
    const standaloneUploads = (pendingUploads || []).filter((item) => !item.quoteId);
    const nonVisualBusyUploads = standaloneUploads.filter((item) => item.busy && !isVisualUploadFile(item.file));
    const failedUploads = standaloneUploads.filter((item) => !item.busy && Boolean(item.error));
    if (!onRemove && !cards.length && !standaloneUploads.length) return null;
    return <div className="canvas-assistant-attachments">
        {onRemove ? (
            <CanvasAssistantAttachmentThumbnails
                attachments={attachments}
                pendingUploads={standaloneUploads}
                hiddenResourceIds={hiddenResourceIds}
                onReference={onReference}
                onRemove={onRemove}
                onRemoveUpload={onRemoveUpload}
            />
        ) : null}
        {nonVisualBusyUploads.map((item) => (
            <div key={`busy:${item.id}`} className="canvas-assistant-notice" role="status">
                <Loader2 size={13} className="shrink-0 animate-spin opacity-75" aria-hidden="true" />
                <span>{item.file.name} · 正在上传…</span>
            </div>
        ))}
        {failedUploads.map((item) => (
            <div key={`err:${item.id}`} className="canvas-assistant-notice" role="status">
                <span>{item.file.name} · {item.error}</span>
                {onRetryUpload ? <Button size="sm" onClick={() => onRetryUpload(item)}>重试上传</Button> : null}
                {onRemoveUpload ? <Button size="sm" onClick={() => onRemoveUpload(item.id)}>移除</Button> : null}
            </div>
        ))}
        {cards.map(({ attachment, index }) => <div className="canvas-assistant-attachment" key={`${attachment.resourceId}:${index}`}>
            <div className="canvas-assistant-attachment-heading"><span title={attachment.name}>{attachment.name}</span>
                {onRemove ? <Button variant="text" size="sm" aria-label={`移除 ${attachment.name}`} icon={<X size={14} />} onClick={() => onRemove(index)} /> : null}</div>
            <AttachmentPreview attachment={attachment} />
            <AttachmentOptions attachment={attachment} onChange={onChange ? value => onChange(index, value) : undefined} />
        </div>)}
    </div>;
}
