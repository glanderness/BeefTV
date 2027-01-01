import { createContext, useContext, useEffect, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import { getActiveLocale, useI18n, type AppLocale } from "@/i18n";
import { cn } from "@/lib/utils";

type LibraryCardShellProps = {
    ariaLabel: string;
    className?: string;
    cover: ReactNode;
    title: ReactNode;
    updatedAt: string;
    meta?: string;
    actions?: ReactNode;
    onOpen: () => void;
    onPointerEnter?: () => void;
    onPointerDown?: () => void;
    onFocusCapture?: () => void;
    openDisabled?: boolean;
    draggable?: boolean;
    dropTarget?: boolean;
    onDragStart?: (event: DragEvent<HTMLElement>) => void;
    onDragOver?: (event: DragEvent<HTMLElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLElement>) => void;
    onDrop?: (event: DragEvent<HTMLElement>) => void;
};

/** Shared visual shell for folder and project cards. Only cover and actions vary. */
export function LibraryCardShell({
    ariaLabel,
    className,
    cover,
    title,
    updatedAt,
    meta,
    actions,
    onOpen,
    onPointerEnter,
    onPointerDown,
    onFocusCapture,
    openDisabled = false,
    draggable,
    dropTarget = false,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDrop,
}: LibraryCardShellProps) {
    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget || openDisabled) return;
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpen();
        }
    };

    return (
        <article
            className={cn("libtv-library-card", className)}
            draggable={draggable}
            data-drop-target={dropTarget ? "true" : undefined}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            onPointerEnter={onPointerEnter}
            onPointerDown={onPointerDown}
            onFocusCapture={onFocusCapture}
        >
            <div className="libtv-library-card-open" role="button" tabIndex={0} aria-label={ariaLabel} aria-disabled={openDisabled || undefined} onClick={() => !openDisabled && onOpen()} onKeyDown={handleKeyDown}>
                <div className="libtv-library-card-cover" aria-hidden="true">{cover}</div>
                <div className="libtv-library-card-body">
                    <div className="libtv-library-card-title" title={typeof title === "string" ? title : undefined}>{title}</div>
                    <div className="libtv-library-card-date">
                        {meta ? `${meta} · ` : null}
                        <LibraryTime value={updatedAt} />
                    </div>
                </div>
            </div>
            {actions}
        </article>
    );
}

export function formatLibraryDate(value: string) {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) return getActiveLocale() === "en" ? "Time unavailable" : "时间不可用";
    const date = new Date(timestamp);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

// Share one minute tick across the grid, without re-rendering the media previews.
const LibraryNow = createContext<Date | null>(null);

export function LibraryClock({ children }: { children: ReactNode }) {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const refresh = () => { if (!document.hidden) setNow(new Date()); };
        const timer = window.setInterval(refresh, 60_000);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, []);
    return <LibraryNow.Provider value={now}>{children}</LibraryNow.Provider>;
}

function LibraryTime({ value }: { value: string }) {
    const now = useContext(LibraryNow);
    const { locale, l } = useI18n();
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return <span>{l("时间不可用", "Time unavailable")}</span>;
    return <time dateTime={value} title={date.toLocaleString(locale === "en" ? "en-US" : "zh-CN")}>{formatLibraryTime(date, now ?? new Date(), locale)}</time>;
}

export function formatLibraryTime(date: Date, now: Date, locale: AppLocale = getActiveLocale()) {
    const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
    const clock = date.toTimeString().slice(0, 5);
    const isEn = locale === "en";
    if (date.toDateString() === now.toDateString()) {
        if (minutes >= 0 && minutes < 60) {
            if (isEn) return minutes === 0 ? "Edited just now" : `${minutes}m ago`;
            return minutes === 0 ? "刚刚编辑" : `${minutes} 分钟前`;
        }
        return isEn ? `Today ${clock}` : `今天 ${clock}`;
    }
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return isEn ? `Yesterday ${clock}` : `昨天 ${clock}`;
    if (isEn) {
        return date.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
        });
    }
    const year = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`;
    return `${year}${date.getMonth() + 1}月${date.getDate()}日`;
}
