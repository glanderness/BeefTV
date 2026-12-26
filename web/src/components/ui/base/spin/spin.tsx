import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./spin.css";

export type SpinSize = "small" | "default" | "large";

export interface SpinProps {
    size?: SpinSize;
    spinning?: boolean;
    tip?: ReactNode;
    delay?: number;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

export function Spin({
    size = "default",
    spinning = true,
    tip,
    delay = 0,
    className,
    style,
    children,
}: SpinProps) {
    const [visible, setVisible] = useState(() => (delay > 0 ? false : spinning));

    useEffect(() => {
        if (!spinning) {
            setVisible(false);
            return;
        }
        if (delay <= 0) {
            setVisible(true);
            return;
        }
        const timer = window.setTimeout(() => setVisible(true), delay);
        return () => window.clearTimeout(timer);
    }, [delay, spinning]);

    const spinner = visible ? (
        <span
            data-slot="spin"
            data-size={size}
            className={children ? undefined : cn(className)}
            style={children ? undefined : style}
            role="status"
            aria-live="polite"
            aria-label={typeof tip === "string" ? tip : "加载中"}
        >
            <span data-slot="spin-indicator" aria-hidden="true" />
            {tip ? <span data-slot="spin-tip">{tip}</span> : null}
        </span>
    ) : null;

    if (!children) {
        return spinner;
    }

    return (
        <div
            data-slot="spin-nested"
            data-spinning={visible ? "true" : undefined}
            aria-busy={visible || undefined}
            className={cn(className)}
            style={style}
        >
            {spinner}
            <div data-slot="spin-container">{children}</div>
        </div>
    );
}
