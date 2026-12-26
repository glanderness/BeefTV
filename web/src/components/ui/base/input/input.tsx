import { useRef, useState, type ComponentPropsWithRef, type KeyboardEventHandler, type ReactNode } from "react";
import { Eye, EyeOff, Loader2, Search, X } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { cn } from "@/lib/utils";
import "./input.css";

/**
 * Input / PasswordInput / SearchInput — Celadon 单行输入框族（零 AntD 依赖）。
 *
 * 用途：替代 AntD Input、Input.Password、Input.Search。
 * token：几何与配色在 input.css（@layer components）中消费 `--celadon-control-*`、
 *   `--ui-panel` / `--ui-edge` / `--ui-focus` / `--ui-ink` / `--ui-muted` / `--status-*`。
 * 对标：AntD Input、macOS TextField。
 * 明暗：全部走语义 token，深浅双主题自动适配。
 */
export type InputSize = "sm" | "md" | "lg";
export type InputVariant = "outlined" | "filled" | "borderless";
export type InputStatus = "error" | "warning";
export type InputRef = HTMLInputElement;

export interface InputProps extends Omit<ComponentPropsWithRef<"input">, "size" | "prefix"> {
    size?: InputSize;
    variant?: InputVariant;
    status?: InputStatus;
    prefix?: ReactNode;
    suffix?: ReactNode;
    addonBefore?: ReactNode;
    addonAfter?: ReactNode;
    allowClear?: boolean | { clearIcon?: ReactNode };
    showCount?: boolean;
    onPressEnter?: KeyboardEventHandler<HTMLInputElement>;
    wrapperClassName?: string;
    inputClassName?: string;
    "data-input-kind"?: string;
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
    inputClassName,
    wrapperClassName,
    style,
    ref,
    "data-input-kind": dataInputKind,
    ...props
}: InputProps) {
    const innerRef = useRef<HTMLInputElement | null>(null);
    const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue === undefined ? "" : String(defaultValue));
    const isControlled = value !== undefined;
    const currentValue = isControlled ? String(value ?? "") : uncontrolledValue;
    const clearEnabled = Boolean(allowClear);
    const customClearIcon = typeof allowClear === "object" && allowClear !== null ? allowClear.clearIcon : undefined;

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

    const hasAdornments = Boolean(prefix || suffix || clearEnabled || showCount || addonBefore || addonAfter);

    if (!hasAdornments) {
        return (
            <input
                ref={assignRef}
                data-slot="input"
                data-size={size}
                data-variant={variant}
                data-status={status}
                data-input-kind={dataInputKind}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                style={style}
                className={cn(className, inputClassName)}
                {...props}
            />
        );
    }

    const inputCore = (
        <div
            data-slot="input"
            data-size={size}
            data-variant={variant}
            data-status={status}
            data-input-kind={dataInputKind}
            data-disabled={disabled || undefined}
            data-has-addon-before={addonBefore ? "true" : undefined}
            data-has-addon-after={addonAfter ? "true" : undefined}
            style={style}
            className={cn(className, wrapperClassName)}
        >
            {prefix ? <span data-slot="input-prefix">{prefix}</span> : null}
            <input
                ref={assignRef}
                value={value}
                defaultValue={defaultValue}
                disabled={disabled}
                maxLength={maxLength}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                className={inputClassName}
                {...props}
            />
            {clearEnabled && currentValue.length > 0 && !disabled ? (
                <button
                    type="button"
                    data-slot="input-clear"
                    aria-label="清空"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleClear}
                >
                    {customClearIcon ?? <X className="size-3.5" aria-hidden />}
                </button>
            ) : null}
            {showCount ? (
                <span data-slot="input-count">
                    {currentValue.length}
                    {maxLength !== undefined ? `/${maxLength}` : ""}
                </span>
            ) : null}
            {suffix ? <span data-slot="input-suffix">{suffix}</span> : null}
        </div>
    );

    if (!addonBefore && !addonAfter) return inputCore;

    return (
        <div data-slot="input-group">
            {addonBefore ? <span data-slot="input-addon" data-side="before">{addonBefore}</span> : null}
            <div data-slot="input-group-core">{inputCore}</div>
            {addonAfter ? <span data-slot="input-addon" data-side="after">{addonAfter}</span> : null}
        </div>
    );
}

export type PasswordInputProps = Omit<InputProps, "type">;

export function PasswordInput({ suffix, ...props }: PasswordInputProps) {
    const [visible, setVisible] = useState(false);
    return (
        <Input
            {...props}
            data-input-kind="password"
            type={visible ? "text" : "password"}
            suffix={
                <span className="inline-flex items-center gap-1">
                    {suffix}
                    <button
                        type="button"
                        data-slot="password-toggle"
                        aria-label={visible ? "隐藏密码" : "显示密码"}
                        onClick={() => setVisible((prev) => !prev)}
                    >
                        {visible ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                    </button>
                </span>
            }
        />
    );
}

export interface SearchInputProps extends InputProps {
    onSearch?: (value: string) => void;
    loading?: boolean;
    enterButton?: boolean | ReactNode;
}

export function SearchInput({
    onSearch,
    onPressEnter,
    prefix,
    suffix,
    loading = false,
    enterButton = false,
    size = "md",
    disabled,
    value,
    ref,
    ...props
}: SearchInputProps) {
    const innerRef = useRef<HTMLInputElement | null>(null);
    const assignRef = (node: HTMLInputElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref && "current" in ref) (ref as { current: HTMLInputElement | null }).current = node;
    };

    const hasEnterButton = enterButton !== false && enterButton !== undefined && enterButton !== null;

    if (!hasEnterButton) {
        return (
            <Input
                {...props}
                ref={assignRef}
                size={size}
                disabled={disabled}
                value={value}
                data-input-kind="search"
                aria-busy={loading || undefined}
                prefix={prefix ?? <Search className="size-3.5" aria-hidden />}
                suffix={loading ? (
                    <span className="inline-flex items-center gap-1">
                        {suffix}
                        <Loader2 data-slot="button-spinner" className="size-3.5 text-muted-foreground" aria-hidden />
                    </span>
                ) : suffix}
                onPressEnter={(event) => {
                    onPressEnter?.(event);
                    onSearch?.(event.currentTarget.value);
                }}
            />
        );
    }

    const triggerSearch = () => {
        onSearch?.(innerRef.current?.value ?? String(value ?? ""));
    };

    return (
        <div data-slot="search-input-group" data-size={size}>
            <div data-slot="input-group-core">
                <Input
                    {...props}
                    ref={assignRef}
                    size={size}
                    disabled={disabled}
                    value={value}
                    data-input-kind="search"
                    aria-busy={loading || undefined}
                    prefix={prefix}
                    suffix={suffix}
                    onPressEnter={(event) => {
                        onPressEnter?.(event);
                        onSearch?.(event.currentTarget.value);
                    }}
                />
            </div>
            <Button
                variant="primary"
                size={size}
                loading={loading}
                disabled={disabled}
                data-slot="search-input-btn"
                onClick={triggerSearch}
            >
                {enterButton === true ? <Search className="size-3.5" aria-label="搜索" /> : enterButton}
            </Button>
        </div>
    );
}
