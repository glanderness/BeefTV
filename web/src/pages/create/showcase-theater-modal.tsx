import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { ChevronLeft, ChevronRight, FolderDown, Sparkles, Upload, Volume2, VolumeX, X } from "lucide-react";
import { type ChangeEvent, type DragEvent, useEffect, useId, useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { useI18n } from "@/i18n";
import "./showcase-theater-modal.css";
import {
    formatShowcaseModelLabel,
    getShowcaseModeBadge,
    localizeShowcaseCase,
    type CreateShowcaseCase,
    type ShowcaseCategory,
    type ShowcaseReplacementHint,
} from "./create-showcase-cases";
import { Button } from "@/components/ui/base/buttons";

const SHOWCASE_CATEGORY_EN_LABEL: Record<ShowcaseCategory, string> = {
    全部: "All",
    模型直出: "Direct Gen",
    爆款复刻: "Viral Remix",
    漫剧短剧: "Short Drama",
    电商带货: "Commerce UGC",
    口播剪辑: "Talking Head",
};

type ShowcaseModalActionPayload = {
    item: CreateShowcaseCase;
    hint: ShowcaseReplacementHint | null;
    file: File | null;
    files?: File[];
};

type Props = {
    open: boolean;
    item: CreateShowcaseCase | null;
    canPrev?: boolean;
    canNext?: boolean;
    onPrev?: () => void;
    onNext?: () => void;
    onClose: () => void;
    onTrySameStyle: (options: ShowcaseModalActionPayload) => void;
    onFillComposer: (options: ShowcaseModalActionPayload) => void;
    onImportTemplateBundle?: (item: CreateShowcaseCase) => void | Promise<void>;
    importingTemplateBundle?: boolean;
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
    onImportTemplateBundle,
    importingTemplateBundle = false,
}: Omit<Props, "open">) {
    const { isEn, l } = useI18n();
    const fileInputId = useId();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [selectedHintId, setSelectedHintId] = useState<string | null>(null);
    const [attachedFiles, setAttachedFiles] = useState<File[]>([]);
    const [dragOver, setDragOver] = useState(false);
    const [muted, setMuted] = useState(false);
    const [viewMode, setViewMode] = useState<"result" | "reference">("result");

    const stageRef = useWorkspaceSwitchFade(item?.id + ":" + viewMode);

    useEffect(() => {
        setDragOver(false);
        setSelectedHintId(null);
        setAttachedFiles([]);
        setViewMode("result");
        setMuted(false);
    }, [item?.id]);

    useEffect(() => {
        if (!item) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (importingTemplateBundle) return;
            if (event.target instanceof HTMLVideoElement) return;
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
    }, [canNext, canPrev, importingTemplateBundle, item, onNext, onPrev]);

    if (!item) return null;

    const displayItem = localizeShowcaseCase(item, isEn);
    const selectedHint = item.replacementHints.find((hint) => hint.id === selectedHintId) ?? null;
    const hasDistinctReference = Boolean(item.referenceVideoUrl && item.referenceVideoUrl !== item.previewVideoUrl);
    const activeVideoUrl = viewMode === "reference" && hasDistinctReference && item.referenceVideoUrl
        ? item.referenceVideoUrl
        : item.previewVideoUrl;
    const isMultiMedia = item.slotMediaKind === "image_or_audio";
    const uploadAccept = item.slotMediaKind === "video"
        ? "video/*"
        : item.slotMediaKind === "audio"
            ? "audio/*"
            : item.slotMediaKind === "image_or_audio"
                ? "image/*,audio/*"
                : "image/*,video/*";
    const uploadHintLabel = displayItem.slotLabel || (item.slotMediaKind === "video" ? l("待处理视频", "source video") : l("主角或商品参考图", "character or product reference"));
    const hasAudioTrack = item.hasAudio !== false;
    const hasTemplateBundle = Boolean(item.templateBundleUrl);
    const canOpenInCanvas = Boolean(onImportTemplateBundle);
    const modeLabel = getShowcaseModeBadge(item, isEn);
    const categoryLabel = isEn ? (SHOWCASE_CATEGORY_EN_LABEL[item.category] ?? item.category) : item.category;
    const modelTags = (item.featuredModels?.length ? item.featuredModels : [item.defaultVideoModel])
        .map((modelId) => formatShowcaseModelLabel(modelId, isEn))
        .filter(Boolean);

    const mergePickedFiles = (picked: FileList | null) => {
        if (!picked || picked.length === 0) return;
        const incoming = Array.from(picked);
        if (!isMultiMedia) {
            setAttachedFiles([incoming[0]!]);
            return;
        }
        setAttachedFiles((prev) => {
            const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
            const merged = [...prev];
            for (const file of incoming) {
                const key = `${file.name}:${file.size}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    merged.push(file);
                }
            }
            return merged.slice(0, 4);
        });
    };

    const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
        mergePickedFiles(event.target.files);
        event.target.value = "";
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        mergePickedFiles(event.dataTransfer.files);
    };

    const buildPayload = (): ShowcaseModalActionPayload => ({
        item,
        hint: selectedHint,
        file: attachedFiles[0] ?? null,
        files: attachedFiles,
    });

    return (
        <div className="showcase-theater-shell" data-testid="showcase-theater-modal">
            <div ref={stageRef} className="showcase-theater-stage">
                <video
                    key={activeVideoUrl}
                    className="showcase-theater-video"
                    src={activeVideoUrl}
                    poster={item.posterUrl}
                    autoPlay
                    loop
                    muted={hasAudioTrack ? muted : true}
                    controls
                    playsInline
                />
                <div className="showcase-theater-stage-top">
                    {hasDistinctReference ? (
                        <div className="showcase-theater-mode-switch" role="group" aria-label={l("样片对照切换", "Compare result and reference")}>
                            <button
                                type="button"
                                className="showcase-theater-mode-btn"
                                aria-pressed={viewMode === "result"}
                                onClick={() => setViewMode("result")}
                            >
                                {l("成片效果", "Final Cut")}
                            </button>
                            <button
                                type="button"
                                className="showcase-theater-mode-btn"
                                aria-pressed={viewMode === "reference"}
                                onClick={() => setViewMode("reference")}
                            >
                                {l("原片参考", "Reference")}
                            </button>
                        </div>
                    ) : <span />}
                    {hasAudioTrack ? (
                        <button
                            type="button"
                            className="showcase-theater-sound-btn"
                            aria-label={muted ? l("开启声音", "Unmute") : l("静音", "Mute")}
                            onClick={() => setMuted((prev) => !prev)}
                        >
                            {muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
                            <span>{muted ? l("已静音", "Muted") : l("有声播放", "Sound On")}</span>
                        </button>
                    ) : (
                        <span className="showcase-theater-silent-tag">
                            <VolumeX size={13} aria-hidden="true" />
                            <span>{l("画面预览", "Visual Preview")}</span>
                        </span>
                    )}
                </div>
                {canPrev && !importingTemplateBundle ? (
                    <button type="button" className="showcase-theater-nav is-prev" aria-label={l("上一个样片", "Previous showcase")} onClick={onPrev}>
                        <ChevronLeft size={18} aria-hidden="true" />
                    </button>
                ) : null}
                {canNext && !importingTemplateBundle ? (
                    <button type="button" className="showcase-theater-nav is-next" aria-label={l("下一个样片", "Next showcase")} onClick={onNext}>
                        <ChevronRight size={18} aria-hidden="true" />
                    </button>
                ) : null}
            </div>

            <div className="showcase-theater-panel">
                <div className="showcase-theater-panel-head">
                    <div className="showcase-theater-meta-line">
                        <span>{categoryLabel}</span>
                        <span>·</span>
                        <span>{item.aspect}</span>
                        <span>·</span>
                        <span>{item.durationLabel}</span>
                    </div>
                    <button type="button" className="showcase-theater-close" aria-label={l("关闭样片预览", "Close preview")} onClick={onClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>

                <div key={item.id} className="showcase-theater-panel-scroll">
                    <div className="showcase-theater-tags">
                        <span className="showcase-theater-tag is-mode">{modeLabel}</span>
                        {hasTemplateBundle ? (
                            <span className="showcase-theater-tag is-template">{l("含同款画布", "Canvas Bundle")}</span>
                        ) : null}
                        {modelTags.map((label) => (
                            <span key={label} className="showcase-theater-tag">{label}</span>
                        ))}
                    </div>

                    <h2 className="showcase-theater-title">{displayItem.title}</h2>
                    {displayItem.subtitle ? <p className="showcase-theater-desc">{displayItem.subtitle}</p> : null}

                    {displayItem.workflowSummary ? (
                        <div className="showcase-theater-flow-box">
                            <span className="showcase-theater-flow-label">{l("点开后会怎么做", "How this workflow runs")}</span>
                            <p className="showcase-theater-flow-text">{displayItem.workflowSummary}</p>
                        </div>
                    ) : null}

                    {displayItem.replacementHints.length > 0 ? (
                        <div className="showcase-theater-section">
                            <div className="showcase-theater-label">
                                {item.mode === "prompt_direct" ? l("选一个灵感直接开拍", "Pick a starter idea") : l("直接选一种制作方向", "Pick a creative direction")}
                            </div>
                            <div className="showcase-theater-chips" role="group" aria-label={l("制作方向", "Creative direction")}>
                                {displayItem.replacementHints.map((hint) => {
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
                            <div className="showcase-theater-label">{l(`上传你的${uploadHintLabel}`, `Upload ${uploadHintLabel}`)}</div>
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
                                    accept={uploadAccept}
                                    multiple={isMultiMedia}
                                    className="sr-only"
                                    onChange={handleFileChange}
                                />
                                {attachedFiles.length > 0 ? (
                                    <div className="showcase-theater-file-list">
                                        {attachedFiles.map((file, idx) => (
                                            <div key={`${file.name}:${file.size}:${idx}`} className="showcase-theater-file-row">
                                                <span className="showcase-theater-file-name" title={file.name}>
                                                    {file.name}
                                                </span>
                                                <button
                                                    type="button"
                                                    className="showcase-theater-file-clear"
                                                    aria-label={l(`移除所选文件 ${file.name}`, `Remove selected file ${file.name}`)}
                                                    onClick={() => setAttachedFiles((cur) => cur.filter((_, i) => i !== idx))}
                                                >
                                                    <X size={13} aria-hidden="true" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <label htmlFor={fileInputId} className="showcase-theater-upload-trigger">
                                        <Upload size={15} aria-hidden="true" />
                                        <span>
                                            {isMultiMedia
                                                ? l("可选图片或参考音频（支持多选），点下方「试拍同款」自动带入", "Optional image or audio reference — attached automatically when you try this style")
                                                : l("点击选择或拖入本地素材，点下方「试拍同款」自动带入", "Click or drop local media — attached automatically when you try this style")}
                                        </span>
                                    </label>
                                )}
                            </div>
                        </div>
                    ) : null}
                </div>

                <div className="showcase-theater-actions">
                    <Button
                        variant="primary"
                        size="lg"
                        disabled={importingTemplateBundle}
                        icon={<Sparkles size={15} aria-hidden="true" />}
                        onClick={() => onTrySameStyle(buildPayload())}
                    >
                        {item.mode === "prompt_direct" ? l("立即直出试拍", "Generate Now") : l("试拍同款", "Try This Style")}
                    </Button>
                    <Button
                        size="lg"
                        disabled={importingTemplateBundle}
                        onClick={() => onFillComposer(buildPayload())}
                    >
                        {l("填入对话台微调", "Edit in Composer")}
                    </Button>
                    {canOpenInCanvas ? (
                        <Button
                            size="lg"
                            className="showcase-theater-import-btn"
                            loading={importingTemplateBundle}
                            icon={<FolderDown size={15} aria-hidden="true" />}
                            title={hasTemplateBundle
                                ? l("下载并导入完整示例画布到工作区，直接查看节点与提示词", "Import the full example canvas to inspect nodes and prompts")
                                : l("在画布打开可折叠玩法区域，直接修改节点提示词/模型或一键运行", "Open this workflow directly on the canvas")}
                            onClick={() => void onImportTemplateBundle?.(item)}
                        >
                            {importingTemplateBundle
                                ? l("正在打开画布…", "Opening canvas…")
                                : hasTemplateBundle
                                    ? l("导入同款完整画布", "Import Full Canvas")
                                    : l("在画布打开玩法区域", "Open in Canvas")}
                        </Button>
                    ) : null}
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
