import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

import { CANVAS_GRID_SPLIT_MAX, CANVAS_GRID_SPLIT_PRESETS, clampGridSplitSize, isValidGridSplit } from "@/lib/canvas/canvas-grid-split";
import type { ImageSplitParams } from "@/lib/canvas/canvas-image-data";

import "./canvas-grid-split-picker.css";

function MiniGridIcon({ n }: { n: number }) {
    return (
        <span className="canvas-grid-split-mini" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }} aria-hidden>
            {Array.from({ length: n * n }, (_, index) => <span key={index} />)}
        </span>
    );
}

export function CanvasGridSplitPicker({ onPick }: { onPick: (params: ImageSplitParams) => void }) {
    const [customOpen, setCustomOpen] = useState(false);
    const [hoverRows, setHoverRows] = useState(2);
    const [hoverCols, setHoverCols] = useState(2);

    const panelRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const panel = panelRef.current;
        const menu = panel?.parentElement;
        const row = menu?.querySelector(".canvas-grid-split-menu-item");
        if (!panel || !menu || !row) return;

        // The list scrolls independently. Keep the picker outside it, anchored to the row.
        const align = () => {
            const bounds = menu.getBoundingClientRect();
            const gap = 4;
            const edge = 6;
            const right = bounds.right + gap;
            const rightSpace = window.innerWidth - right - edge;
            const leftSpace = bounds.left - gap - edge;
            const minWidth = 150;
            const useLeft = rightSpace < minWidth && leftSpace >= minWidth;
            const available = useLeft ? leftSpace : rightSpace;
            panel.style.maxWidth = `${Math.max(minWidth, available)}px`;
            const { width, height } = panel.getBoundingClientRect();
            const x = useLeft ? bounds.left - gap - width : Math.min(right, window.innerWidth - width - edge);
            const bottom = Math.max(height + edge, Math.min(row.getBoundingClientRect().bottom, window.innerHeight - edge));
            panel.style.left = `${x - bounds.left}px`;
            panel.style.bottom = `${bounds.bottom - bottom}px`;
        };
        align();
        const observer = new ResizeObserver(align);
        observer.observe(panel);
        observer.observe(menu);
        menu.addEventListener("scroll", align, true);
        window.addEventListener("resize", align);
        return () => {
            observer.disconnect();
            menu.removeEventListener("scroll", align, true);
            window.removeEventListener("resize", align);
        };
    }, []);

    const pick = (rows: number, columns: number) => {
        const params = { rows: clampGridSplitSize(rows), columns: clampGridSplitSize(columns) };
        if (!isValidGridSplit(params)) return;
        onPick(params);
    };

    return (
        <div
            ref={panelRef}
            className="canvas-grid-split-picker app-menu-surface"
            data-canvas-no-zoom
            role="dialog"
            aria-label="宫格切分"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="canvas-grid-split-presets">
                {CANVAS_GRID_SPLIT_PRESETS.map((preset) => (
                    <button key={preset.label} type="button" className="canvas-grid-split-item app-menu-row" onMouseDown={(event) => event.preventDefault()} onClick={() => pick(preset.rows, preset.columns)}>
                        <span className="canvas-grid-split-icon"><MiniGridIcon n={preset.rows} /></span>
                        <span className="canvas-grid-split-item-label">{preset.label}</span>
                    </button>
                ))}
                <button
                    type="button"
                    className={`canvas-grid-split-item app-menu-row${customOpen ? " is-active" : ""}`}
                    aria-expanded={customOpen}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setCustomOpen((current) => !current);
                    }}
                >
                    <span className="canvas-grid-split-icon"><MiniGridIcon n={3} /></span>
                    <span className="canvas-grid-split-item-label">自定义</span>
                    <ChevronRight className="canvas-grid-split-chevron" strokeWidth={2} />
                </button>
            </div>
            {customOpen ? (
                <div className="canvas-grid-split-custom">
                    <div className="canvas-grid-split-custom-head">
                        <span>自定义宫格</span>
                        <span className="canvas-grid-split-custom-size">{hoverCols} × {hoverRows}</span>
                    </div>
                    <div
                        className="canvas-grid-split-board"
                        style={{ gridTemplateColumns: `repeat(${CANVAS_GRID_SPLIT_MAX}, minmax(0, 1fr))` }}
                        onPointerLeave={() => {
                            setHoverRows(2);
                            setHoverCols(2);
                        }}
                    >
                        {Array.from({ length: CANVAS_GRID_SPLIT_MAX * CANVAS_GRID_SPLIT_MAX }, (_, index) => {
                            const row = Math.floor(index / CANVAS_GRID_SPLIT_MAX) + 1;
                            const col = (index % CANVAS_GRID_SPLIT_MAX) + 1;
                            const active = row <= hoverRows && col <= hoverCols;
                            return (
                                <button
                                    key={`${row}-${col}`}
                                    type="button"
                                    className={`canvas-grid-split-cell${active ? " is-active" : ""}`}
                                    aria-label={`${col} × ${row}`}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onPointerEnter={() => {
                                        setHoverRows(row);
                                        setHoverCols(col);
                                    }}
                                    onClick={() => pick(row, col)}
                                />
                            );
                        })}
                    </div>
                </div>
            ) : null}
        </div>
    );
}
