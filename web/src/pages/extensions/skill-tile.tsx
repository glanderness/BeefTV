import { useEffect, useRef, useState, type MouseEventHandler, type ReactNode } from "react";
import { workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";
import { Sparkles, Star } from "lucide-react";
import { BrandLogo } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { skillDisplayName, skillSummary } from "@/pages/skills/skill-presentation";

export type Card = {
    id: string;
    name: string;
    scene: string;
    author: string;
    description: string;
    kind: string;
    enabled?: boolean;
    statusLabel?: string;
    statusTone?: "active" | "muted" | "update";
    localId?: string;
    artwork?: ReactNode;
    brandFallback?: boolean;
    cover?: string;
    video?: string;
    builtin?: string;
    open: () => void;
    favorite?: boolean;
    save?: () => void;
    menu?: ReactNode;
    managed?: boolean;
    quick?: { label: string; run: () => void };
};

export function Media({ card, detail = false }: { card: Card; detail?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    const [controls, setControls] = useState(false);
    const [failedVideo, setFailedVideo] = useState<string>();
    const [failedCover, setFailedCover] = useState<string>();
    useEffect(() => {
        if (!card.video || detail || workspaceMotionReduced()) return;
        const node = ref.current!;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.01 });
        observer.observe(node);
        return () => observer.disconnect();
    }, [card.video, detail]);
    const coverUrl = card.cover ? resolveEmbeddedAssetUrl(card.cover) : undefined;
    const videoUrl = card.video ? resolveEmbeddedAssetUrl(card.video) : undefined;
    return (
        <div className="sk-media" ref={ref}>
            {videoUrl && (detail || visible) && videoUrl !== failedVideo ? (
                <video
                    muted
                    loop
                    playsInline
                    controls={detail && (controls || workspaceMotionReduced() || window.matchMedia("(hover: none)").matches)}
                    tabIndex={detail ? 0 : -1}
                    onPointerEnter={() => setControls(true)}
                    onFocus={() => setControls(true)}
                    onPointerLeave={() => setControls(false)}
                    onBlur={() => setControls(false)}
                    autoPlay={!workspaceMotionReduced()}
                    poster={coverUrl}
                    src={videoUrl}
                    onError={() => setFailedVideo(videoUrl)}
                />
            ) : coverUrl && coverUrl !== failedCover ? (
                <img loading="lazy" alt="" src={coverUrl} onError={() => setFailedCover(coverUrl)} />
            ) : card.brandFallback ? (
                <span className="sk-brand-cover" aria-hidden="true">
                    <BrandLogo fallback="BeefTV" />
                </span>
            ) : (
                <Sparkles size={48} strokeWidth={1.2} />
            )}
        </div>
    );
}

export function Byline({ card }: { card: Card }) {
    return card.author ? <span className="sk-byline">@{card.author}</span> : null;
}

export function ExtensionGrid({ children }: { children: ReactNode }) {
    return <div className="sk-grid sk-grid-compact">{children}</div>;
}

type TileProps = {
    name: string;
    artwork: ReactNode;
    subtitle?: ReactNode;
    subtitleTone?: "active" | "muted" | "update";
    actions?: ReactNode;
    onOpen: MouseEventHandler<HTMLButtonElement>;
    openLabel?: string;
    featured?: boolean;
    children?: ReactNode;
};

export function ExtensionTile({ name, artwork, subtitle, subtitleTone, actions, onOpen, openLabel, featured, children }: TileProps) {
    return (
        <article className={featured ? "sk-card sk-feature" : "sk-card sk-compact"} data-status-tone={subtitleTone}>
            {artwork}
            <div className="sk-copy">
                <h3>
                    <button type="button" onClick={onOpen} title={name} aria-label={openLabel}>{name}</button>
                </h3>
                {subtitle && <span className="sk-tag" data-tone={subtitleTone}>{subtitle}</span>}
                {children}
            </div>
            {actions && <div className="sk-corner">{actions}</div>}
        </article>
    );
}

export function SkillTile({ card, featured, busy }: { card: Card; featured?: boolean; busy: boolean }) {
    const { l } = useI18n();
    const displayName = skillDisplayName(card.name, card.builtin);
    const summary = skillSummary(card.description, card.builtin);
    const favorite = !card.managed && card.save && (
        <button type="button" aria-label={card.favorite ? l("取消收藏", "Remove from favorites") : l("收藏", "Add to favorites")} aria-pressed={card.favorite} onClick={card.save} disabled={busy}>
            <Star size={16} fill={card.favorite ? "currentColor" : "none"} aria-hidden="true" />
        </button>
    );
    return (
        <ExtensionTile
            name={displayName}
            featured={featured}
            artwork={card.artwork ?? <Media card={card} />}
            onOpen={card.open}
            subtitle={!featured && card.statusLabel ? card.statusLabel : undefined}
            subtitleTone={!featured ? card.statusTone : undefined}
            actions={<>
                {!featured && card.quick && (
                    <button type="button" className="sk-quick" disabled={busy} onClick={card.quick.run}
                        aria-label={l(`${card.quick.label}${displayName}`, `${card.quick.label} ${displayName}`)}>{card.quick.label}</button>
                )}
                {!featured && card.menu}
                {favorite}
            </>}
        >
            {summary ? <p className="sk-desc" title={summary}>{summary}</p> : null}
        </ExtensionTile>
    );
}
