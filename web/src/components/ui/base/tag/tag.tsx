import { X } from "lucide-react";
import { useState, type CSSProperties, type HTMLAttributes, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./tag.css";

export type TagVariant = "outlined" | "filled" | "solid";

export interface TagProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
    color?: string;
    bordered?: boolean;
    variant?: TagVariant;
    icon?: ReactNode;
    closable?: boolean;
    onClose?: (event: MouseEvent<HTMLButtonElement>) => void;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

export interface CheckableTagProps extends Omit<HTMLAttributes<HTMLSpanElement>, "onChange"> {
    checked: boolean;
    onChange?: (checked: boolean) => void;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

const PRESET_COLORS = new Set(["blue", "geekblue", "success", "green", "warning", "orange", "gold", "error", "red"]);

function CheckableTag({ checked, onChange, className, style, children, onClick, onKeyDown, ...rest }: CheckableTagProps) {
    return (
        <span
            {...rest}
            role="checkbox"
            tabIndex={0}
            aria-checked={checked}
            data-slot="tag"
            data-checkable="true"
            data-checked={checked ? "true" : undefined}
            className={cn(className)}
            style={style}
            onClick={(event) => {
                onClick?.(event);
                if (!event.defaultPrevented) {
                    onChange?.(!checked);
                }
            }}
            onKeyDown={(event) => {
                onKeyDown?.(event);
                if (event.defaultPrevented) return;
                if (event.key === " " || event.key === "Enter") {
                    event.preventDefault();
                    onChange?.(!checked);
                }
            }}
        >
            {children}
        </span>
    );
}

function TagBase({
    color,
    bordered,
    variant = "outlined",
    icon,
    closable = false,
    onClose,
    className,
    style,
    children,
    ...rest
}: TagProps) {
    const [closed, setClosed] = useState(false);
    if (closed) return null;

    const isPresetColor = Boolean(color && PRESET_COLORS.has(color));
    const resolvedBordered = bordered ?? variant !== "filled";
    const customStyle: CSSProperties | undefined =
        color && !isPresetColor
            ? { background: color, borderColor: "transparent", ...style }
            : style;

    return (
        <span
            {...rest}
            data-slot="tag"
            data-variant={variant}
            data-bordered={resolvedBordered ? "true" : "false"}
            data-color={isPresetColor ? color : undefined}
            className={cn(className)}
            style={customStyle}
        >
            {icon}
            {children}
            {closable ? (
                <button
                    type="button"
                    data-slot="tag-close"
                    aria-label="移除标签"
                    onClick={(event) => {
                        onClose?.(event);
                        if (!event.defaultPrevented) {
                            setClosed(true);
                        }
                    }}
                >
                    <X size={12} aria-hidden="true" />
                </button>
            ) : null}
        </span>
    );
}

export const Tag = Object.assign(TagBase, { CheckableTag });
