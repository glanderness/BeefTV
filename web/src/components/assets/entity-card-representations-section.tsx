import { Button, Popover } from "antd";
import { ChevronLeft, ChevronRight, Image as ImageIcon, MapPin, Package, PanelsTopLeft, Star, Upload, UserRound, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { ENTITY_CATEGORY_META, MAX_ENTITY_REPRESENTATIONS } from "@/lib/entity-card";
import { resourceFileUrl } from "@/services/api/resources";
import type { EntityCategory, EntityRepresentation, ImageAsset } from "@/stores/asset-types";
import type { CanvasNodeData } from "@/types/canvas";

export function EntityCategoryGlyph({ category, className = "size-4" }: { category: EntityCategory; className?: string }) {
    if (category === "environment") return <MapPin className={className} />;
    if (category === "prop") return <Package className={className} />;
    return <UserRound className={className} />;
}

type Props = {
    category: EntityCategory;
    title: string;
    representations: EntityRepresentation[];
    activeRep: EntityRepresentation | null;
    uploadingImages: boolean;
    onDropFiles: (files: File[]) => void;
    remainingSlots: number;
    imageUploadInputRef: RefObject<HTMLInputElement | null>;
    libraryImageAssets: ImageAsset[];
    canvasImageNodes: CanvasNodeData[];
    onSelectRep: (id: string) => void;
    onChangeLabel: (label: string) => void;
    onSetPrimary: (id: string) => void;
    onMoveRep: (id: string, targetId: string) => void;
    onRemoveRep: (id: string) => void;
    onPickLibraryImage: (img: ImageAsset) => Promise<void> | void;
    onPickCanvasImage: (node: CanvasNodeData) => Promise<void> | void;
    readOnly?: boolean;
};

export function EntityCardRepresentationsSection({
    category,
    title,
    representations,
    activeRep,
    uploadingImages,
    onDropFiles,
    remainingSlots,
    imageUploadInputRef,
    libraryImageAssets,
    canvasImageNodes,
    onSelectRep,
    onChangeLabel,
    onSetPrimary,
    onMoveRep,
    onRemoveRep,
    onPickLibraryImage,
    onPickCanvasImage,
    readOnly = false,
}: Props) {
    const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
    const [canvasPickerOpen, setCanvasPickerOpen] = useState(false);
    const meta = ENTITY_CATEGORY_META[category];

    const [dragging, setDragging] = useState(false);
    const draggedId = useRef<string | null>(null);
    const selectedThumb = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const thumb = selectedThumb.current;
        const strip = thumb?.parentElement;
        if (!thumb || !strip) return;
        const offset = thumb.getBoundingClientRect().left - strip.getBoundingClientRect().left;
        if (offset < 3) strip.scrollLeft += offset - 3;
        else if (offset + thumb.offsetWidth + 3 > strip.clientWidth) {
            strip.scrollLeft += offset + thumb.offsetWidth + 3 - strip.clientWidth;
        }
    }, [activeRep?.id, representations.length]);
    const activeIndex = representations.findIndex(rep => rep.id === activeRep?.id);
    const canNavigate = activeIndex >= 0 && representations.length > 1;
    const stepPreview = (step: -1 | 1) => {
        const index = (activeIndex + step + representations.length) % representations.length;
        onSelectRep(representations[index].id);
    };
    const canAdd = !readOnly && !uploadingImages && remainingSlots > 0;
    const hints = {
        character: "定妆照、三视图或不同角度的照片",
        environment: "场景全景、光影变化或局部细节",
        prop: "道具全貌、材质细节或不同角度的照片",
    };

    const originalLabel = useRef("");
    const compactSources = Boolean(activeRep && canvasImageNodes.length);

    return (
        <section
            className="entity-references"
            aria-label="多图参考管理"
            onDragOver={(event) => {
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = canAdd ? "copy" : "none";
                setDragging(canAdd && event.dataTransfer.types.includes("Files"));
            }}
            onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragging(false);
                if (canAdd) onDropFiles(Array.from(event.dataTransfer.files));
            }}
        >
            <div className="entity-ref-header">
                <span title="生成时按模型容量自动带入参考图">参考图 <span aria-live="polite">{representations.length} / {MAX_ENTITY_REPRESENTATIONS}</span></span>
                {activeRep && (
                    <input
                        key={activeRep.id}
                        className="entity-ref-label"
                        aria-label="参考图备注"
                        placeholder={readOnly ? "" : "添加备注"}
                        title={activeRep.label || undefined}
                        value={activeRep.label || ""}
                        readOnly={readOnly}
                        onFocus={event => {
                            originalLabel.current = event.currentTarget.value;
                            event.currentTarget.select();
                        }}
                        onChange={event => onChangeLabel(event.target.value)}
                        onKeyDown={event => {
                            if (readOnly || (event.key !== "Enter" && event.key !== "Escape")) return;
                            event.stopPropagation();
                            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                            event.preventDefault();
                            if (event.key === "Escape") onChangeLabel(originalLabel.current);
                            event.currentTarget.blur();
                        }}
                    />
                )}
                <div className="flex items-center gap-1">
                    <Popover
                        open={libraryPickerOpen}
                        onOpenChange={setLibraryPickerOpen}
                        trigger="click"
                        placement="bottomRight"
                        content={
                            <div className="w-72 max-w-[calc(100vw-64px)]">
                                {libraryImageAssets.length === 0 ? (
                                    <div className="py-4 text-center text-xs text-[var(--user-ink-muted)]">素材库暂无图片</div>
                                ) : (
                                    <div className="thin-scrollbar grid max-h-60 grid-cols-3 gap-2 overflow-y-auto">
                                        {libraryImageAssets.slice(0, 36).map((img) => (
                                            <button
                                                key={img.id}
                                                type="button"
                                                className="group relative aspect-square overflow-hidden rounded-md border border-border bg-foreground/[.04] hover:border-foreground/50"
                                                onClick={() => {
                                                    setLibraryPickerOpen(false);
                                                    void onPickLibraryImage(img);
                                                }}
                                                title={img.title}
                                            >
                                                <CachedResourceImage
                                                    storageKey={img.data.storageKey}
                                                    src={img.data.dataUrl}
                                                    alt={img.title}
                                                    className="size-full object-cover"
                                                />
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        }
                    >
                        <Button size="small" disabled={!canAdd} type="text" icon={<ImageIcon size={14} />}
                            aria-label="素材库" title={compactSources ? "素材库" : undefined}>
                            {!compactSources && "素材库"}
                        </Button>
                    </Popover>
                    {canvasImageNodes.length > 0 ? (
                        <Popover
                            open={canvasPickerOpen}
                            onOpenChange={setCanvasPickerOpen}
                            trigger="click"
                            placement="bottomRight"
                            content={
                                <div className="w-72 max-w-[calc(100vw-64px)] space-y-2">
                                    <div className="text-xs font-medium text-foreground">从当前画布选取图片</div>
                                    <div className="thin-scrollbar grid max-h-60 grid-cols-3 gap-2 overflow-y-auto">
                                        {canvasImageNodes.map((node) => (
                                            <button
                                                key={node.id}
                                                type="button"
                                                className="group relative aspect-square overflow-hidden rounded-md border border-border bg-foreground/[.04] hover:border-foreground/50"
                                                onClick={() => {
                                                    setCanvasPickerOpen(false);
                                                    void onPickCanvasImage(node);
                                                }}
                                                title={node.title}
                                            >
                                                <CachedResourceImage
                                                    storageKey={node.metadata?.storageKey}
                                                    src={node.metadata?.previewContent || node.metadata?.content || ""}
                                                    alt={node.title}
                                                    className="size-full object-cover"
                                                />
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            }
                        >
                            <Button size="small" disabled={!canAdd} aria-label="从画布选"
                                title={compactSources ? "从画布选" : undefined}
                                type={compactSources ? "text" : "default"}
                                icon={compactSources ? <PanelsTopLeft size={14} /> : undefined}>
                                {!compactSources && "从画布选"}
                            </Button>
                        </Popover>
                    ) : null}
                </div>
            </div>

            <div className="entity-stage" data-dragging={dragging} data-empty={!activeRep}>
                {activeRep ? (
                    <CachedResourceImage
                        key={activeRep.id}
                        eager
                        storageKey={activeRep.storageKey}
                        src={activeRep.url || (activeRep.resourceId ? resourceFileUrl(activeRep.resourceId) : "")}
                        alt={activeRep.label || title || meta.label}
                        className="entity-preview"
                        onLoad={({ currentTarget: image }) => {
                            if (image.naturalHeight) image.style.setProperty("--image-ratio", String(image.naturalWidth / image.naturalHeight));
                        }}
                        loadingFallback={<span role="status">正在加载参考图…</span>}
                        fallback={<span role="alert">参考图加载失败，请重新添加</span>}
                    />
                ) : (
                    <button
                        type="button"
                        disabled={!canAdd}
                        className="entity-drop"
                        aria-label="上传图片"
                        onClick={() => imageUploadInputRef.current?.click()}
                    >
                        <span className="entity-art" aria-hidden="true">
                            <EntityCategoryGlyph category={category} className="size-7 stroke-[1.4]" />
                        </span>
                        <strong>{readOnly ? "暂无参考图" : uploadingImages ? "正在上传…" : dragging ? "松开添加参考图" : "点击上传或拖入图片"}</strong>
                        {!readOnly && <span>{hints[category]}</span>}
                    </button>
                )}
                {canNavigate && (
                    <div
                        className="entity-preview-nav"
                        role="group"
                        aria-label="切换参考图"
                        onKeyDown={event => {
                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                            event.preventDefault();
                            event.stopPropagation();
                            stepPreview(event.key === "ArrowLeft" ? -1 : 1);
                        }}
                    >
                        <button type="button" aria-label="上一张参考图" onClick={() => stepPreview(-1)}>
                            <ChevronLeft size={18} aria-hidden="true" />
                        </button>
                        <span className="sr-only" aria-live="polite" aria-atomic="true">
                            第 {activeIndex + 1} 张，共 {representations.length} 张
                        </span>
                        <button type="button" aria-label="下一张参考图" onClick={() => stepPreview(1)}>
                            <ChevronRight size={18} aria-hidden="true" />
                        </button>
                    </div>
                )}
            </div>

            {representations.length > 0 ? (
                <div className="entity-ref-controls">
                    <div className="entity-filmstrip thin-scrollbar">
                        {representations.map((rep, idx) => {
                            const selected = rep.id === activeRep?.id;
                            const primary = rep.role === "primary";
                            const name = `参考图 ${idx + 1}`;
                            return (
                                <div key={rep.id} ref={selected ? selectedThumb : null} className="entity-thumb">
                                    <button
                                        type="button"
                                        draggable={!readOnly && !uploadingImages}
                                        onDragStart={event => {
                                            draggedId.current = rep.id;
                                            event.dataTransfer.setData("text/plain", rep.id);
                                            event.dataTransfer.effectAllowed = "move";
                                        }}
                                        onDragEnd={() => { draggedId.current = null; }}
                                        onDragOver={event => {
                                            if (!draggedId.current) return;
                                            event.preventDefault();
                                            event.stopPropagation();
                                            event.dataTransfer.dropEffect = "move";
                                        }}
                                        onDrop={event => {
                                            if (!draggedId.current) return;
                                            event.preventDefault();
                                            event.stopPropagation();
                                            if (!readOnly) onMoveRep(draggedId.current, rep.id);
                                            draggedId.current = null;
                                        }}
                                        onClick={() => onSelectRep(rep.id)}
                                        aria-pressed={selected}
                                        aria-label={primary ? `${name}，主图` : name}
                                        className="entity-thumbnail"
                                        title={rep.label || name}
                                    >
                                        <CachedResourceImage
                                            storageKey={rep.storageKey}
                                            src={rep.url || (rep.resourceId ? resourceFileUrl(rep.resourceId) : "")}
                                            alt=""
                                            className="size-full object-cover"
                                        />
                                    </button>
                                    {!readOnly && (
                                        <button
                                            type="button"
                                            className="entity-remove"
                                            aria-label={`移除${name}`}
                                            title="移除参考图"
                                            disabled={uploadingImages}
                                            onClick={() => onRemoveRep(rep.id)}
                                        >
                                            <X size={13} aria-hidden="true" />
                                        </button>
                                    )}
                                    {(!readOnly || primary) && (
                                        <button
                                            type="button"
                                            className="entity-star"
                                            aria-label={primary ? `${name}已是主图` : `将${name}设为主图`}
                                            title={primary ? "当前主图" : "设为主图"}
                                            disabled={readOnly || uploadingImages}
                                            aria-disabled={primary}
                                            onClick={() => { if (!primary) onSetPrimary(rep.id); }}
                                        >
                                            <Star size={14} fill={primary ? "currentColor" : "none"} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                        {(canAdd || uploadingImages) && (
                            <Button aria-label="上传图片" className="shrink-0" disabled={!canAdd} loading={uploadingImages}
                                icon={<Upload size={16} />} onClick={() => imageUploadInputRef.current?.click()} />
                        )}
                    </div>
                </div>
            ) : null}
        </section>
    );
}
