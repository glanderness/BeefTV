import { Tag } from "@/components/ui/base/tag";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import copy from "copy-to-clipboard";
import { ArrowUpRight, Box, Check, CircleAlert, Copy, Download, Maximize2, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { AssetAudioDisc } from "./asset-audio-disc";
import { AssetImageZoom } from "./asset-image-zoom";
import { useRenderableAudioUrl } from "@/hooks/use-renderable-audio-url";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { assetCategoryLabel } from "@/lib/asset-category";
import { mediaFileExtension } from "@/lib/canvas/canvas-media-download";
import { formatImageRatio } from "@/lib/image-display-format";
import { formatBytes } from "@/lib/image-utils";
import type { Asset, AssetKind } from "@/stores/use-asset-store";
import "./asset-media-dialog.css";
import { Button } from "@/components/ui/base/buttons";

export type LibraryAsset = Asset;

export function resolveAssetGenerationPrompt(asset: LibraryAsset | null | undefined): string {
    if (!asset) return "";
    const raw = asset as LibraryAsset & { description?: unknown; contentText?: unknown };
    const body = asset.kind === "text" ? asset.data.content.trim() : "";
    for (const candidate of [asset.metadata?.prompt, raw.description, raw.contentText]) {
        if (typeof candidate !== "string") continue;
        const prompt = candidate.trim();
        if (prompt && prompt !== body) return prompt;
    }
    return "";
}

export function resolveAssetGenerationModel(asset: LibraryAsset | null | undefined): string {
    if (!asset) return "";
    return typeof asset.metadata?.model === "string" ? asset.metadata.model.trim() : "";
}

export function resolveAssetGenerationAspectRatio(asset: LibraryAsset | null | undefined): string {
    if (!asset) return "";
    if (typeof asset.metadata?.aspectRatio === "string" && asset.metadata.aspectRatio.trim()) {
        return asset.metadata.aspectRatio.trim();
    }
    if (typeof asset.metadata?.size === "string" && asset.metadata.size.trim()) {
        return asset.metadata.size.trim();
    }
    return "";
}

export async function copyPromptToClipboard(
    promptText: string,
    message?: { success?: (content: string) => unknown; error?: (content: string) => unknown },
): Promise<boolean> {
    const trimmed = promptText.trim();
    if (!trimmed) return false;
    try {
        await navigator.clipboard.writeText(trimmed);
        message?.success?.("已复制生成提示词");
        return true;
    } catch {
        // Older webviews may only support the selection-based fallback.
    }
    const copied = await copy(trimmed).catch(() => false);
    if (copied) message?.success?.("已复制生成提示词");
    else message?.error?.("当前环境不支持复制，请手动选择复制");
    return copied;
}

function AssetCopyButton({ value, prompt = false }: { value: string; prompt?: boolean }) {
    const [feedback, setFeedback] = useState("");
    useEffect(() => {
        if (!feedback) return;
        const timer = window.setTimeout(() => setFeedback(""), 1600);
        return () => window.clearTimeout(timer);
    }, [feedback]);
    const handleCopy = async () => {
        const ok = await (prompt ? copyPromptToClipboard(value) : copy(value)).catch(() => false);
        setFeedback(ok ? "已复制" : "复制失败");
    };
    const Icon = feedback === "已复制" ? Check : feedback === "复制失败" ? CircleAlert : Copy;
    if (prompt) return (
        <button type="button" className="asset-prompt-copy" title={feedback || "复制提示词"} onClick={handleCopy}>
            <Icon size={14} aria-hidden="true" />
            <span className="sr-only" aria-live="polite">{feedback || "复制提示词"}</span>
        </button>
    );
    return (
        <button type="button" disabled={!value} aria-live="polite" onClick={handleCopy}>
            {feedback || "复制文本"}<Icon size={16} />
        </button>
    );
}

export function AssetGenerationPromptSection({ asset, showTags = true }: { asset: LibraryAsset; showTags?: boolean }) {
    const promptText = resolveAssetGenerationPrompt(asset);
    const model = resolveAssetGenerationModel(asset);
    const aspectRatio = resolveAssetGenerationAspectRatio(asset);
    if (!promptText) return null;

    return (
        <div className="asset-archive-section" data-testid="asset-generation-prompt-section">
            <div className="asset-prompt-heading">
                <div className="flex items-center gap-1">
                    <span className="asset-archive-section-title">生成提示词</span>
                    <AssetCopyButton value={promptText} prompt />
                </div>
                {showTags && model ? <Tag className="m-0">{model}</Tag> : null}
                {showTags && aspectRatio ? <Tag className="m-0">{aspectRatio}</Tag> : null}
            </div>
            <div className="asset-archive-section-body select-text whitespace-pre-wrap break-words rounded-lg border border-black/10 bg-black/[0.02] p-3 text-sm leading-relaxed dark:border-white/10 dark:bg-white/[0.03]">
                {promptText}
            </div>
        </div>
    );
}

function useAssetPlayer<T extends HTMLMediaElement>(onFailure: () => void, fullscreen: boolean) {
    const mediaRef = useRef<T>(null);
    const [playing, setPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(1);
    const [muted, setMuted] = useState(false);
    const togglePlayback = () => {
        const media = mediaRef.current;
        if (!media) return;
        if (!media.paused) {
            media.pause();
            return;
        }
        void media.play().catch((error) => {
            if (error.name !== "AbortError" && mediaRef.current === media) onFailure();
        });
    };
    const events = {
        ref: mediaRef,
        onPlay: () => setPlaying(true),
        onPause: () => setPlaying(false),
        onLoadedMetadata: ({ currentTarget }: React.SyntheticEvent<T>) => {
            setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0);
        },
        onTimeUpdate: ({ currentTarget }: React.SyntheticEvent<T>) => setCurrentTime(currentTarget.currentTime),
        onVolumeChange: ({ currentTarget }: React.SyntheticEvent<T>) => {
            setMuted(currentTarget.muted);
            setVolume(currentTarget.volume);
        },
    };
    const controls = (
        <div className="asset-video-controls" role="group" aria-label={fullscreen ? "视频播放控制" : "音频播放控制"}>
            <button type="button" className="asset-video-control-button" aria-label={playing ? "暂停" : "播放"} onClick={togglePlayback}>
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            </button>
            <span className="asset-video-time">{formatAssetClock(currentTime * 1000) || "0:00"}</span>
            <input
                className="asset-video-seek"
                type="range"
                min={0}
                max={Math.max(duration, 0.1)}
                step={0.1}
                value={Math.min(currentTime, duration || 0)}
                aria-label="播放进度"
                onChange={(event) => {
                    const time = Number(event.currentTarget.value);
                    if (mediaRef.current) mediaRef.current.currentTime = time;
                    setCurrentTime(time);
                }}
            />
            <span className="asset-video-time">{formatAssetClock(duration * 1000) || "0:00"}</span>
            <div className="asset-video-volume">
                <button type="button" className="asset-video-control-button" aria-label={muted || volume === 0 ? "开启声音" : "静音"} onClick={() => {
                    const media = mediaRef.current;
                    if (!media) return;
                    if (media.volume === 0) {
                        media.volume = 1;
                        media.muted = false;
                    } else media.muted = !media.muted;
                    setMuted(media.muted);
                }}>
                    {muted || volume === 0 ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                </button>
                <input
                    className="asset-video-volume-slider"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={volume}
                    aria-label="音量"
                    onChange={(event) => {
                        const nextVolume = Number(event.currentTarget.value);
                        if (mediaRef.current) {
                            mediaRef.current.volume = nextVolume;
                            mediaRef.current.muted = nextVolume === 0;
                        }
                        setVolume(nextVolume);
                        setMuted(nextVolume === 0);
                    }}
                />
            </div>
            {fullscreen && <button type="button" className="asset-video-control-button" aria-label="全屏" onClick={() => void mediaRef.current?.requestFullscreen?.()}>
                <Maximize2 aria-hidden="true" />
            </button>}
        </div>
    );
    return { controls, events, togglePlayback };
}

function AssetAudioPreview({ asset }: { asset: Extract<LibraryAsset, { kind: "audio" }> }) {
    const playback = useRenderableAudioUrl(asset.data.storageKey, asset.data.url);
    if (playback.failed) return (
        <div className="grid justify-items-center gap-3 text-sm" role="alert">
            <span>音频加载失败</span>
            <Button size="sm" aria-label="重试" onClick={playback.retry}>重试</Button>
        </div>
    );
    if (!playback.url) return <span>{playback.loading ? "正在加载音频…" : "原始音频暂不可用"}</span>;
    return <AssetAudioPlayer key={playback.url} src={playback.url} title={asset.title} onError={playback.handleMediaError} />;
}

function AssetAudioPlayer({ src, title, onError }: { src: string; title: string; onError: () => void }) {
    const { controls, events } = useAssetPlayer<HTMLAudioElement>(onError, false);
    return (
        <div className="asset-audio-player">
            <audio {...events} src={src} preload="metadata" aria-label={title} onError={onError} />
            <AssetAudioDisc />
            {controls}
        </div>
    );
}

export function AssetVideoPreview({ storageKey, url, title, className }: { storageKey?: string; url: string; title: string; className: string }) {
    const playback = useResourceVideoPlayback(storageKey || "", url);
    const source = playback.url;
    const error = Boolean(playback.error);
    const { controls, events, togglePlayback } = useAssetPlayer<HTMLVideoElement>(playback.fail, true);
    return (
        <div className="asset-video-player">
            {source ? (
                <>
                    <video
                        {...events}
                        src={source}
                        playsInline
                        preload="metadata"
                        aria-label={title}
                        className={className}
                        {...playback.videoFallbackProps}
                        onClick={togglePlayback}
                        onLoadedMetadata={(event) => {
                            if (!playback.rejectUndecodableVideo(event.currentTarget)) events.onLoadedMetadata(event);
                        }}
                    />
                    {controls}
                </>
            ) : null}
            {!source && !error ? <span className="text-sm text-white/65">正在加载视频…</span> : null}
            {error ? (
                <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 bg-black px-4 text-center text-sm text-white/80">
                    <span>视频加载失败，请检查资源服务后重试。</span>
                    <Button size="sm" onClick={playback.retry}>重试</Button>
                </div>
            ) : null}
        </div>
    );
}

export function AssetDrawer({
    asset,
    onClose,
    onCreate,
    onDownload,
}: {
    asset: LibraryAsset | null;
    onClose: () => void;
    onCreate?: (asset: LibraryAsset) => void;
    onDownload: (asset: LibraryAsset) => void;
}) {
    const drawerAsset = asset?.kind === "model" ? asset : null;
    const facts = drawerAsset ? assetArchiveFacts(drawerAsset) : [];
    const model = resolveAssetGenerationModel(drawerAsset);
    const aspectRatio = resolveAssetGenerationAspectRatio(drawerAsset);
    return (
        <>
            <AssetMediaDialog asset={asset} onClose={onClose} onDownload={onDownload}>
                {asset && onCreate && <button type="button" onClick={() => onCreate(asset)}>去创作<ArrowUpRight size={16} /></button>}
            </AssetMediaDialog>
            <AppDrawer className="library-drawer asset-detail-drawer" title={null} closable={false} open={Boolean(drawerAsset)} size="large" onClose={onClose}>
                {drawerAsset ? (
                    <div className="space-y-4">
                        <div className="asset-archive-header">
                            <h2 className="asset-archive-title min-w-0">{drawerAsset.title}</h2>
                            <Button variant="text" className="asset-detail-close" icon={<X className="size-4" />} aria-label="关闭资产详情" onClick={onClose} />
                        </div>
                        <div className="asset-archive-preview">
                            <div className="asset-archive-preview-model">
                                <Box />
                                <span>{drawerAsset.data.fileName} · {formatBytes(drawerAsset.data.bytes)}</span>
                            </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {drawerAsset.arkAssetId ? (
                                <Tag className="m-0" color="geekblue" title="火山方舟素材 ID，生成视频时可直接 asset:// 引用">
                                    方舟 {drawerAsset.arkAssetId}
                                </Tag>
                            ) : null}
                            {model ? <Tag className="m-0">{model}</Tag> : null}
                            {aspectRatio ? <Tag className="m-0">{aspectRatio}</Tag> : null}
                        </div>
                        <div className="asset-archive-facts">
                            {facts.map((fact) => (
                                <div key={fact.label} className="asset-archive-fact">
                                    <span className="asset-archive-fact-label">{fact.label}</span>
                                    <span className="asset-archive-fact-value" title={fact.value}>
                                        {fact.value}
                                    </span>
                                </div>
                            ))}
                        </div>
                        <AssetGenerationPromptSection asset={drawerAsset} />
                        {drawerAsset.note ? (
                            <div className="asset-archive-section">
                                <span className="asset-archive-section-title">备注</span>
                                <p className="asset-archive-section-body">{drawerAsset.note}</p>
                            </div>
                        ) : null}
                        <div className="asset-archive-actions">
                            <Button className="asset-detail-download" icon={<Download className="size-4" />} onClick={() => onDownload(drawerAsset)}>
                                {assetDownloadLabel(drawerAsset)}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </AppDrawer>
        </>
    );
}

export function assetArchiveFacts(asset: LibraryAsset, preview?: { size?: { width: number; height: number }; durationMs?: number }) {
    const facts: Array<{ label: string; value: string; detail?: { label: string; value: string } }> = [
        ...(!preview ? [{ label: "类型", value: assetKindLabel(asset.kind) }] : []),
        { label: "分类", value: assetCategoryLabel(asset.category) },
    ];
    if (asset.kind === "text") {
        facts.push({ label: "格式", value: "纯文本" });
    } else if (asset.kind !== "entity" && asset.kind !== "model") {
        const source = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
        const ext = mediaFileExtension(asset.data.mimeType, source);
        const mime = asset.data.mimeType?.split(";")[0];
        const bytes = formatBytes(asset.data.bytes);
        facts.push({
            label: "格式",
            value: ext?.toUpperCase() || (mime && mime !== "application/octet-stream" ? mime : "未知"),
            detail: preview && bytes ? { label: "文件大小", value: bytes } : undefined,
        });
    }
    if (asset.kind === "image" || asset.kind === "video") {
        const { width, height } = preview?.size ?? asset.data;
        // The decoded media may differ from the requested generation ratio.
        const aspect = width > 0 && height > 0
            ? formatImageRatio(undefined, width, height)
            : formatImageRatio(resolveAssetGenerationAspectRatio(asset));
        facts.push({
            label: "尺寸",
            value: assetSizeLabel(width, height),
            detail: /^\d+(?:\.\d+)?:\d+$/.test(aspect) ? { label: "画面比例", value: aspect } : undefined,
        });
    }
    if (asset.kind === "video" || asset.kind === "audio") {
        facts.push({ label: "时长", value: formatAssetClock(preview?.durationMs ?? asset.data.durationMs) || "未知" });
    }
    if (!preview && asset.kind !== "text" && asset.kind !== "entity") {
        facts.push({ label: "大小", value: formatBytes(asset.data.bytes) });
        if (asset.kind === "model") facts.push({ label: "格式", value: asset.data.mimeType });
    }
    facts.push({ label: "来源", value: asset.source || "未标注" });
    facts.push({ label: "创建", value: formatAssetDateTime(asset.createdAt) });
    return facts;
}

function assetSizeLabel(width: number, height: number) {
    return width > 0 && height > 0 ? `${width} × ${height}` : "未知";
}

function assetKindLabel(kind: AssetKind) {
    return kind === "entity" ? "主体卡" : kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "音频" : kind === "model" ? "模型" : "文本";
}

function assetDownloadLabel(asset: LibraryAsset) {
    if (asset.kind === "video") return "下载视频";
    if (asset.kind === "audio") return "下载音频";
    if (asset.kind === "model") return "下载模型";
    return "下载图片";
}

export function formatAssetClock(durationMs?: number) {
    if (!durationMs || durationMs < 1000) return null;
    const total = Math.round(durationMs / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatAssetDateTime(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "-";
    return date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

type DetailAsset = Extract<LibraryAsset, { kind: "image" | "video" | "audio" | "text" }>;

export function AssetMediaDialog({ asset, onClose, onDownload, children }: {
    asset: LibraryAsset | null;
    onClose: () => void;
    onDownload: (asset: LibraryAsset) => void;
    children?: ReactNode;
}) {
    const media = asset && asset.kind !== "entity" && asset.kind !== "model" ? asset : null;
    return (
        <AppModal flush open={Boolean(media)} transitionName="ant-fade" width="fit-content" footer={null} closable={false}
            className="asset-media-dialog" aria-label={media?.title || "资产详情"} onCancel={onClose}>
            {media && (
                <MediaDetail key={media.id} asset={media} onClose={onClose}>
                    {media.kind === "text" ? (
                        <AssetCopyButton value={media.data.content} />
                    ) : (
                        <button type="button" onClick={() => onDownload(media)}>{assetDownloadLabel(media)}<Download size={16} /></button>
                    )}
                    {children}
                </MediaDetail>
            )}
        </AppModal>
    );
}

function MediaDetail({ asset, onClose, children }: { asset: DetailAsset; onClose: () => void; children: ReactNode }) {
    const [size, setSize] = useState(() => asset.kind === "image" || asset.kind === "video"
        ? { width: asset.data.width, height: asset.data.height }
        : undefined);
    const [durationMs, setDurationMs] = useState<number>();
    const ratio = size && size.width > 0 && size.height > 0 ? size.width / size.height : 1;
    const model = resolveAssetGenerationModel(asset);
    const task = asset.metadata?.taskId;
    const effect = asset.metadata?.generationEffectKey;
    const identifiers = [
        ["任务 ID", task], ["生成标识", effect], ["方舟素材 ID", asset.arkAssetId],
    ].filter((entry): entry is [string, string] => typeof entry[1] === "string" && Boolean(entry[1]));
    const facts = assetArchiveFacts(asset, { size, durationMs });
    return (
        <div className="asset-media-shell" data-kind={asset.kind} style={{ "--media-ratio": ratio } as CSSProperties}>
            <div className="asset-archive-preview" onLoadCapture={({ target }) => {
                if (target instanceof HTMLImageElement && target.naturalWidth) setSize({ width: target.naturalWidth, height: target.naturalHeight });
            }} onLoadedMetadataCapture={({ target }) => {
                if (target instanceof HTMLMediaElement && Number.isFinite(target.duration) && target.duration > 0) setDurationMs(target.duration * 1000);
                if (target instanceof HTMLVideoElement && target.videoWidth) setSize({ width: target.videoWidth, height: target.videoHeight });
            }}>
                {asset.kind === "text" && (
                    <div className="asset-text-reader" tabIndex={0} role="region" aria-label="文本内容">
                        <p>{asset.data.content || "暂无文本内容"}</p>
                    </div>
                )}
                {asset.kind === "audio" && <AssetAudioPreview asset={asset} />}
                {asset.kind === "image" && <AssetImageZoom asset={asset} />}
                {asset.kind === "video" && (asset.data.storageKey || asset.data.url ? (
                    <AssetVideoPreview storageKey={asset.data.storageKey} url={asset.data.url} title={asset.title} className="asset-archive-preview-media" />
                ) : <span>原始视频暂不可用</span>)}
            </div>
            <div className="asset-media-panel">
                <header>
                    <h2 title={asset.title}>{asset.title}</h2>
                    <button type="button" aria-label="关闭资产详情" onClick={onClose}><X size={17} /></button>
                </header>
                <div className="asset-media-info">
                    <dl>
                        {facts.map(({ label, value, detail }) => (
                            <div key={label}>
                                <dt>{label}</dt>
                                <dd className={detail ? "asset-media-pair" : undefined}>
                                    <span>{value}</span>
                                    {detail && <span title={detail.label}>
                                        <span className="sr-only">{detail.label} </span>{detail.value}
                                    </span>}
                                </dd>
                            </div>
                        ))}
                        {model && <div><dt>模型</dt><dd>{model}</dd></div>}
                    </dl>
                    <AssetGenerationPromptSection asset={asset} showTags={false} />
                    {asset.note && <div className="asset-media-note"><span>备注</span><p>{asset.note}</p></div>}
                    {identifiers.length > 0 && <details>
                        <summary>更多信息</summary>
                        <dl>{identifiers.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
                    </details>}
                </div>
                <footer>{children}</footer>
            </div>
        </div>
    );
}
