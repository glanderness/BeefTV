import type { AnchorHTMLAttributes, ComponentPropsWithRef, ReactNode, Ref } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import "./button.css";

/**
 * Button — Celadon 通用按钮原语（零 AntD 依赖）。
 *
 * 用途：替代 AntD Button（primary/default/secondary/dashed/ghost/text/link、danger、
 *   size、shape、block、loading、icon、href）。
 * token：几何与配色在 button.css（@layer components）中消费 `--celadon-control-*`、
 *   `--ui-ink` / `--ui-inverse` / `--ui-selected` / `--ui-muted` / `--status-error` 等语义变量；
 *   产品工作区（.app-product-workspace / .app-product-overlays）自动切换 38px 控件节奏。
 * 对标：AntD Button、Apple HIG 标准按钮。
 * 明暗：全部颜色经语义 token 自动适配明暗主题，零硬编码中性色。
 */
export const buttonVariants = cva("", {
    variants: {
        variant: {
            primary: "",
            default: "",
            secondary: "",
            dashed: "",
            ghost: "",
            text: "",
            link: "",
        },
        danger: {
            false: "",
            true: "",
        },
        size: {
            xs: "",
            sm: "",
            md: "",
            lg: "",
        },
        shape: {
            default: "",
            round: "",
            circle: "",
        },
        block: {
            false: "",
            true: "",
        },
    },
    defaultVariants: {
        variant: "default",
        danger: false,
        size: "md",
        shape: "default",
        block: false,
    },
});

export type ButtonVariants = VariantProps<typeof buttonVariants>;

type BaseButtonProps = ButtonVariants & {
    loading?: boolean | { delay?: number };
    icon?: ReactNode;
    iconPosition?: "start" | "end";
    href?: string;
    target?: string;
    htmlType?: "button" | "submit" | "reset";
    disabled?: boolean;
    className?: string;
    children?: ReactNode;
};

export type ButtonProps = Omit<ComponentPropsWithRef<"button">, keyof BaseButtonProps> & BaseButtonProps;

export function Button({
    variant,
    danger = false,
    size,
    shape,
    block = false,
    loading = false,
    icon,
    iconPosition = "start",
    href,
    target,
    htmlType,
    type,
    disabled = false,
    className,
    children,
    ref,
    onClick,
    ...props
}: ButtonProps) {
    const isLoading = Boolean(loading);
    const resolvedVariant = variant ?? "default";
    const resolvedSize = size ?? "md";
    const resolvedShape = shape ?? "default";
    const classes = cn(buttonVariants({ variant: resolvedVariant, danger, size: resolvedSize, shape: resolvedShape, block }), className);
    const glyph = isLoading ? <Loader2 data-slot="button-spinner" aria-hidden className="size-3.5 shrink-0" /> : icon;
    const isIconOnly = (children === undefined || children === null || children === false) && Boolean(glyph);
    const content = (
        <>
            {iconPosition === "start" ? glyph : null}
            {children != null && children !== false ? <span>{children}</span> : null}
            {iconPosition === "end" ? glyph : null}
        </>
    );

    const dataAttrs = {
        "data-slot": "button",
        "data-variant": resolvedVariant,
        "data-size": resolvedSize,
        "data-shape": resolvedShape,
        "data-block": block || undefined,
        "data-danger": danger || undefined,
        "data-loading": isLoading || undefined,
        "data-icon-only": isIconOnly ? "true" : undefined,
    };

    if (href !== undefined) {
        const anchorProps = props as unknown as AnchorHTMLAttributes<HTMLAnchorElement>;
        const resolvedAriaDisabled = disabled || isLoading ? true : anchorProps["aria-disabled"];
        const resolvedAriaBusy = isLoading ? true : anchorProps["aria-busy"];
        return (
            <a
                {...anchorProps}
                ref={ref as Ref<HTMLAnchorElement>}
                {...dataAttrs}
                href={disabled || isLoading ? undefined : href}
                target={target}
                rel={target === "_blank" ? anchorProps.rel ?? "noreferrer noopener" : anchorProps.rel}
                aria-disabled={resolvedAriaDisabled}
                aria-busy={resolvedAriaBusy}
                className={classes}
                onClick={disabled || isLoading ? (e) => e.preventDefault() : (onClick as AnchorHTMLAttributes<HTMLAnchorElement>["onClick"])}
            >
                {content}
            </a>
        );
    }

    const resolvedAriaBusy = isLoading ? true : props["aria-busy"];
    return (
        <button
            {...props}
            ref={ref}
            {...dataAttrs}
            type={htmlType ?? type ?? "button"}
            disabled={disabled || isLoading}
            aria-busy={resolvedAriaBusy}
            className={classes}
            onClick={onClick}
        >
            {content}
        </button>
    );
}
