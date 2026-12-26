import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./progress.css";

export type ProgressStatus = "normal" | "active" | "success" | "exception";
export type ProgressSize = "small" | "default";

export interface ProgressProps {
    percent?: number;
    size?: ProgressSize;
    status?: ProgressStatus;
    showInfo?: boolean;
    format?: (percent?: number) => ReactNode;
    className?: string;
    style?: CSSProperties;
    "aria-label"?: string;
}

export function Progress({
    percent = 0,
    size = "default",
    status,
    showInfo = true,
    format,
    className,
    style,
    "aria-label": ariaLabel,
}: ProgressProps) {
    const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
    const resolvedStatus: ProgressStatus = status ?? (clamped >= 100 ? "success" : "normal");
    const info = format ? format(clamped) : `${Math.round(clamped)}%`;

    return (
        <div
            data-slot="progress"
            data-size={size}
            data-status={resolvedStatus}
            className={cn(className)}
            style={style}
            role="progressbar"
            aria-label={ariaLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(clamped)}
        >
            <div data-slot="progress-rail">
                <div data-slot="progress-fill" style={{ width: `${clamped}%` }} />
            </div>
            {showInfo ? <span data-slot="progress-info">{info}</span> : null}
        </div>
    );
}
