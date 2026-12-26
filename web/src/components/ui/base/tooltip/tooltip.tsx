import {
    cloneElement,
    isValidElement,
    type DOMAttributes,
    type ReactElement,
    type ReactNode,
    type Ref,
    type RefCallback,
} from "react";
import { Focusable, Tooltip as RACTooltip, TooltipTrigger, type FocusableElement, type Placement } from "react-aria-components";

import { cn } from "@/lib/utils";

/**
 * Tooltip — 气泡提示（自研，react-aria-components overlay，零 AntD 依赖）。
 *
 * - API 对齐 AntD Tooltip 常用子集（title/placement/delay/closeDelay/open/onOpenChange/trigger/children），
 *   title 为空时不渲染浮层；仍会透传外层 Popover/Popconfirm/Dropdown 注入的 ref 与事件属性。
 * - 使用 RAC <Focusable> 直挂单一非禁用子元素，避免多余 wrapper 破坏 flex/定位/资产框选样式；
 *   禁用或非单元素子级自动补可聚焦 inline-flex 容器以支持悬停/聚焦提示。
 * - 样式只吃语义 token：bg-surface-strong + text-foreground + border-border + elevation-overlay，
 *   遵守 prefers-reduced-motion 与应用内 .no-motion。
 * 对标：AntD Tooltip、macOS Help Tag。
 */

export type TooltipPlacement = "top" | "topLeft" | "topRight" | "bottom" | "bottomLeft" | "bottomRight" | "left" | "right";

const PLACEMENT_MAP: Record<TooltipPlacement, Placement> = {
    top: "top",
    topLeft: "top left",
    topRight: "top right",
    bottom: "bottom",
    bottomLeft: "bottom left",
    bottomRight: "bottom right",
    left: "left",
    right: "right",
};

export interface TooltipProps {
    title?: ReactNode;
    placement?: TooltipPlacement;
    /** 悬停延迟 ms（默认 300） */
    delay?: number;
    /** 移出关闭延迟 ms（默认 0） */
    closeDelay?: number;
    /** 受控显隐 */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** 触发方式（focus-only 会禁用 hover 触发） */
    trigger?: "hover" | "focus" | Array<"hover" | "focus">;
    className?: string;
    children: ReactNode;
    ref?: Ref<unknown>;
    /** 透传来自外层 Popover / Dropdown / Popconfirm 的事件与 ARIA 属性 */
    [key: string]: unknown;
}

function assignRef(ref: Ref<unknown> | undefined, value: unknown) {
    if (!ref) return;
    if (typeof ref === "function") ref(value);
    else if (typeof ref === "object" && "current" in ref) (ref as { current: unknown }).current = value;
}

function mergeRefs(...refs: Array<Ref<unknown> | undefined>): RefCallback<unknown> | undefined {
    const active = refs.filter(Boolean);
    if (active.length === 0) return undefined;
    if (active.length === 1) return (value) => assignRef(active[0], value);
    return (value) => {
        active.forEach((ref) => assignRef(ref, value));
    };
}

function mergeTriggerProps(
    parentProps: Record<string, unknown>,
    childProps: Record<string, unknown>,
    parentRef?: Ref<unknown>,
): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...parentProps, ...childProps };
    for (const [key, parentValue] of Object.entries(parentProps)) {
        const childValue = childProps[key];
        if (key === "className") {
            merged.className = cn(parentValue as string | undefined, childValue as string | undefined) || undefined;
        } else if (key === "style" && parentValue && childValue && typeof parentValue === "object" && typeof childValue === "object") {
            merged.style = { ...(parentValue as Record<string, unknown>), ...(childValue as Record<string, unknown>) };
        } else if (/^on[A-Z]/.test(key) && typeof parentValue === "function" && typeof childValue === "function") {
            merged[key] = (...args: unknown[]) => {
                (childValue as (...a: unknown[]) => void)(...args);
                (parentValue as (...a: unknown[]) => void)(...args);
            };
        }
    }
    const mergedRef = mergeRefs(parentRef, childProps.ref as Ref<unknown> | undefined);
    if (mergedRef) merged.ref = mergedRef;
    return merged;
}

export function Tooltip({
    title,
    placement = "top",
    delay = 300,
    closeDelay = 0,
    open,
    onOpenChange,
    trigger,
    className,
    children,
    ref,
    ...restProps
}: TooltipProps) {
    const hasForwardedProps = ref !== undefined || Object.keys(restProps).length > 0;
    const singleValid = isValidElement<Record<string, unknown> & { disabled?: boolean }>(children);
    const isNativeElement = singleValid && typeof children.type === "string";
    const isDisabledChild = singleValid && Boolean(children.props?.disabled);

    if (title === null || title === undefined || title === false || title === "") {
        if (singleValid && hasForwardedProps) {
            return cloneElement(children, mergeTriggerProps(restProps, children.props, ref));
        }
        return <>{children}</>;
    }

    const triggerList = trigger ? (Array.isArray(trigger) ? trigger : [trigger]) : null;
    const racTrigger = triggerList && !triggerList.includes("hover") ? "focus" : undefined;

    const target = isNativeElement && !isDisabledChild ? (
        <Focusable>
            {cloneElement(
                children as ReactElement<DOMAttributes<FocusableElement>, string>,
                mergeTriggerProps(restProps, children.props, ref) as DOMAttributes<FocusableElement>,
            ) as ReactElement<DOMAttributes<FocusableElement>, string>}
        </Focusable>
    ) : (
        <Focusable>
            <span
                {...(restProps as DOMAttributes<HTMLSpanElement>)}
                ref={ref as Ref<HTMLSpanElement> | undefined}
                tabIndex={isDisabledChild ? 0 : undefined}
                className={cn("inline-flex", restProps.className as string | undefined)}
            >
                {children}
            </span>
        </Focusable>
    );

    return (
        <TooltipTrigger
            delay={delay}
            closeDelay={closeDelay}
            isOpen={open}
            onOpenChange={onOpenChange}
            trigger={racTrigger}
        >
            {target}
            <RACTooltip
                data-slot="tooltip"
                placement={PLACEMENT_MAP[placement]}
                offset={6}
                className={cn(
                    "pointer-events-none z-[var(--z-max)] max-w-64 rounded-md border border-border bg-surface-strong px-2 py-1 text-xs leading-[18px] text-foreground shadow-[var(--elevation-overlay)]",
                    "ra-pop-in motion-reduce:animate-none [.no-motion_&]:animate-none",
                    className,
                )}
            >
                {title}
            </RACTooltip>
        </TooltipTrigger>
    );
}
