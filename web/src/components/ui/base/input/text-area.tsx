import { useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type KeyboardEventHandler } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import type { InputStatus, InputVariant } from "./input";

/**
 * TextArea — Celadon 多行文本域（零 AntD 依赖）。
 *
 * 用途：替代 AntD Input.TextArea，支持 autoSize、allowClear、showCount、status、onPressEnter。
 * token：同 Input 族，全部消费语义变量。
 */
const VARIANT_CLASS: Record<InputVariant, string> = {
    outlined: "border border-border bg-background hover:border-foreground/30 focus-within:border-[var(--control-focus-ring)] focus-within:ring-2 focus-within:ring-ring/25",
    filled: "border border-transparent bg-surface-secondary hover:bg-surface-hover focus-within:border-[var(--control-focus-ring)] focus-within:bg-background",
    borderless: "border border-transparent bg-transparent",
};

const STATUS_CLASS: Record<InputStatus, string> = {
    error: "border-[var(--status-error)] focus-within:border-[var(--status-error)] focus-within:ring-[color-mix(in_srgb,var(--status-error)_22%,transparent)]",
    warning: "border-[var(--status-warning)] focus-within:border-[var(--status-warning)] focus-within:ring-[color-mix(in_srgb,var(--status-warning)_22%,transparent)]",
};

export interface TextAreaProps extends ComponentPropsWithRef<"textarea"> {
    autoSize?: boolean | { minRows?: number; maxRows?: number };
    allowClear?: boolean;
    showCount?: boolean;
    status?: InputStatus;
    variant?: InputVariant;
    onPressEnter?: KeyboardEventHandler<HTMLTextAreaElement>;
}

export function TextArea({
    autoSize = false,
    allowClear = false,
    showCount = false,
    status,
    variant = "outlined",
    onPressEnter,
    onKeyDown,
    onChange,
    value,
    defaultValue,
    disabled,
    maxLength,
    rows,
    className,
    style,
    ref,
    ...props
}: TextAreaProps) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue === undefined ? "" : String(defaultValue));
    const isControlled = value !== undefined;
    const currentValue = isControlled ? String(value ?? "") : uncontrolledValue;

    const assignRef = (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref && "current" in ref) (ref as { current: HTMLTextAreaElement | null }).current = node;
    };

    useLayoutEffect(() => {
        if (!autoSize || !innerRef.current) return;
        const el = innerRef.current;
        el.style.height = "auto";
        const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
        const paddingY = (Number.parseFloat(getComputedStyle(el).paddingTop) || 0) + (Number.parseFloat(getComputedStyle(el).paddingBottom) || 0);
        const minRows = typeof autoSize === "object" ? autoSize.minRows ?? 1 : 1;
        const maxRows = typeof autoSize === "object" ? autoSize.maxRows : undefined;
        const minHeight = minRows * lineHeight + paddingY;
        const maxHeight = maxRows ? maxRows * lineHeight + paddingY : Number.POSITIVE_INFINITY;
        const next = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight));
        el.style.height = `${next}px`;
        el.style.overflowY = maxRows && el.scrollHeight > maxHeight ? "auto" : "hidden";
    }, [autoSize, currentValue]);

    const handleChange: React.ChangeEventHandler<HTMLTextAreaElement> = (event) => {
        if (!isControlled) setUncontrolledValue(event.target.value);
        onChange?.(event);
    };

    const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = (event) => {
        if (event.key === "Enter" && onPressEnter && !event.nativeEvent.isComposing) {
            onPressEnter(event);
        }
        onKeyDown?.(event);
    };

    const handleClear = () => {
        const el = innerRef.current;
        if (!isControlled) setUncontrolledValue("");
        if (el) {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
            if (setter) {
                setter.call(el, "");
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.focus();
                return;
            }
        }
        onChange?.({
            target: Object.assign(el ?? document.createElement("textarea"), { value: "" }),
            currentTarget: Object.assign(el ?? document.createElement("textarea"), { value: "" }),
        } as unknown as React.ChangeEvent<HTMLTextAreaElement>);
    };

    const resolvedRows = rows ?? (typeof autoSize === "object" ? autoSize.minRows : undefined);

    if (!allowClear && !showCount) {
        return (
            <textarea
                ref={assignRef}
                data-slot="textarea"
                data-status={status}
                rows={resolvedRows}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                style={style}
                className={cn(
                    "w-full min-w-0 rounded-[var(--r-md)] px-2.5 py-2 text-caption leading-5 text-foreground outline-none transition-[border-color,background-color,box-shadow] motion-reduce:transition-none",
                    "placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
                    VARIANT_CLASS[variant],
                    status && STATUS_CLASS[status],
                    className,
                )}
                {...props}
            />
        );
    }

    return (
        <div
            data-slot="textarea"
            data-status={status}
            className={cn(
                "relative flex w-full min-w-0 flex-col rounded-[var(--r-md)] transition-[border-color,background-color,box-shadow] motion-reduce:transition-none",
                VARIANT_CLASS[variant],
                status && STATUS_CLASS[status],
                disabled && "cursor-not-allowed opacity-50",
            )}
        >
            <textarea
                ref={assignRef}
                rows={resolvedRows}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                style={style}
                className={cn(
                    "w-full min-w-0 bg-transparent px-2.5 py-2 text-caption leading-5 text-foreground outline-none",
                    allowClear && "pr-8",
                    "placeholder:text-muted-foreground disabled:cursor-not-allowed",
                    className,
                )}
                {...props}
            />
            {allowClear && currentValue.length > 0 && !disabled ? (
                <button
                    type="button"
                    aria-label="清空"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleClear}
                    className="absolute top-2 right-2 flex cursor-pointer items-center justify-center rounded-sm p-0.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                >
                    <X className="size-3.5" aria-hidden />
                </button>
            ) : null}
            {showCount ? (
                <span className="self-end px-2.5 pb-1.5 text-xs tabular-nums text-muted-foreground">
                    {currentValue.length}
                    {maxLength !== undefined ? `/${maxLength}` : ""}
                </span>
            ) : null}
        </div>
    );
}
