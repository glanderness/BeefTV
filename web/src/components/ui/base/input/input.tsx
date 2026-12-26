import { useRef, useState, type ComponentPropsWithRef, type KeyboardEventHandler, type ReactNode } from "react";
import { Eye, EyeOff, Loader2, Search, X } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Input / PasswordInput / SearchInput — Celadon 单行输入框族（零 AntD 依赖）。
 *
 * 用途：替代 AntD Input、Input.Password、Input.Search。
 * token：背景 `bg-background` / `bg-surface-secondary`、边框 `border-border` /
 *   `focus-within:border-[var(--control-focus-ring)]`、文字 `text-foreground`、
 *   占位符 `text-muted-foreground`、错误/警告 `--status-error` / `--status-warning`。
 * 对标：AntD Input、macOS TextField。
 * 明暗：全部走语义 token，深浅双主题自动适配。
 */
export type InputSize = "sm" | "md" | "lg";
export type InputVariant = "outlined" | "filled" | "borderless";
export type InputStatus = "error" | "warning";

const INPUT_SIZE_CLASS: Record<InputSize, string> = {
    sm: "h-7 text-xs px-2 rounded-[var(--r-md)]",
    md: "h-8 text-caption px-2.5 rounded-[var(--r-md)]",
    lg: "h-9 text-sm px-3 rounded-[var(--r-lg)]",
};

const INPUT_VARIANT_CLASS: Record<InputVariant, string> = {
    outlined: "border border-border bg-background hover:border-foreground/30 focus-within:border-[var(--control-focus-ring)] focus-within:ring-2 focus-within:ring-ring/25",
    filled: "border border-transparent bg-surface-secondary hover:bg-surface-hover focus-within:border-[var(--control-focus-ring)] focus-within:bg-background",
    borderless: "border border-transparent bg-transparent",
};

const INPUT_STATUS_CLASS: Record<InputStatus, string> = {
    error: "border-[var(--status-error)] focus-within:border-[var(--status-error)] focus-within:ring-[color-mix(in_srgb,var(--status-error)_22%,transparent)]",
    warning: "border-[var(--status-warning)] focus-within:border-[var(--status-warning)] focus-within:ring-[color-mix(in_srgb,var(--status-warning)_22%,transparent)]",
};

export interface InputProps extends Omit<ComponentPropsWithRef<"input">, "size" | "prefix"> {
    size?: InputSize;
    variant?: InputVariant;
    status?: InputStatus;
    prefix?: ReactNode;
    suffix?: ReactNode;
    addonBefore?: ReactNode;
    addonAfter?: ReactNode;
    allowClear?: boolean;
    showCount?: boolean;
    onPressEnter?: KeyboardEventHandler<HTMLInputElement>;
    wrapperClassName?: string;
}

export function Input({
    size = "md",
    variant = "outlined",
    status,
    prefix,
    suffix,
    addonBefore,
    addonAfter,
    allowClear = false,
    showCount = false,
    onPressEnter,
    onKeyDown,
    onChange,
    value,
    defaultValue,
    disabled,
    maxLength,
    className,
    wrapperClassName,
    ref,
    ...props
}: InputProps) {
    const innerRef = useRef<HTMLInputElement | null>(null);
    const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue === undefined ? "" : String(defaultValue));
    const isControlled = value !== undefined;
    const currentValue = isControlled ? String(value ?? "") : uncontrolledValue;

    const assignRef = (node: HTMLInputElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref && "current" in ref) (ref as { current: HTMLInputElement | null }).current = node;
    };

    const handleClear = () => {
        const el = innerRef.current;
        if (!isControlled) setUncontrolledValue("");
        if (el) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
            if (setter) {
                setter.call(el, "");
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.focus();
                return;
            }
        }
        onChange?.({
            target: Object.assign(el ?? document.createElement("input"), { value: "" }),
            currentTarget: Object.assign(el ?? document.createElement("input"), { value: "" }),
        } as unknown as React.ChangeEvent<HTMLInputElement>);
    };

    const handleChange: React.ChangeEventHandler<HTMLInputElement> = (event) => {
        if (!isControlled) setUncontrolledValue(event.target.value);
        onChange?.(event);
    };

    const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = (event) => {
        if (event.key === "Enter" && onPressEnter && !event.nativeEvent.isComposing) {
            onPressEnter(event);
        }
        onKeyDown?.(event);
    };

    const hasAdornments = Boolean(prefix || suffix || allowClear || showCount || addonBefore || addonAfter);

    if (!hasAdornments) {
        return (
            <input
                ref={assignRef}
                data-slot="input"
                data-status={status}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                className={cn(
                    "w-full min-w-0 text-foreground outline-none transition-[border-color,background-color,box-shadow] motion-reduce:transition-none",
                    "placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
                    INPUT_SIZE_CLASS[size],
                    INPUT_VARIANT_CLASS[variant],
                    status && INPUT_STATUS_CLASS[status],
                    className,
                )}
                {...props}
            />
        );
    }

    const inputCore = (
        <div
            data-slot="input"
            data-status={status}
            data-disabled={disabled || undefined}
            className={cn(
                "flex w-full min-w-0 items-center gap-1.5 transition-[border-color,background-color,box-shadow] motion-reduce:transition-none",
                INPUT_SIZE_CLASS[size],
                INPUT_VARIANT_CLASS[variant],
                status && INPUT_STATUS_CLASS[status],
                addonBefore && "rounded-l-none",
                addonAfter && "rounded-r-none",
                disabled && "cursor-not-allowed opacity-50",
                wrapperClassName,
            )}
        >
            {prefix ? <span className="flex shrink-0 items-center text-muted-foreground">{prefix}</span> : null}
            <input
                ref={assignRef}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                className={cn(
                    "h-full min-w-0 flex-1 bg-transparent text-inherit outline-none",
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
                    className="flex shrink-0 cursor-pointer items-center justify-center rounded-sm p-0.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                >
                    <X className="size-3.5" aria-hidden />
                </button>
            ) : null}
            {showCount ? (
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {currentValue.length}
                    {maxLength !== undefined ? `/${maxLength}` : ""}
                </span>
            ) : null}
            {suffix ? <span className="flex shrink-0 items-center text-muted-foreground">{suffix}</span> : null}
        </div>
    );

    if (!addonBefore && !addonAfter) return inputCore;

    return (
        <div data-slot="input-group" className="flex w-full min-w-0 items-stretch">
            {addonBefore ? (
                <span className={cn("inline-flex shrink-0 items-center border border-r-0 border-border bg-surface-secondary px-2.5 text-caption text-muted-foreground rounded-l-[var(--r-md)]")}>
                    {addonBefore}
                </span>
            ) : null}
            <div className="min-w-0 flex-1">{inputCore}</div>
            {addonAfter ? (
                <span className={cn("inline-flex shrink-0 items-center border border-l-0 border-border bg-surface-secondary px-2.5 text-caption text-muted-foreground rounded-r-[var(--r-md)]")}>
                    {addonAfter}
                </span>
            ) : null}
        </div>
    );
}

export type PasswordInputProps = Omit<InputProps, "type">;

export function PasswordInput({ suffix, ...props }: PasswordInputProps) {
    const [visible, setVisible] = useState(false);
    return (
        <div data-slot="password-input" className="w-full min-w-0">
            <Input
                {...props}
                type={visible ? "text" : "password"}
                suffix={
                    <span className="inline-flex items-center gap-1">
                        {suffix}
                        <button
                            type="button"
                            aria-label={visible ? "隐藏密码" : "显示密码"}
                            onClick={() => setVisible((prev) => !prev)}
                            className="flex cursor-pointer items-center justify-center rounded-sm p-0.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            {visible ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                        </button>
                    </span>
                }
            />
        </div>
    );
}

export interface SearchInputProps extends InputProps {
    onSearch?: (value: string) => void;
    loading?: boolean;
}

export function SearchInput({ onSearch, onPressEnter, prefix, suffix, loading = false, ...props }: SearchInputProps) {
    return (
        <div data-slot="search-input" className="w-full min-w-0">
            <Input
                {...props}
                aria-busy={loading || undefined}
                prefix={prefix ?? <Search className="size-3.5" aria-hidden />}
                suffix={loading ? (
                    <span className="inline-flex items-center gap-1">
                        {suffix}
                        <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />
                    </span>
                ) : suffix}
                onPressEnter={(event) => {
                    onPressEnter?.(event);
                    onSearch?.(event.currentTarget.value);
                }}
            />
        </div>
    );
}
