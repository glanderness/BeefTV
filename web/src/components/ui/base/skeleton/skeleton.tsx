import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./skeleton.css";

export interface SkeletonTitleProps {
    width?: number | string;
}

export interface SkeletonParagraphProps {
    rows?: number;
    width?: number | string | Array<number | string>;
}

export interface SkeletonProps {
    active?: boolean;
    loading?: boolean;
    title?: boolean | SkeletonTitleProps;
    paragraph?: boolean | SkeletonParagraphProps;
    className?: string;
    style?: CSSProperties;
    children?: ReactNode;
}

function toWidth(width: number | string | undefined): string | undefined {
    if (width === undefined) return undefined;
    return typeof width === "number" ? `${width}px` : width;
}

export function Skeleton({
    active = false,
    loading = true,
    title = true,
    paragraph = true,
    className,
    style,
    children,
}: SkeletonProps) {
    if (!loading) {
        return <>{children}</>;
    }

    const showTitle = title !== false;
    const titleWidth = typeof title === "object" && title ? toWidth(title.width) : undefined;

    const showParagraph = paragraph !== false;
    const paragraphConfig = typeof paragraph === "object" && paragraph ? paragraph : {};
    const rowCount = Math.max(0, paragraphConfig.rows ?? 3);

    const resolveRowWidth = (index: number): string | undefined => {
        const { width } = paragraphConfig;
        if (Array.isArray(width)) return toWidth(width[index]);
        if (index === rowCount - 1) return toWidth(width);
        return undefined;
    };

    return (
        <div
            data-slot="skeleton"
            data-active={active ? "true" : undefined}
            className={cn(className)}
            style={style}
            aria-busy="true"
        >
            {showTitle ? (
                <div
                    data-slot="skeleton-title"
                    style={titleWidth ? { width: titleWidth } : undefined}
                />
            ) : null}
            {showParagraph && rowCount > 0 ? (
                <ul data-slot="skeleton-paragraph">
                    {Array.from({ length: rowCount }, (_, index) => {
                        const rowWidth = resolveRowWidth(index);
                        return (
                            <li
                                key={index}
                                data-slot="skeleton-row"
                                style={rowWidth ? { width: rowWidth } : undefined}
                            />
                        );
                    })}
                </ul>
            ) : null}
        </div>
    );
}
