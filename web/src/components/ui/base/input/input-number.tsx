import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEventHandler, type KeyboardEventHandler, type ReactNode, type Ref } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import type { InputSize, InputStatus, InputVariant } from "./input";
import "./input.css";

/**
 * InputNumber — Celadon 数字输入框（零 AntD 依赖）。
 *
 * 用途：替代 AntD InputNumber。支持自由输入中间态（如 "-"、"1."）、
 *   失焦/回车按 min/max/precision 裁剪取整、方向键与步进按钮调节。
 * token：几何与配色在 input.css（@layer components）中消费语义变量。
 */
export interface InputNumberProps<T extends number = number> {
    id?: string;
    name?: string;
    value?: T | null;
    defaultValue?: T | null;
    onChange?: (value: T | null) => void;
    onStep?: (value: T, info: { offset: number | string; type: "up" | "down" }) => void;
    changeOnWheel?: boolean;
    changeOnBlur?: boolean;
    min?: number;
    max?: number;
    step?: number;
    precision?: number;
    controls?: boolean;
    size?: InputSize;
    variant?: InputVariant;
    status?: InputStatus;
    prefix?: ReactNode;
    suffix?: ReactNode;
    addonBefore?: ReactNode;
    addonAfter?: ReactNode;
    formatter?: (value: string | number | undefined) => string;
    parser?: (displayValue: string | undefined) => string | number;
    disabled?: boolean;
    readOnly?: boolean;
    autoFocus?: boolean;
    tabIndex?: number;
    placeholder?: string;
    className?: string;
    style?: CSSProperties;
    styles?: { input?: CSSProperties; root?: CSSProperties };
    title?: string;
    "aria-label"?: string;
    "aria-describedby"?: string;
    "data-testid"?: string;
    onBlur?: FocusEventHandler<HTMLInputElement>;
    onFocus?: FocusEventHandler<HTMLInputElement>;
    onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
    onPressEnter?: KeyboardEventHandler<HTMLInputElement>;
    ref?: Ref<HTMLInputElement>;
}

function clampAndRound(raw: number, min?: number, max?: number, precision?: number): number {
    let next = raw;
    if (precision !== undefined) {
        const factor = 10 ** precision;
        next = Math.round(next * factor) / factor;
    }
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    return next;
}

function formatNumber(val: number | null | undefined, precision?: number, formatter?: InputNumberProps["formatter"]): string {
    if (val === null || val === undefined || Number.isNaN(val)) return "";
    const base = precision !== undefined ? val.toFixed(precision) : String(val);
    return formatter ? formatter(base) : base;
}

export function InputNumber<T extends number = number>({
    id,
    name,
    value: valueProp,
    defaultValue = null,
    onChange,
    onStep,
    changeOnWheel: _changeOnWheel,
    changeOnBlur: _changeOnBlur,
    min,
    max,
    step = 1,
    precision,
    controls = true,
    size = "md",
    variant = "outlined",
    status,
    prefix,
    suffix,
    addonBefore,
    addonAfter,
    formatter,
    parser,
    disabled = false,
    readOnly = false,
    autoFocus,
    tabIndex,
    placeholder,
    className,
    style,
    styles,
    title,
    "aria-label": ariaLabel,
    "aria-describedby": ariaDescribedBy,
    "data-testid": dataTestId,
    onBlur,
    onFocus,
    onKeyDown,
    onPressEnter,
    ref,
}: InputNumberProps<T>) {
    const controlledRef = useRef(valueProp !== undefined);
    if (valueProp !== undefined) controlledRef.current = true;
    const controlled = controlledRef.current;
    const [innerValue, setInnerValue] = useState<number | null>(defaultValue);
    const value: number | null = controlled ? (valueProp ?? null) : innerValue;
    const [draft, setDraft] = useState(() => formatNumber(value, precision, formatter));
    const [focused, setFocused] = useState(false);
    const emittedNullRef = useRef(false);

    useLayoutEffect(() => {
        if (!focused) setDraft(formatNumber(value, precision, formatter));
    }, [focused, formatter, precision, value]);

    const commitNumeric = (next: number | null) => {
        const resolved = next === null ? null : clampAndRound(next, min, max, precision);
        if (!controlled) setInnerValue(resolved as T | null);
        onChange?.(resolved as T | null);
        setDraft(formatNumber(resolved, precision, formatter));
        return resolved;
    };

    const parseRaw = (text: string): number | null => {
        const cleaned = parser ? String(parser(text)) : text.trim();
        if (cleaned === "" || cleaned === "-" || cleaned === "." || cleaned === "-.") return null;
        const parsed = Number(cleaned);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const stepBy = (dir: 1 | -1) => {
        if (disabled || readOnly) return;
        const base = value ?? min ?? 0;
        const dec = Math.max(precision ?? 0, (String(step).split(".")[1]?.length ?? 0), (String(base).split(".")[1]?.length ?? 0));
        const factor = 10 ** dec;
        const raw = Math.round((base + dir * step) * factor) / factor;
        emittedNullRef.current = false;
        const resolved = commitNumeric(raw);
        if (resolved !== null && resolved !== value) {
            onStep?.(resolved as T, { offset: step, type: dir === 1 ? "up" : "down" });
        }
    };

    const handleChange: React.ChangeEventHandler<HTMLInputElement> = (event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = parseRaw(text);
        if (text.trim() === "") {
            setInnerValue(null);
            emittedNullRef.current = true;
            onChange?.(null);
            return;
        }
        emittedNullRef.current = false;
        if (parsed !== null && !text.endsWith(".")) {
            if (!controlled) setInnerValue(parsed as T);
            onChange?.(parsed as T);
        }
    };

    const handleFocus: FocusEventHandler<HTMLInputElement> = (event) => {
        setFocused(true);
        emittedNullRef.current = false;
        onFocus?.(event);
    };

    const handleBlur: FocusEventHandler<HTMLInputElement> = (event) => {
        setFocused(false);
        const trimmed = draft.trim();
        if (trimmed === "") {
            if (value !== null && !emittedNullRef.current) commitNumeric(null);
            else setDraft(formatNumber(value, precision, formatter));
            emittedNullRef.current = false;
        } else {
            const parsed = parseRaw(trimmed);
            if (parsed !== null) commitNumeric(parsed);
            else setDraft(formatNumber(value, precision, formatter));
        }
        onBlur?.(event);
    };

    const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = (event) => {
        if (event.key === "ArrowUp") {
            event.preventDefault();
            stepBy(1);
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            stepBy(-1);
        } else if (event.key === "Enter") {
            const parsed = parseRaw(draft);
            if (draft.trim() === "") {
                if (value !== null && !emittedNullRef.current) commitNumeric(null);
            } else if (parsed !== null) {
                commitNumeric(parsed);
            }
            if (onPressEnter && !event.nativeEvent.isComposing) onPressEnter(event);
        }
        onKeyDown?.(event);
    };

    const hasAddons = Boolean(addonBefore || addonAfter);
    const core = (
        <div
            data-slot="input-number"
            data-size={size}
            data-variant={variant}
            data-status={status}
            data-disabled={disabled || undefined}
            data-has-addon-before={addonBefore ? "true" : undefined}
            data-has-addon-after={addonAfter ? "true" : undefined}
            title={title}
            style={hasAddons ? styles?.root : (styles?.root ? { ...styles.root, ...style } : style)}
            className={hasAddons ? undefined : className}
        >
            {prefix ? <span data-slot="input-prefix" style={{ paddingLeft: 8 }}>{prefix}</span> : null}
            <input
                ref={ref}
                id={id}
                name={name}
                type="text"
                inputMode="decimal"
                role="spinbutton"
                aria-label={ariaLabel}
                aria-describedby={ariaDescribedBy}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={value ?? undefined}
                data-testid={dataTestId}
                disabled={disabled}
                readOnly={readOnly}
                autoFocus={autoFocus}
                tabIndex={tabIndex}
                placeholder={placeholder}
                value={draft}
                style={styles?.input}
                onChange={handleChange}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
            />
            {suffix ? <span data-slot="input-suffix" style={{ paddingRight: 6 }}>{suffix}</span> : null}
            {controls && !disabled && !readOnly ? (
                <div data-slot="input-number-stepper">
                    <button
                        type="button"
                        data-slot="input-number-step"
                        tabIndex={-1}
                        aria-label="增加"
                        disabled={max !== undefined && value !== null && value !== undefined && value >= max}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepBy(1)}
                    >
                        <ChevronUp className="size-2.5" aria-hidden />
                    </button>
                    <button
                        type="button"
                        data-slot="input-number-step"
                        tabIndex={-1}
                        aria-label="减少"
                        disabled={min !== undefined && value !== null && value !== undefined && value <= min}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepBy(-1)}
                    >
                        <ChevronDown className="size-2.5" aria-hidden />
                    </button>
                </div>
            ) : null}
        </div>
    );

    if (!hasAddons) return core;

    return (
        <div data-slot="input-number-group" className={className} style={style}>
            {addonBefore ? <span data-slot="input-addon" data-side="before">{addonBefore}</span> : null}
            {core}
            {addonAfter ? <span data-slot="input-addon" data-side="after">{addonAfter}</span> : null}
        </div>
    );
}
