import { l, useI18n } from "@/i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight, FileText, Folder, Image as ImageIcon, LoaderCircle, MapPin, Music2, Package, Pencil, Puzzle, Search, UserRound, Video, Workflow, X } from "lucide-react";

import { canvasPopoverLayer } from "@/lib/canvas/canvas-popover-layer";
import { canvasResourceDisplayName, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { isProtectedResourceFileUrl } from "@/services/api/resources";
import { CanvasNodeType } from "@/types/canvas";
import { referencePreviewUrl } from "./canvas-mention-editable-dom";
import { useMentionMenuPosition } from "./use-mention-menu-position";
import { useResolvedCanvasResourceReferences } from "./use-resolved-canvas-resource-references";

export type MentionExternalSourceGroup = {
    id: string;
    name: string;
    loading?: boolean;
    error?: string;
    references: CanvasResourceReference[];
};

export function MentionMenu({ anchor, connectedReferences, assetReferences, externalSources = [], filteredReferences, query, activeSection, onActiveSectionChange, cursorOffset, activeReferenceId, preferredWidth, onQueryChange, onClose, onSelect, onNavigate, nodeSectionLabel, replacing }: {
    replacing?: boolean;
    nodeSectionLabel: string;
    anchor: HTMLElement;
    connectedReferences: CanvasResourceReference[];
    assetReferences: CanvasResourceReference[];
    externalSources?: MentionExternalSourceGroup[];
    filteredReferences: CanvasResourceReference[];
    query: string;
    activeSection: string | null;
    onActiveSectionChange: (section: string | null) => void;
    cursorOffset: number;
    activeReferenceId?: string;
    preferredWidth: number;
    onQueryChange: (query: string) => void;
    onClose: () => void;
    onSelect: (reference: CanvasResourceReference) => boolean | void;
    onNavigate?: (direction: "up" | "down") => void;
}) {
    useI18n();
    const menuRef = useRef<HTMLDivElement | null>(null);
    const selectedRef = useRef(false);
    const position = useMentionMenuPosition(anchor, cursorOffset, preferredWidth);
    const popoverLayer = canvasPopoverLayer(anchor);

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => {
        event.stopPropagation();
        const target = event.target as HTMLElement | null;
        if (target?.tagName !== "INPUT") {
            event.preventDefault();
        }
    };
    const selectReference = (reference: CanvasResourceReference) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        if (onSelect(reference) === false) {
            selectedRef.current = false;
        }
    };
    const connectedNodes = connectedReferences.filter((item) => item.kind !== "skill");
    const linkedCanvasNodes = connectedNodes.filter((item) => item.active);
    const unlinkedCanvasNodes = connectedNodes.filter((item) => !item.active);
    const skillReferences = connectedReferences.filter((item) => item.kind === "skill");
    const entityAssetReferences = assetReferences.filter((item) => item.kind === "character");
    const otherAssetReferences = assetReferences.filter((item) => item.kind !== "character");
    const activeExternalSource = activeSection?.startsWith("external:")
        ? externalSources.find((source) => `external:${source.id}` === activeSection)
        : undefined;
    const visibleReferences = query
        ? filteredReferences
        : activeSection === "entities"
          ? entityAssetReferences
          : activeSection === "personal"
            ? otherAssetReferences
            : activeExternalSource
              ? activeExternalSource.references
              : [];

    useLayoutEffect(() => {
        const closeOnOutsidePointer = (event: globalThis.PointerEvent) => {
            const target = event.target;
            const path = typeof event.composedPath === "function" ? event.composedPath() : [];
            const isInsideMenu = Boolean(
                (target instanceof Node && menuRef.current?.contains(target)) ||
                (menuRef.current && path.includes(menuRef.current)) ||
                (target instanceof Element && Boolean(target.closest("[data-canvas-resource-mention-menu]")))
            );
            const isInsideAnchor = Boolean(
                (target instanceof Node && anchor.contains(target)) ||
                path.includes(anchor)
            );
            if (isInsideMenu || isInsideAnchor) return;
            onClose();
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
    }, [anchor, onClose]);

    if (!position) return null;

    return createPortal(
        <div
            ref={menuRef}
            data-canvas-resource-mention-menu="true"
            className="workspace-popup-enter app-menu-surface canvas-resource-mention-menu fixed z-[var(--z-dialog-popover)]"
            data-placement={position.showAbove ? "top" : "bottom"}
            style={{ zIndex: popoverLayer, "--z-dialog-popover": typeof popoverLayer === "number" ? String(popoverLayer) : undefined, left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight, transform: position.showAbove ? "translateY(-100%)" : undefined } as CSSProperties}
            onPointerDown={stopCanvasInteraction}
            onMouseDown={(event) => {
                stopCanvasInteraction(event);
                // Category buttons are replaced when navigating. Keep focus in
                // the editor/search so its blur timer cannot dismiss the menu.
                if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
            }}
            onClick={(event) => event.stopPropagation()}
        >
            {replacing ? <div className="flex items-center justify-between gap-3 px-2 py-1 text-[var(--fs-tiny)]"><span>{l("选择替换素材", "Choose replacement")}</span><button type="button" onClick={onClose}>{l("取消重新选择", "Cancel")}</button></div> : null}
            <div className="canvas-resource-mention-search">
                <Search aria-hidden />
                <input
                    value={query}
                    placeholder={nodeSectionLabel === "工作流节点" || nodeSectionLabel === "Workflow nodes" ? l("搜索工作流节点", "Search workflow nodes") : l("搜索节点、素材或技能", "Search nodes, assets, or skills")}
                    aria-label={l("搜索引用素材", "Search references")}
                    onChange={(event) => onQueryChange(event.target.value)}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.preventDefault();
                            onClose();
                            anchor.focus();
                            return;
                        }
                        if (event.key === "ArrowDown") {
                            event.preventDefault();
                            onNavigate?.("down");
                            return;
                        }
                        if (event.key === "ArrowUp") {
                            event.preventDefault();
                            onNavigate?.("up");
                            return;
                        }
                        if ((event.key === "Enter" || event.key === "Tab") && filteredReferences.length) {
                            event.preventDefault();
                            const active = filteredReferences.find((item) => item.id === activeReferenceId);
                            selectReference(active || filteredReferences[0]);
                        }
                    }}
                />
            </div>
            <div className="canvas-resource-mention-scroll thin-scrollbar">
                {query ? (
                    <MentionReferenceList references={visibleReferences} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                ) : activeSection ? (
                    <>
                        <button
                            type="button"
                            className="canvas-resource-mention-back"
                            onPointerDown={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                            }}
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                onActiveSectionChange(null);
                            }}
                        >
                            <ArrowLeft aria-hidden />
                            <span>{activeExternalSource ? activeExternalSource.name : activeSection === "entities" ? l("主体卡", "Entities") : l("个人资产库", "Personal library")}</span>
                            <small>{visibleReferences.length}</small>
                        </button>
                        {activeExternalSource?.loading && !visibleReferences.length ? (
                            <div className="canvas-resource-mention-empty flex items-center justify-center gap-1.5">
                                <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                                <span>{l("正在读取素材…", "Loading assets…")}</span>
                            </div>
                        ) : activeExternalSource?.error ? (
                            <div className="canvas-resource-mention-empty">{activeExternalSource.error}</div>
                        ) : (
                            <MentionReferenceList references={visibleReferences} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                        )}
                    </>
                ) : (
                    <>
                        {linkedCanvasNodes.length ? (
                            <section className="canvas-resource-mention-section">
                                <h4><span>{nodeSectionLabel}</span><small>{linkedCanvasNodes.length}</small></h4>
                                <MentionReferenceList references={linkedCanvasNodes} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                            </section>
                        ) : null}
                        {unlinkedCanvasNodes.length ? (
                            <section className="canvas-resource-mention-section">
                                <h4><span>{nodeSectionLabel === "画布节点" || nodeSectionLabel === "Canvas nodes" ? l("画布未连线", "Unlinked on canvas") : l("画布其他节点", "Other canvas nodes")}</span><small>{unlinkedCanvasNodes.length}</small></h4>
                                <MentionReferenceList references={unlinkedCanvasNodes} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                            </section>
                        ) : null}
                        {skillReferences.length ? (
                            <section className="canvas-resource-mention-section">
                                <h4><span>{l("技能库", "Skills")}</span><small>{skillReferences.length}</small></h4>
                                <MentionReferenceList references={skillReferences} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                            </section>
                        ) : null}
                        {entityAssetReferences.length ? (
                            <section className="canvas-resource-mention-section">
                                <h4><span>{l("角色与主体", "Characters & entities")}</span><small>{entityAssetReferences.length}</small></h4>
                                <MentionReferenceList references={entityAssetReferences.slice(0, 6)} activeReferenceId={activeReferenceId} onSelect={selectReference} />
                                {entityAssetReferences.length > 6 ? (
                                    <button
                                        type="button"
                                        className="canvas-resource-mention-folder"
                                        onPointerDown={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                        }}
                                        onClick={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            onActiveSectionChange("entities");
                                        }}
                                    >
                                        <UserRound aria-hidden />
                                        <span>{l("查看全部主体卡", "View all entities")}</span>
                                        <small>{entityAssetReferences.length}</small>
                                        <ChevronRight aria-hidden />
                                    </button>
                                ) : null}
                            </section>
                        ) : null}
                        {otherAssetReferences.length ? (
                            <section className="canvas-resource-mention-section">
                                    <button
                                        type="button"
                                        className="canvas-resource-mention-folder"
                                        onPointerDown={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                        }}
                                        onClick={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            onActiveSectionChange("personal");
                                        }}
                                    >
                                        <Folder aria-hidden />
                                        <span>{l("个人资产库", "Personal library")}</span>
                                        <small>{otherAssetReferences.length}</small>
                                        <ChevronRight aria-hidden />
                                    </button>
                            </section>
                        ) : null}
                        {externalSources.map((source) => (
                            <section key={source.id} className="canvas-resource-mention-section">
                                <button
                                    type="button"
                                    className="canvas-resource-mention-folder"
                                    onPointerDown={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                    }}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onActiveSectionChange(`external:${source.id}`);
                                    }}
                                >
                                    <Puzzle aria-hidden />
                                    <span>{source.name}</span>
                                    <small>{source.loading && !source.references.length ? "…" : source.references.length}</small>
                                    <ChevronRight aria-hidden />
                                </button>
                            </section>
                        ))}
                    </>
                )}
            </div>
        </div>,
        document.body,
    );
}

function MentionReferenceList({ references, activeReferenceId, onSelect }: { references: CanvasResourceReference[]; activeReferenceId?: string; onSelect: (reference: CanvasResourceReference) => void }) {
    useI18n();
    if (!references.length) return <div className="canvas-resource-mention-empty">{l("没有匹配的引用", "No matching references")}</div>;
    return references.map((reference) => (
        <button
            key={reference.id}
            type="button"
            className={`canvas-resource-mention-item ${reference.kind === "skill" ? "is-skill" : ""} ${reference.id === activeReferenceId ? "is-active" : ""}`}
            aria-selected={reference.id === activeReferenceId}
            onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
            }}
            onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onSelect(reference);
            }}
        >
            <ReferencePreview reference={reference} />
            <span className="canvas-resource-mention-copy">
                <span className="canvas-resource-mention-title-row">
                    <strong title={canvasResourceDisplayName(reference)}>{canvasResourceDisplayName(reference)}</strong>
                    {reference.kind === "skill"
                        ? <em>{l("技能", "Skill")}</em>
                        : reference.assetId && !reference.nodeId
                          ? <em>{l("上画布并连线", "Add & link")}</em>
                          : !reference.active && reference.nodeId
                            ? <em>{l("点击连线", "Click to link")}</em>
                            : reference.label && reference.label !== canvasResourceDisplayName(reference)
                              ? <em>@{reference.label}</em>
                              : null}
                </span>
                {reference.kind === "skill" ? (
                    <span className="canvas-resource-mention-meta"><span>{reference.skill?.description || reference.text || l("工作流技能", "Workflow skill")}</span><small>{reference.skill?.version ? `v${reference.skill.version}` : ""}{reference.skill?.fileCount ? l(` · ${reference.skill.fileCount} 文件`, ` · ${reference.skill.fileCount} files`) : ""}</small></span>
                ) : reference.text && reference.text !== reference.title ? <span className="canvas-resource-mention-meta"><span>{reference.text}</span></span> : null}
            </span>
        </button>
    ));
}

function ReferencePreview({ reference }: { reference: CanvasResourceReference }) {
    const [visible, setVisible] = useState(false);
    const previewRef = useRef<HTMLSpanElement>(null);
    const references = useMemo(() => [reference], [reference]);
    const [resolved] = useResolvedCanvasResourceReferences(references, { videoPreviewEnabled: visible });
    useEffect(() => {
        const element = previewRef.current;
        if (!element || reference.kind !== "video") return;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
        observer.observe(element);
        return () => observer.disconnect();
    }, [reference.kind]);
    return <span ref={previewRef} className="inline-flex shrink-0"><ResolvedReferencePreview reference={resolved} /></span>;
}

function ResolvedReferencePreview({ reference }: { reference: CanvasResourceReference }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const canRenderPreview = Boolean(reference.previewUrl && !isProtectedResourceFileUrl(reference.previewUrl) && reference.previewUrl !== failedUrl);
    if (reference.kind === "image" && reference.previewUrl && canRenderPreview) return <img src={reference.previewUrl} alt="" className="canvas-resource-mention-preview is-image" onError={() => setFailedUrl(reference.previewUrl ?? null)} />;
    if (reference.kind === "video" && reference.previewUrl && canRenderPreview) return <img src={reference.previewUrl} alt="" className="canvas-resource-mention-preview is-video" loading="lazy" decoding="async" onError={() => setFailedUrl(reference.previewUrl ?? null)} />;
    if (reference.kind === "character" && reference.previewUrl && canRenderPreview) return <img src={reference.previewUrl} alt="" className="canvas-resource-mention-preview is-character" onError={() => setFailedUrl(reference.previewUrl ?? null)} />;
    if (reference.kind === "skill") {
        return (
            <span className="canvas-resource-mention-preview is-skill">
                <Workflow aria-hidden />
            </span>
        );
    }
    const Icon =
        reference.sourceType === CanvasNodeType.Drawing
            ? Pencil
            : reference.kind === "character"
              ? reference.category === "environment"
                  ? MapPin
                  : reference.category === "prop"
                    ? Package
                    : UserRound
              : reference.kind === "audio"
                ? Music2
                : reference.kind === "video"
                  ? Video
                  : reference.kind === "image"
                    ? ImageIcon
                    : FileText;
    return (
        <span className="canvas-resource-mention-preview is-fallback">
            <Icon aria-hidden />
        </span>
    );
}

export function InlineReferencePreview({ reference, onClose, onLocate }: { reference: CanvasResourceReference; onClose: () => void; onLocate?: () => void }) {
    useI18n();
    const url = referencePreviewUrl(reference);
    useEffect(() => {
        if (!url) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [url, onClose]);
    if (!url) return null;
    return createPortal(
        <div
            className="fixed inset-0 z-[var(--z-dialog-popover)] grid place-items-center bg-black/80 p-6"
            role="dialog"
            aria-modal="true"
            aria-label={l(`预览${reference.label}`, `Preview ${reference.label}`)}
            data-canvas-keyboard-scope
            onClick={onClose}
        >
            <div className="relative flex max-h-[92vh] max-w-[92vw] flex-col items-center gap-3" onClick={(event) => event.stopPropagation()}>
                <img src={url} alt={reference.label} className="max-h-[84vh] max-w-[88vw] rounded-xl object-contain shadow-2xl" />
                {onLocate ? (
                    <button
                        type="button"
                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-3.5 text-xs font-medium text-white shadow-lg transition-colors hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        onClick={onLocate}
                    >
                        <MapPin className="size-3.5" strokeWidth={2} aria-hidden />
                        <span>{l("定位原节点", "Locate node")}</span>
                    </button>
                ) : null}
                <button
                    type="button"
                    className="absolute -right-3 -top-3 grid size-8 place-items-center rounded-full border border-white/15 bg-black/75 text-white shadow-lg transition-colors hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    onClick={onClose}
                    aria-label={l("关闭图片预览", "Close image preview")}
                >
                    <X className="size-4" strokeWidth={2} aria-hidden />
                </button>
            </div>
        </div>,
        document.body,
    );
}
