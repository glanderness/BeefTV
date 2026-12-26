import { useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type KeyboardEventHandler, type ReactNode } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import type { InputSize, InputStatus, InputVariant } from "./input";
import "./input.css";

/**
 * TextArea — Celadon 多行文本域（零 AntD 依赖）。
 *
 * 用途：替代 AntD Input.TextArea，支持 autoSize、allowClear、showCount、status、onPressEnter。
 * token：几何与配色在 input.css（@layer components）中消费语义变量。
 */
export interface TextAreaProps extends ComponentPropsWithRef<"textarea"> {
    autoSize?: boolean | { minRows?: number; maxRows?: number };
    allowClear?: boolean | { clearIcon?: ReactNode };
    showCount?: boolean;
    size?: InputSize;
    status?: InputStatus;
    variant?: InputVariant;
    onPressEnter?: KeyboardEventHandler<HTMLTextAreaElement>;
    textareaClassName?: string;
}

export function TextArea({
    autoSize = false,
    allowClear = false,
    showCount = false,
    size = "md",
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
    textareaClassName,
    style,
    ref,
    ...props
}: TextAreaProps) {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue === undefined ? "" : String(defaultValue));
    const isControlled = value !== undefined;
    const currentValue = isControlled ? String(value ?? "") : uncontrolledValue;
    const clearEnabled = Boolean(allowClear);
    const customClearIcon = typeof allowClear === "object" && allowClear !== null ? allowClear.clearIcon : undefined;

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

    if (!clearEnabled && !showCount) {
        return (
            <textarea
                ref={assignRef}
                data-slot="textarea"
                data-size={size}
                data-variant={variant}
                data-status={status}
                rows={resolvedRows}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                style={style}
                className={cn(className, textareaClassName)}
                {...props}
            />
        );
    }

    return (
        <div
            data-slot="textarea"
            data-size={size}
            data-variant={variant}
            data-status={status}
            data-clearable={clearEnabled ? "true" : undefined}
            data-disabled={disabled || undefined}
            style={style}
            className={className}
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
                className={textareaClassName}
                {...props}
            />
            {clearEnabled && currentValue.length > 0 && !disabled ? (
                <button
                    type="button"
                    data-slot="input-clear"
                    data-textarea-clear="true"
                    aria-label="清空"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleClear}
                    style={{ position: "absolute", top: 8, right: 8 }}
                >
                    {customClearIcon ?? <X className="size-3.5" aria-hidden />}
                </button>
            ) : null}
            {showCount ? (
                <span data-slot="textarea-count">
                    {currentValue.length}
                    {maxLength !== undefined ? `/${maxLength}` : ""}
                </span>
            ) : null}
        </div>
    );
}
