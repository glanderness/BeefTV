import { useEffect, useState, type FocusEventHandler, type KeyboardEventHandler, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { cn } from "@/lib/utils";
import type { InputSize, InputStatus } from "./input";

/**
 * InputNumber — Celadon 数字输入框（零 AntD 依赖）。
 *
 * 用途：替代 AntD InputNumber。支持自由输入中间态（如 "-"、"1."）、
 *   失焦/回车按 min/max/precision 裁剪取整、方向键与步进按钮调节。
 * token：背景 `bg-background`、边框 `border-border`、焦点 `ring-ring/25`、
 *   错误/警告 `--status-error` / `--status-warning`、数字 `tabular-nums`。
 */
const SIZE_CLASS: Record<InputSize, string> = {
    sm: "h-7 text-xs rounded-[var(--r-md)]",
    md: "h-8 text-caption rounded-[var(--r-md)]",
    lg: "h-9 text-sm rounded-[var(--r-lg)]",
};

export interface InputNumberProps {
    id?: string;
    value?: number | null;
    defaultValue?: number | null;
    onChange?: (value: number | null) => void;
    min?: number;
    max?: number;
    step?: number;
    precision?: number;
    controls?: boolean;
    size?: InputSize;
    status?: InputStatus;
    prefix?: ReactNode;
    suffix?: ReactNode;
    addonAfter?: ReactNode;
    formatter?: (value: string | number | undefined) => string;
    parser?: (displayValue: string | undefined) => string | number;
    disabled?: boolean;
    placeholder?: string;
    className?: string;
    "aria-label"?: string;
    onBlur?: FocusEventHandler<HTMLInputElement>;
    onFocus?: FocusEventHandler<HTMLInputElement>;
    onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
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

export function InputNumber({
    id,
    value: valueProp,
    defaultValue = null,
    onChange,
    min,
    max,
    step = 1,
    precision,
    controls = true,
    size = "md",
    status,
    prefix,
    suffix,
    addonAfter,
    formatter,
    parser,
    disabled = false,
    placeholder,
    className,
    "aria-label": ariaLabel,
    onBlur,
    onFocus,
    onKeyDown,
}: InputNumberProps) {
    const controlled = valueProp !== undefined;
    const [innerValue, setInnerValue] = useState<number | null>(defaultValue);
    const value = controlled ? valueProp : innerValue;
    const [draft, setDraft] = useState(() => formatNumber(value, precision, formatter));
    const [focused, setFocused] = useState(false);

    useEffect(() => {
        if (!focused) setDraft(formatNumber(value, precision, formatter));
    }, [focused, formatter, precision, value]);

    const commitNumeric = (next: number | null) => {
        const resolved = next === null ? null : clampAndRound(next, min, max, precision);
        if (!controlled) setInnerValue(resolved);
        onChange?.(resolved);
        setDraft(formatNumber(resolved, precision, formatter));
    };

    const parseRaw = (text: string): number | null => {
        const cleaned = parser ? String(parser(text)) : text.trim();
        if (cleaned === "" || cleaned === "-" || cleaned === "." || cleaned === "-.") return null;
        const parsed = Number(cleaned);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const stepBy = (dir: 1 | -1) => {
        if (disabled) return;
        const base = value ?? min ?? 0;
        const dec = Math.max(precision ?? 0, (String(step).split(".")[1]?.length ?? 0), (String(base).split(".")[1]?.length ?? 0));
        const factor = 10 ** dec;
        const raw = Math.round((base + dir * step) * factor) / factor;
        commitNumeric(raw);
    };

    const handleChange: React.ChangeEventHandler<HTMLInputElement> = (event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = parseRaw(text);
        if (text.trim() === "") {
            if (!controlled) setInnerValue(null);
            onChange?.(null);
            return;
        }
        if (parsed !== null && !text.endsWith(".")) {
            if (!controlled) setInnerValue(parsed);
            onChange?.(parsed);
        }
    };

    const handleFocus: FocusEventHandler<HTMLInputElement> = (event) => {
        setFocused(true);
        onFocus?.(event);
    };

    const handleBlur: FocusEventHandler<HTMLInputElement> = (event) => {
        setFocused(false);
        const trimmed = draft.trim();
        if (trimmed === "") {
            commitNumeric(null);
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
            if (draft.trim() === "") commitNumeric(null);
            else if (parsed !== null) commitNumeric(parsed);
        }
        onKeyDown?.(event);
    };

    const core = (
        <div
            data-slot="input-number"
            data-status={status}
            data-disabled={disabled || undefined}
            className={cn(
                "group/num flex w-28 min-w-0 items-center overflow-hidden border border-border bg-background text-foreground transition-[border-color,box-shadow] motion-reduce:transition-none",
                "hover:border-foreground/30 focus-within:border-[var(--control-focus-ring)] focus-within:ring-2 focus-within:ring-ring/25",
                SIZE_CLASS[size],
                status === "error" && "border-[var(--status-error)] focus-within:border-[var(--status-error)] focus-within:ring-[color-mix(in_srgb,var(--status-error)_22%,transparent)]",
                status === "warning" && "border-[var(--status-warning)] focus-within:border-[var(--status-warning)] focus-within:ring-[color-mix(in_srgb,var(--status-warning)_22%,transparent)]",
                addonAfter && "rounded-r-none",
                disabled && "cursor-not-allowed opacity-50",
                className,
            )}
        >
            {prefix ? <span className="flex shrink-0 items-center pl-2 text-muted-foreground">{prefix}</span> : null}
            <input
                id={id}
                type="text"
                inputMode="decimal"
                role="spinbutton"
                aria-label={ariaLabel}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuenow={value ?? undefined}
                disabled={disabled}
                placeholder={placeholder}
                value={draft}
                onChange={handleChange}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
                className="h-full min-w-0 flex-1 bg-transparent px-2 tabular-nums text-inherit outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
            />
            {suffix ? <span className="flex shrink-0 items-center pr-1.5 text-muted-foreground">{suffix}</span> : null}
            {controls && !disabled ? (
                <div className="flex h-full w-5 shrink-0 flex-col border-l border-border/70">
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label="增加"
                        disabled={max !== undefined && value !== null && value !== undefined && value >= max}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepBy(1)}
                        className="flex flex-1 cursor-pointer items-center justify-center border-b border-border/70 text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
                    >
                        <ChevronUp className="size-2.5" aria-hidden />
                    </button>
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label="减少"
                        disabled={min !== undefined && value !== null && value !== undefined && value <= min}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepBy(-1)}
                        className="flex flex-1 cursor-pointer items-center justify-center text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
                    >
                        <ChevronDown className="size-2.5" aria-hidden />
                    </button>
                </div>
            ) : null}
        </div>
    );

    if (!addonAfter) return core;

    return (
        <div className="inline-flex min-w-0 items-stretch">
            {core}
            <span className="inline-flex shrink-0 items-center rounded-r-[var(--r-md)] border border-l-0 border-border bg-surface-secondary px-2 text-caption text-muted-foreground">
                {addonAfter}
            </span>
        </div>
    );
}
