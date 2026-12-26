import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./slider.css";

export interface SliderTooltipProps {
    open?: boolean;
    formatter?: ((value?: number) => ReactNode) | null;
}

export interface SliderProps {
    min?: number;
    max?: number;
    step?: number;
    value?: number;
    defaultValue?: number;
    disabled?: boolean;
    className?: string;
    style?: CSSProperties;
    tooltip?: SliderTooltipProps;
    ariaLabelForHandle?: string;
    ariaValueTextFormatterForHandle?: (value?: number) => string;
    "aria-label"?: string;
    onChange?: (value: number) => void;
    onChangeComplete?: (value: number) => void;
}

function clamp(value: number, min: number, max: number): number {
    if (Number.isNaN(value)) return min;
    return Math.min(max, Math.max(min, value));
}

export function Slider(rawProps: SliderProps) {
    const {
        min = 0,
        max = 100,
        step = 1,
        value: controlledValue,
        defaultValue,
        disabled = false,
        className,
        style,
        tooltip,
        ariaLabelForHandle,
        ariaValueTextFormatterForHandle,
        "aria-label": ariaLabel,
        onChange,
        onChangeComplete,
    } = rawProps;

    const isControlled = Object.prototype.hasOwnProperty.call(rawProps, "value");
    const [uncontrolledValue, setUncontrolledValue] = useState(() => clamp(defaultValue ?? min, min, max));
    const currentValue = clamp(isControlled ? (controlledValue ?? min) : uncontrolledValue, min, max);
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const [dragging, setDragging] = useState(false);

    const pointerDownRef = useRef(false);
    const dragDirtyRef = useRef(false);
    const latestValueRef = useRef(currentValue);
    latestValueRef.current = currentValue;
    const onChangeCompleteRef = useRef(onChangeComplete);
    onChangeCompleteRef.current = onChangeComplete;

    useEffect(() => {
        if (!dragging) return;
        const finishDrag = () => {
            if (!pointerDownRef.current) return;
            const shouldCommit = dragDirtyRef.current;
            pointerDownRef.current = false;
            dragDirtyRef.current = false;
            setDragging(false);
            if (shouldCommit) {
                onChangeCompleteRef.current?.(latestValueRef.current);
            }
        };
        window.addEventListener("pointerup", finishDrag);
        window.addEventListener("pointercancel", finishDrag);
        window.addEventListener("blur", finishDrag);
        return () => {
            window.removeEventListener("pointerup", finishDrag);
            window.removeEventListener("pointercancel", finishDrag);
            window.removeEventListener("blur", finishDrag);
        };
    }, [dragging]);

    const span = max - min;
    const percent = span > 0 ? clamp(((currentValue - min) / span) * 100, 0, 100) : 0;

    const tooltipDisabled = tooltip?.open === false || tooltip?.formatter === null;
    const showTooltip = !disabled && !tooltipDisabled && (tooltip?.open === true || hovered || focused || dragging);
    const tooltipContent = tooltip?.formatter ? tooltip.formatter(currentValue) : String(currentValue);

    const resolvedAriaLabel = ariaLabelForHandle ?? ariaLabel;
    const resolvedAriaValueText = ariaValueTextFormatterForHandle
        ? ariaValueTextFormatterForHandle(currentValue)
        : undefined;

    return (
        <div
            data-slot="slider"
            data-disabled={disabled ? "true" : undefined}
            data-dragging={dragging ? "true" : undefined}
            className={cn(className)}
            style={style}
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
        >
            <div data-slot="slider-rail" aria-hidden="true">
                <div data-slot="slider-track" style={{ width: `${percent}%` }} />
            </div>
            <input
                type="range"
                data-slot="slider-input"
                min={min}
                max={max}
                step={step}
                value={currentValue}
                disabled={disabled}
                aria-label={resolvedAriaLabel}
                aria-valuenow={currentValue}
                aria-valuetext={resolvedAriaValueText}
                onPointerDown={(event) => {
                    if (disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
                    pointerDownRef.current = true;
                    dragDirtyRef.current = false;
                    setDragging(true);
                }}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onChange={(event) => {
                    const next = clamp(Number(event.target.value), min, max);
                    latestValueRef.current = next;
                    if (!isControlled) {
                        setUncontrolledValue(next);
                    }
                    onChange?.(next);
                    // 键盘操作（ArrowLeft/ArrowRight 等）立即提交；指针拖拽在 pointerup 时提交。
                    if (pointerDownRef.current) {
                        dragDirtyRef.current = true;
                    } else {
                        onChangeComplete?.(next);
                    }
                }}
            />
            <span
                data-slot="slider-handle"
                style={{ left: `${percent}%` }}
                aria-hidden="true"
            />
            {showTooltip ? (
                <span
                    data-slot="slider-tooltip"
                    style={{ left: `${percent}%` }}
                    aria-hidden="true"
                >
                    {tooltipContent}
                </span>
            ) : null}
        </div>
    );
}
