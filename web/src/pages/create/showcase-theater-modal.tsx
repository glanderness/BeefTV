import { Button } from "antd";
import { ChevronLeft, ChevronRight, Sparkles, Upload, Volume2, VolumeX, X } from "lucide-react";
import { type ChangeEvent, type DragEvent, useEffect, useId, useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import type { CreateShowcaseCase, ShowcaseReplacementHint } from "./create-showcase-cases";

type Props = {
    open: boolean;
    item: CreateShowcaseCase | null;
    canPrev?: boolean;
    canNext?: boolean;
    onPrev?: () => void;
    onNext?: () => void;
    onClose: () => void;
    onTrySameStyle: (options: {
        item: CreateShowcaseCase;
        hint: ShowcaseReplacementHint | null;
        file: File | null;
    }) => void;
    onFillComposer: (options: {
        item: CreateShowcaseCase;
        hint: ShowcaseReplacementHint | null;
    }) => void;
};

export function ShowcaseTheaterContent({
    item,
    canPrev = false,
    canNext = false,
    onPrev,
    onNext,
    onClose,
    onTrySameStyle,
    onFillComposer,
}: Omit<Props, "open">) {
    const fileInputId = useId();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [selectedHintId, setSelectedHintId] = useState<string | null>(null);
    const [attachedFile, setAttachedFile] = useState<File | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const [muted, setMuted] = useState(false);
    const [viewMode, setViewMode] = useState<"result" | "reference">("result");

    useEffect(() => {
        setSelectedHintId(null);
        setAttachedFile(null);
        setViewMode("result");
        setMuted(false);
    }, [item?.id]);

    useEffect(() => {
        if (!item) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "ArrowLeft" && canPrev) {
                event.preventDefault();
                onPrev?.();
            } else if (event.key === "ArrowRight" && canNext) {
                event.preventDefault();
                onNext?.();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [canNext, canPrev, item, onNext, onPrev]);

    if (!item) return null;

    const selectedHint = item.replacementHints.find((hint) => hint.id === selectedHintId) ?? null;
    const hasReference = Boolean(item.referenceVideoUrl);
    const activeVideoUrl = viewMode === "reference" && item.referenceVideoUrl
        ? item.referenceVideoUrl
        : item.previewVideoUrl;
    const uploadHintLabel = item.slotLabel || (item.slotMediaKind === "video" ? "待处理视频" : "主角或商品参考图");

    const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
        const picked = event.target.files?.[0] ?? null;
        if (picked) setAttachedFile(picked);
        event.target.value = "";
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        const dropped = event.dataTransfer.files?.[0] ?? null;
        if (dropped) setAttachedFile(dropped);
    };

    return (
        <div className="showcase-theater-shell" data-testid="showcase-theater-modal">
            <div className="showcase-theater-stage">
                <video
                    key={activeVideoUrl}
                    className="showcase-theater-video"
                    src={activeVideoUrl}
                    poster={item.posterUrl}
                    autoPlay
                    loop
                    muted={muted}
                    controls
                    playsInline
                />
                <div className="showcase-theater-stage-top">
                    {hasReference ? (
                        <div className="showcase-theater-mode-switch" role="group" aria-label="样片对照切换">
                            <button
                                type="button"
                                className="showcase-theater-mode-btn"
                                aria-pressed={viewMode === "result"}
                                onClick={() => setViewMode("result")}
                            >
                                成片效果
                            </button>
                            <button
                                type="button"
                                className="showcase-theater-mode-btn"
                                aria-pressed={viewMode === "reference"}
                                onClick={() => setViewMode("reference")}
                            >
                                原片参考
                            </button>
                        </div>
                    ) : <span />}
                    <button
                        type="button"
                        className="showcase-theater-sound-btn"
                        aria-label={muted ? "开启声音" : "静音"}
                        onClick={() => setMuted((prev) => !prev)}
                    >
                        {muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
                        <span>{muted ? "已静音" : "有声播放"}</span>
                    </button>
                </div>
                {canPrev ? (
                    <button type="button" className="showcase-theater-nav is-prev" aria-label="上一个样片" onClick={onPrev}>
                        <ChevronLeft size={18} aria-hidden="true" />
                    </button>
                ) : null}
                {canNext ? (
                    <button type="button" className="showcase-theater-nav is-next" aria-label="下一个样片" onClick={onNext}>
                        <ChevronRight size={18} aria-hidden="true" />
                    </button>
                ) : null}
            </div>

            <div className="showcase-theater-panel">
                <div className="showcase-theater-panel-head">
                    <div className="showcase-theater-meta-line">
                        <span>{item.category}</span>
                        <span>·</span>
                        <span>{item.aspect}</span>
                        <span>·</span>
                        <span>{item.durationLabel}</span>
                        <span>·</span>
                        <span>{item.defaultVideoModel}</span>
                    </div>
                    <button type="button" className="showcase-theater-close" aria-label="关闭样片预览" onClick={onClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>

                <div className="showcase-theater-panel-scroll">
                    <h2 className="showcase-theater-title">{item.title}</h2>
                    {item.subtitle ? <p className="showcase-theater-desc">{item.subtitle}</p> : null}

                    {item.replacementHints.length > 0 ? (
                        <div className="showcase-theater-section">
                            <div className="showcase-theater-label">直接选一种替换方向</div>
                            <div className="showcase-theater-chips" role="group" aria-label="替换方向">
                                {item.replacementHints.map((hint) => {
                                    const pressed = selectedHintId === hint.id;
                                    return (
                                        <button
                                            key={hint.id}
                                            type="button"
                                            className="showcase-theater-chip"
                                            aria-pressed={pressed}
                                            onClick={() => setSelectedHintId((cur) => (cur === hint.id ? null : hint.id))}
                                        >
                                            {hint.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ) : null}

                    {item.slotMediaKind !== "none" ? (
                        <div className="showcase-theater-section">
                            <div className="showcase-theater-label">换上你的{uploadHintLabel}（可选）</div>
                            <div
                                className="showcase-theater-dropzone"
                                data-drag-over={dragOver ? "true" : undefined}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    setDragOver(true);
                                }}
                                onDragLeave={() => setDragOver(false)}
                                onDrop={handleDrop}
                            >
                                <input
                                    ref={fileInputRef}
                                    id={fileInputId}
                                    type="file"
                                    accept={item.slotMediaKind === "video" ? "video/*,image/*" : "image/*,video/*"}
                                    className="sr-only"
                                    onChange={handleFileChange}
                                />
                                {attachedFile ? (
                                    <div className="showcase-theater-file-row">
                                        <span className="showcase-theater-file-name" title={attachedFile.name}>
                                            {attachedFile.name}
                                        </span>
                                        <button
                                            type="button"
                                            className="showcase-theater-file-clear"
                                            aria-label="移除所选文件"
                                            onClick={() => setAttachedFile(null)}
                                        >
                                            <X size={13} aria-hidden="true" />
                                        </button>
                                    </div>
                                ) : (
                                    <label htmlFor={fileInputId} className="showcase-theater-upload-trigger">
                                        <Upload size={15} aria-hidden="true" />
                                        <span>点击选择或拖入本地素材，点下方「试拍同款」自动带入</span>
                                    </label>
                                )}
                            </div>
                        </div>
                    ) : null}
                </div>

                <div className="showcase-theater-actions">
                    <Button
                        type="primary"
                        size="large"
                        icon={<Sparkles size={15} aria-hidden="true" />}
                        onClick={() => onTrySameStyle({ item, hint: selectedHint, file: attachedFile })}
                    >
                        试拍同款
                    </Button>
                    <Button
                        size="large"
                        onClick={() => onFillComposer({ item, hint: selectedHint })}
                    >
                        填入对话台微调
                    </Button>
                </div>
            </div>
        </div>
    );
}

export function ShowcaseTheaterModal({
    open,
    ...rest
}: Props) {
    return (
        <AppModal
            open={open}
            flush
            title={null}
            footer={null}
            closable={false}
            width={920}
            className="showcase-theater-modal"
            onCancel={rest.onClose}
        >
            <ShowcaseTheaterContent {...rest} />
        </AppModal>
    );
}
