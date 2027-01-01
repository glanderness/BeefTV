import { l, useI18n } from "@/i18n";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Image as ImageIcon } from "lucide-react";

import { canvasMenuClass, canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { buildVideoFrameChangePatch } from "@/lib/canvas/video-reference-mode";
import { renderableMediaUrl } from "@/services/api/resources";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasNodeMetadata } from "@/types/canvas";

type VideoFrameOption = {
    nodeId: string;
    label: string;
    title: string;
    previewUrl?: string;
};

type CompactMenuItem = {
    value: string;
    label: string;
    previewUrl?: string;
};

type CanvasVideoPromptToolsProps = {
    middleFrameSupported?: boolean;
    endFrameSupported?: boolean;
    canSelectAll?: boolean;
    resolvedStartFrameNodeId?: string;
    resolvedEndFrameNodeId?: string;
    referenceLabel?: string;
    metadata?: CanvasNodeMetadata;
    frameOptions: VideoFrameOption[];
    onMetadataChange: (patch: Partial<CanvasNodeMetadata>) => void;
    referenceMode?: "frames" | "all";
    referenceSummary?: { imageCount: number; videoCount: number; audioCount: number };
};

const EMPTY_FRAME_VALUE = "__none__";
const MENU_GAP = 4;
const MENU_MARGIN = 8;
const MENU_ITEM_HEIGHT = 34;
const MENU_INSETS = 14; // Two 6px insets plus the surface border.
const CONTROL_TEXT_STYLE: CSSProperties = { fontFamily: "inherit", fontSize: 11, fontWeight: 400, letterSpacing: 0, lineHeight: 1 };

export function CanvasVideoPromptTools({ metadata, frameOptions, onMetadataChange, referenceMode = "frames", referenceSummary, middleFrameSupported = false, endFrameSupported = true, canSelectAll = false, resolvedStartFrameNodeId, resolvedEndFrameNodeId, referenceLabel = l("工作流参考", "Workflow refs") }: CanvasVideoPromptToolsProps) {
    useI18n();
    const theme = canvasThemes[useActiveTheme()];
    const connectedIds = new Set(frameOptions.map((item) => item.nodeId));
    const connectedStart = metadata?.videoStartFrameNodeId && connectedIds.has(metadata.videoStartFrameNodeId) ? metadata.videoStartFrameNodeId : undefined;
    const connectedEnd = endFrameSupported && metadata?.videoEndFrameNodeId && connectedIds.has(metadata.videoEndFrameNodeId) ? metadata.videoEndFrameNodeId : undefined;
    const effectiveStart = connectedStart ?? (referenceMode === "frames" ? resolvedStartFrameNodeId : undefined);
    const effectiveEnd = connectedEnd ?? (referenceMode === "frames" && endFrameSupported ? resolvedEndFrameNodeId : undefined);
    const startFrame = effectiveStart || EMPTY_FRAME_VALUE;
    const endFrame = effectiveEnd || EMPTY_FRAME_VALUE;

    const setFrame = (key: "videoStartFrameNodeId" | "videoEndFrameNodeId", value: string) => {
        onMetadataChange(
            buildVideoFrameChangePatch({
                slot: key === "videoStartFrameNodeId" ? "start" : "end",
                nextNodeId: value === EMPTY_FRAME_VALUE ? undefined : value,
                currentStartFrameNodeId: effectiveStart,
                currentEndFrameNodeId: effectiveEnd,
                canSelectAll,
                clearMiddleFrameOnUnset: Boolean(metadata?.videoMiddleFrameNodeId),
            }),
        );
    };

    if (referenceMode === "all") {
        const summary = referenceSummary
            ? [referenceSummary.imageCount ? l(`${referenceSummary.imageCount} 图`, `${referenceSummary.imageCount} img`) : "", referenceSummary.videoCount ? l(`${referenceSummary.videoCount} 视频`, `${referenceSummary.videoCount} video`) : "", referenceSummary.audioCount ? l(`${referenceSummary.audioCount} 音频`, `${referenceSummary.audioCount} audio`) : ""]
                  .filter(Boolean)
                  .join(" · ")
            : "";
        return (
            <div
                className="flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1.5"
                data-canvas-no-zoom
                style={{ background: theme.toolbar.itemHover, color: theme.node.text }}
                title={referenceLabel === "参考生成" || referenceLabel === "Reference" ? l("当前为全模态参考模式，已连接的参考图将作为整体参考传入，不区分首尾帧", "Omni reference mode: connected images are passed as general references without start/end frame roles") : l("已连接的图片、视频和音频会按工作流字段映射传入", "Connected images, videos, and audio are mapped to workflow fields automatically")}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                <ImageIcon className="size-3.5 shrink-0 opacity-80" />
                <span className="shrink-0 text-[var(--fs-tiny)] font-medium">{referenceLabel}</span>
                <span className="min-w-0 truncate text-[var(--fs-micro)] opacity-65">{summary || l("尚未连接媒体", "No media connected")}</span>
            </div>
        );
    }

    if (!frameOptions.length) return null;

    const startAllowEmpty = canSelectAll || Boolean(effectiveEnd) || !effectiveStart;
    const endAllowEmpty = canSelectAll || Boolean(effectiveStart) || !effectiveEnd;

    return (
        <div className="grid min-w-0 grid-cols-2 items-center gap-1" data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
            <FrameMenu label={l("首帧", "Start")} value={startFrame} options={frameOptions} allowEmpty={startAllowEmpty} theme={theme} onChange={(value) => setFrame("videoStartFrameNodeId", value)} />
            {endFrameSupported ? <FrameMenu label={l("尾帧", "End")} value={endFrame} options={frameOptions} allowEmpty={endAllowEmpty} theme={theme} onChange={(value) => setFrame("videoEndFrameNodeId", value)} /> : null}
            {middleFrameSupported ? (
                <>
                    <FrameMenu label={l("中间帧", "Middle")} value={metadata?.videoMiddleFrameNodeId && connectedIds.has(metadata.videoMiddleFrameNodeId) ? metadata.videoMiddleFrameNodeId : EMPTY_FRAME_VALUE} options={frameOptions} theme={theme} onChange={(v) => onMetadataChange(v === EMPTY_FRAME_VALUE ? { videoMiddleFrameNodeId: undefined, videoMiddleFrameTime: undefined } : { videoMiddleFrameNodeId: v })} />
                    <label className="flex min-w-0 items-center gap-1 text-[var(--fs-micro)]">
                        <span className="shrink-0 whitespace-nowrap">{l("时间（秒）", "Time (s)")}</span>
                        <input
                            aria-label={l("中间帧时间（秒）", "Middle frame time (seconds)")}
                            className="min-w-0 w-0 flex-1 rounded border px-1"
                            style={{ color: theme.node.text, background: theme.toolbar.itemHover, borderColor: theme.toolbar.border }}
                            type="number"
                            min="0"
                            step="any"
                            value={metadata?.videoMiddleFrameTime ?? ""}
                            onChange={(e) => onMetadataChange({ videoMiddleFrameTime: e.target.value === "" ? undefined : Number(e.target.value) })}
                        />
                    </label>
                    <span className="col-span-2 text-[var(--fs-micro)] opacity-65">{l("中间帧须同时选择首尾帧，仅支持 480P 和 768P。", "Middle frame requires both start and end frames (480P and 768P only).")}</span>
                </>
            ) : null}
        </div>
    );
}

function FrameMenu({ label, value, options, allowEmpty = true, theme, onChange }: { label: string; value: string; options: VideoFrameOption[]; allowEmpty?: boolean; theme: CanvasTheme; onChange: (value: string) => void }) {
    useI18n();
    const selected = options.find((item) => item.nodeId === value);
    const items = [
        ...(allowEmpty ? [{ value: EMPTY_FRAME_VALUE, label: l("不指定", "None") }] : []),
        ...options.map((option) => ({ value: option.nodeId, label: `${option.label} · ${option.title}`, previewUrl: option.previewUrl })),
    ];
    return <CompactMenuButton theme={theme} title={label} label={selected?.label || label} icon={<ImageIcon className="size-3.5 shrink-0 opacity-90" />} value={value} items={items} menuWidth={220} maxMenuHeight={208} onSelect={onChange} />;
}

function CompactMenuButton({
    theme,
    title,
    label,
    icon,
    value,
    items,
    menuWidth,
    maxMenuHeight,
    onSelect,
}: {
    theme: CanvasTheme;
    title: string;
    label: string;
    icon: ReactNode;
    value?: string;
    items: CompactMenuItem[];
    menuWidth: number;
    maxMenuHeight: number;
    onSelect: (value: string) => void;
}) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);

    const updatePosition = () => {
        const rect = triggerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const menuHeight = Math.min(maxMenuHeight, window.innerHeight - MENU_MARGIN * 2, items.length * MENU_ITEM_HEIGHT + MENU_INSETS);
        const effectiveMenuWidth = Math.min(window.innerWidth - MENU_MARGIN * 2, Math.max(menuWidth, Math.round(rect.width)));
        const openAbove = rect.bottom + MENU_GAP + menuHeight > window.innerHeight && rect.top > menuHeight + MENU_GAP;
        const maxLeft = Math.max(MENU_MARGIN, window.innerWidth - effectiveMenuWidth - MENU_MARGIN);
        const maxTop = Math.max(MENU_MARGIN, window.innerHeight - menuHeight - MENU_MARGIN);
        const left = Math.min(Math.max(MENU_MARGIN, rect.left), maxLeft);
        const top = openAbove ? Math.max(MENU_MARGIN, rect.top - menuHeight - MENU_GAP) : Math.min(Math.max(MENU_MARGIN, rect.bottom + MENU_GAP), maxTop);
        setPosition({ left, top, maxHeight: menuHeight, width: effectiveMenuWidth });
    };

    useLayoutEffect(() => {
        if (open) updatePosition();
    }, [open, items.length, maxMenuHeight, menuWidth]);

    useEffect(() => {
        if (!open) return;
        const close = (event: PointerEvent) => {
            const target = event.target instanceof Node ? event.target : null;
            if (target && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) return;
            setOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        const reposition = () => updatePosition();
        document.addEventListener("pointerdown", close, true);
        document.addEventListener("keydown", closeOnEscape, true);
        window.addEventListener("resize", reposition);
        window.addEventListener("scroll", reposition, true);
        return () => {
            document.removeEventListener("pointerdown", close, true);
            document.removeEventListener("keydown", closeOnEscape, true);
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
        };
    }, [open, items.length, maxMenuHeight, menuWidth]);

    const buttonStyle: CSSProperties = { ...CONTROL_TEXT_STYLE, color: theme.node.text };
    const menuStyle: CSSProperties | undefined = position
        ? {
              left: position.left,
              top: position.top,
              width: position.width,
              maxHeight: position.maxHeight,
          }
        : undefined;
    const listStyle: CSSProperties | undefined = position ? { maxHeight: Math.max(0, position.maxHeight - MENU_INSETS) } : undefined;

    const menu =
        open && position && typeof document !== "undefined"
            ? createPortal(
                  <div
                      ref={menuRef}
                      data-canvas-no-zoom
                      className={`${canvasMenuClass(theme)} workspace-popup-enter fixed z-[var(--z-toast)] overflow-hidden`}
                      style={menuStyle}
                      onMouseDown={(event) => event.stopPropagation()}
                      onPointerDown={(event) => event.stopPropagation()}
                      onWheel={(event) => event.stopPropagation()}
                  >
                      <div className="thin-scrollbar overflow-y-auto" style={listStyle}>
                          {items.map((item) => {
                              const selected = value === item.value;
                              return (
                                  <button
                                      key={item.value}
                                      type="button"
                                      className="app-menu-row flex w-full min-w-0 items-center gap-2 text-left"
                                      aria-pressed={selected}
                                      onClick={() => {
                                          onSelect(item.value);
                                          setOpen(false);
                                      }}
                                  >
                                      <CompactMenuItemThumb previewUrl={item.previewUrl} />
                                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                      {selected ? <Check className="size-3.5 shrink-0" /> : null}
                                  </button>
                              );
                          })}
                      </div>
                  </div>,
                  document.body,
              )
            : null;

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                className="inline-flex h-6 w-full min-w-0 items-center gap-1 rounded-[var(--dock-item-radius)] border-0 bg-transparent px-1.5 shadow-none transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-1"
                style={buttonStyle}
                title={title}
                onClick={() => setOpen((value) => !value)}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                {icon}
                <span className="min-w-0 flex-1 truncate text-left">{label}</span>
                <ChevronDown className="size-3 shrink-0 opacity-55" />
            </button>
            {menu}
        </>
    );
}

function CompactMenuItemThumb({ previewUrl }: { previewUrl?: string }) {
    const safeUrl = renderableMediaUrl(previewUrl);
    const [failedUrl, setFailedUrl] = useState("");
    if (!safeUrl || failedUrl === safeUrl) return null;
    return <img key={safeUrl} src={safeUrl} alt="" className="size-4 shrink-0 rounded object-cover" onError={() => setFailedUrl(safeUrl)} />;
}
