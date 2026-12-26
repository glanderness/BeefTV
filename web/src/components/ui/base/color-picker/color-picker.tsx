import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Popover } from "@/components/ui/base/popover";
import { cn } from "@/lib/utils";
import "./color-picker.css";

export interface ColorValue {
    toHexString: () => string;
}

export interface ColorPickerProps {
    value?: string;
    defaultValue?: string;
    disabled?: boolean;
    disabledAlpha?: boolean;
    size?: "small" | "middle" | "large";
    onChange?: (value: ColorValue, hex: string) => void;
    "aria-label"?: string;
    className?: string;
    style?: CSSProperties;
}

interface Hsva {
    h: number;
    s: number;
    v: number;
    a: number;
}

const PRESET_SWATCHES = [
    "#000000", "#302D26", "#585858", "#A3A3A3",
    "#F5F5F5", "#FFFFFF", "#CF2525", "#D97706",
    "#FBBF24", "#16A34A", "#0EA5E9", "#2563EB",
    "#6366F1", "#8B5CF6", "#EC4899", "#14B8A6",
];

function clamp(val: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, val));
}

function normalizeHex(raw: string): string | null {
    const trimmed = raw.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
        return `#${trimmed[0]}${trimmed[0]}${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}`.toLowerCase();
    }
    if (/^[0-9a-fA-F]{6}$/.test(trimmed) || /^[0-9a-fA-F]{8}$/.test(trimmed)) {
        return `#${trimmed.toLowerCase()}`;
    }
    return null;
}

function hexToHsva(hex: string): Hsva {
    const normalized = normalizeHex(hex) ?? "#000000";
    const r = Number.parseInt(normalized.slice(1, 3), 16) / 255;
    const g = Number.parseInt(normalized.slice(3, 5), 16) / 255;
    const b = Number.parseInt(normalized.slice(5, 7), 16) / 255;
    const a = normalized.length === 9 ? Number.parseInt(normalized.slice(7, 9), 16) / 255 : 1;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d !== 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
        else if (max === g) h = ((b - r) / d + 2) * 60;
        else h = ((r - g) / d + 4) * 60;
    }
    const s = max === 0 ? 0 : d / max;
    return { h, s, v: max, a };
}

function hsvaToHex({ h, s, v, a }: Hsva, disabledAlpha: boolean): string {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];

    const toByte = (n: number) => Math.round(clamp(n, 0, 1) * 255).toString(16).padStart(2, "0");
    const base = `#${toByte(r + m)}${toByte(g + m)}${toByte(b + m)}`;
    if (!disabledAlpha && a < 0.999) {
        return `${base}${toByte(a)}`;
    }
    return base;
}

function createColorValue(hex: string): ColorValue {
    return { toHexString: () => hex };
}

export function ColorPicker(rawProps: ColorPickerProps) {
    const {
        value: controlledValue,
        defaultValue = "#000000",
        disabled = false,
        disabledAlpha = false,
        size = "middle",
        onChange,
        "aria-label": ariaLabel,
        className,
        style,
    } = rawProps;

    const isControlled = Object.prototype.hasOwnProperty.call(rawProps, "value");
    const [uncontrolledHex, setUncontrolledHex] = useState<string>(() => normalizeHex(defaultValue) ?? "#000000");
    const currentHex = isControlled ? (normalizeHex(controlledValue ?? "#000000") ?? "#000000") : uncontrolledHex;
    const [open, setOpen] = useState(false);
    const [hsva, setHsva] = useState<Hsva>(() => hexToHsva(currentHex));
    const [hexDraft, setHexDraft] = useState(currentHex);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const draggingRef = useRef(false);

    useEffect(() => {
        setHexDraft(currentHex);
        setHsva((prev) => {
            const next = hexToHsva(currentHex);
            // Preserve hue when color becomes grayscale.
            return next.s === 0 ? { ...next, h: prev.h } : next;
        });
    }, [currentHex]);

    const emitHex = (rawHex: string, nextHsva?: Hsva) => {
        const nextHex = disabledAlpha && rawHex.length === 9 ? rawHex.slice(0, 7) : rawHex;
        if (nextHsva) setHsva(disabledAlpha ? { ...nextHsva, a: 1 } : nextHsva);
        setHexDraft(nextHex);
        if (!isControlled) setUncontrolledHex(nextHex);
        onChange?.(createColorValue(nextHex), nextHex);
    };

    const updateFromPanel = (clientX: number, clientY: number) => {
        const panel = panelRef.current;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const s = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const v = clamp(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1);
        const nextHsva: Hsva = { ...hsva, s, v };
        emitHex(hsvaToHex(nextHsva, disabledAlpha), nextHsva);
    };

    const handlePanelPointerDown = (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        event.preventDefault();
        panelRef.current?.focus({ preventScroll: true });
        draggingRef.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        updateFromPanel(event.clientX, event.clientY);
    };

    const handlePanelPointerMove = (event: PointerEvent<HTMLDivElement>) => {
        if (!draggingRef.current) return;
        updateFromPanel(event.clientX, event.clientY);
    };

    const handlePanelPointerUp = (event: PointerEvent<HTMLDivElement>) => {
        draggingRef.current = false;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.shiftKey ? 0.1 : 0.02;
        let nextS = hsva.s;
        let nextV = hsva.v;
        if (event.key === "ArrowLeft") nextS = clamp(hsva.s - step, 0, 1);
        else if (event.key === "ArrowRight") nextS = clamp(hsva.s + step, 0, 1);
        else if (event.key === "ArrowUp") nextV = clamp(hsva.v + step, 0, 1);
        else if (event.key === "ArrowDown") nextV = clamp(hsva.v - step, 0, 1);
        else return;
        event.preventDefault();
        const nextHsva = { ...hsva, s: nextS, v: nextV };
        emitHex(hsvaToHex(nextHsva, disabledAlpha), nextHsva);
    };

    const alphaPercent = Math.round(hsva.a * 100);
    const panelContent = (
        <div data-slot="color-picker">
            <div
                ref={panelRef}
                data-slot="color-picker-panel"
                role="application"
                tabIndex={0}
                aria-label="饱和度与明度面板"
                style={{ backgroundColor: `hsl(${hsva.h}, 100%, 50%)` }}
                onPointerDown={handlePanelPointerDown}
                onPointerMove={handlePanelPointerMove}
                onPointerUp={handlePanelPointerUp}
                onPointerCancel={handlePanelPointerUp}
                onKeyDown={handlePanelKeyDown}
            >
                <div data-slot="color-picker-panel-overlay" />
                <span
                    data-slot="color-picker-thumb"
                    style={{ left: `${hsva.s * 100}%`, top: `${(1 - hsva.v) * 100}%`, backgroundColor: currentHex }}
                    aria-hidden="true"
                />
            </div>

            <input
                type="range"
                data-slot="color-picker-slider"
                data-kind="hue"
                aria-label="色相"
                min={0}
                max={360}
                value={Math.round(hsva.h)}
                onChange={(event) => {
                    const nextHsva = { ...hsva, h: Number(event.target.value) };
                    emitHex(hsvaToHex(nextHsva, disabledAlpha), nextHsva);
                }}
            />

            {!disabledAlpha ? (
                <input
                    type="range"
                    data-slot="color-picker-slider"
                    data-kind="alpha"
                    aria-label="不透明度"
                    min={0}
                    max={100}
                    value={alphaPercent}
                    style={{
                        background: `linear-gradient(to right, transparent, ${hsvaToHex({ ...hsva, a: 1 }, true)})`,
                    }}
                    onChange={(event) => {
                        const nextHsva = { ...hsva, a: Number(event.target.value) / 100 };
                        emitHex(hsvaToHex(nextHsva, false), nextHsva);
                    }}
                />
            ) : null}

            <div data-slot="color-picker-hex-row">
                <input
                    type="text"
                    data-slot="color-picker-hex-input"
                    aria-label="颜色色码"
                    value={hexDraft}
                    onChange={(event) => {
                        const next = event.target.value;
                        setHexDraft(next);
                        const normalized = normalizeHex(next);
                        if (normalized) {
                            emitHex(normalized, hexToHsva(normalized));
                        }
                    }}
                    onBlur={() => {
                        const normalized = normalizeHex(hexDraft);
                        if (normalized) emitHex(normalized, hexToHsva(normalized));
                        else setHexDraft(currentHex);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            const normalized = normalizeHex(hexDraft);
                            if (normalized) emitHex(normalized, hexToHsva(normalized));
                            else setHexDraft(currentHex);
                        }
                    }}
                />
            </div>

            <div data-slot="color-picker-presets">
                {PRESET_SWATCHES.map((swatch) => (
                    <button
                        key={swatch}
                        type="button"
                        data-slot="color-picker-preset"
                        aria-label={`选择颜色 ${swatch}`}
                        style={{ backgroundColor: swatch }}
                        onClick={() => {
                            const next = hexToHsva(swatch);
                            emitHex(swatch.toLowerCase(), next.s === 0 ? { ...next, h: hsva.h } : next);
                        }}
                    />
                ))}
            </div>
        </div>
    );

    return (
        <Popover
            open={disabled ? false : open}
            onOpenChange={(nextOpen) => {
                if (!disabled) setOpen(nextOpen);
            }}
            trigger="click"
            placement="bottomLeft"
            content={open ? panelContent : null}
        >
            <button
                type="button"
                data-slot="color-picker-trigger"
                data-size={size}
                disabled={disabled}
                aria-label={ariaLabel ?? "选择颜色"}
                aria-expanded={disabled ? false : open}
                className={cn(className)}
                style={style}
            >
                <span data-slot="color-picker-swatch" style={{ backgroundColor: currentHex }} />
            </button>
        </Popover>
    );
}
