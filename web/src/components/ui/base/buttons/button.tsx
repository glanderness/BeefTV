import type { AnchorHTMLAttributes, ComponentPropsWithRef, ReactNode, Ref } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Button — Celadon 通用按钮原语（零 AntD 依赖）。
 *
 * 用途：替代 AntD Button（primary/default/secondary/dashed/ghost/text/link、danger、
 *   size、shape、block、loading、icon、href）。
 * token：主按钮消费 `--ui-ink` / `--ui-inverse` / `--ui-action-hover` / `--ui-action-pressed`；
 *   描边/次级/幽灵消费 `border-border` / `bg-background` / `bg-surface-secondary` /
 *   `bg-surface-hover` / `bg-surface-active` / `text-foreground`；
 *   危险态消费 `--status-error` / `--destructive`；焦点环 `ring-ring`。
 * 对标：AntD Button、Apple HIG 标准按钮。
 * 明暗：全部颜色经语义 token 自动适配明暗主题，零硬编码中性色。
 */
export const buttonVariants = cva(
    [
        "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium",
        "outline-none cursor-pointer",
        "motion-safe:transition-[background-color,border-color,color,transform,opacity] duration-[var(--motion-dur-instant-calc,80ms)] ease-[var(--motion-ease-out,cubic-bezier(0.22,1,0.36,1))]",
        "motion-safe:active:scale-[0.98]",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
        "disabled:pointer-events-none disabled:opacity-45",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0",
    ],
    {
        variants: {
            variant: {
                primary: "border border-transparent bg-[var(--ui-ink)] text-[var(--ui-inverse)] hover:bg-[var(--ui-action-hover)] active:bg-[var(--ui-action-pressed)]",
                default: "border border-border bg-background text-foreground hover:border-foreground/30 hover:bg-surface-hover active:bg-surface-active",
                secondary: "border border-transparent bg-surface-secondary text-foreground hover:bg-surface-hover active:bg-surface-active",
                dashed: "border border-dashed border-border bg-transparent text-foreground hover:border-foreground/40 hover:bg-surface-hover active:bg-surface-active",
                ghost: "border border-transparent bg-transparent text-foreground hover:bg-surface-hover active:bg-surface-active",
                text: "border border-transparent bg-transparent text-foreground hover:bg-surface-hover active:bg-surface-active",
                link: "border border-transparent bg-transparent px-0 text-foreground underline-offset-4 hover:underline active:opacity-75",
            },
            danger: {
                false: "",
                true: "",
            },
            size: {
                xs: "h-6 gap-1 rounded-[var(--r-md)] px-2 text-xs leading-none [&_svg]:size-3",
                sm: "h-7 gap-1.5 rounded-[var(--r-md)] px-2.5 text-xs leading-none [&_svg]:size-3.5",
                md: "h-8 gap-1.5 rounded-[var(--r-md)] px-3 text-caption leading-none [&_svg]:size-3.5",
                lg: "h-9 gap-2 rounded-[var(--r-lg)] px-4 text-sm leading-none [&_svg]:size-4",
            },
            shape: {
                default: "",
                round: "rounded-full",
                circle: "rounded-full px-0 aspect-square",
            },
            block: {
                false: "",
                true: "w-full",
            },
        },
        compoundVariants: [
            { variant: "primary", danger: true, class: "bg-[var(--destructive)] text-[var(--ui-inverse)] hover:opacity-90 active:opacity-80" },
            { variant: "default", danger: true, class: "border-[color-mix(in_srgb,var(--status-error)_45%,transparent)] text-[var(--status-error)] hover:border-[var(--status-error)] hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]" },
            { variant: "secondary", danger: true, class: "bg-[color-mix(in_srgb,var(--status-error)_12%,transparent)] text-[var(--status-error)] hover:bg-[color-mix(in_srgb,var(--status-error)_18%,transparent)]" },
            { variant: "dashed", danger: true, class: "border-[color-mix(in_srgb,var(--status-error)_45%,transparent)] text-[var(--status-error)] hover:border-[var(--status-error)] hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]" },
            { variant: "ghost", danger: true, class: "text-[var(--status-error)] hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]" },
            { variant: "text", danger: true, class: "text-[var(--status-error)] hover:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]" },
            { variant: "link", danger: true, class: "text-[var(--status-error)]" },
            { variant: "link", size: "xs", class: "h-auto px-0" },
            { variant: "link", size: "sm", class: "h-auto px-0" },
            { variant: "link", size: "md", class: "h-auto px-0" },
            { variant: "link", size: "lg", class: "h-auto px-0" },
            { shape: "circle", size: "xs", class: "w-6" },
            { shape: "circle", size: "sm", class: "w-7" },
            { shape: "circle", size: "md", class: "w-8" },
            { shape: "circle", size: "lg", class: "w-9" },
        ],
        defaultVariants: {
            variant: "default",
            danger: false,
            size: "md",
            shape: "default",
            block: false,
        },
    },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;

type BaseButtonProps = ButtonVariants & {
    loading?: boolean;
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
    const classes = cn(buttonVariants({ variant, danger, size, shape, block }), className);
    const glyph = loading ? <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" /> : icon;
    const content = (
        <>
            {iconPosition === "start" ? glyph : null}
            {children != null ? <span>{children}</span> : null}
            {iconPosition === "end" ? glyph : null}
        </>
    );

    if (href !== undefined) {
        const anchorProps = props as unknown as AnchorHTMLAttributes<HTMLAnchorElement>;
        return (
            <a
                ref={ref as Ref<HTMLAnchorElement>}
                data-slot="button"
                data-variant={variant ?? "default"}
                data-danger={danger || undefined}
                href={disabled || loading ? undefined : href}
                target={target}
                rel={target === "_blank" ? anchorProps.rel ?? "noreferrer noopener" : anchorProps.rel}
                aria-disabled={disabled || loading || undefined}
                aria-busy={loading || undefined}
                className={cn(classes, (disabled || loading) && "pointer-events-none opacity-45")}
                onClick={disabled || loading ? (e) => e.preventDefault() : (onClick as AnchorHTMLAttributes<HTMLAnchorElement>["onClick"])}
                {...anchorProps}
            >
                {content}
            </a>
        );
    }

    return (
        <button
            ref={ref}
            data-slot="button"
            data-variant={variant ?? "default"}
            data-danger={danger || undefined}
            type={htmlType ?? type ?? "button"}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            className={classes}
            onClick={onClick}
            {...props}
        >
            {content}
        </button>
    );
}
