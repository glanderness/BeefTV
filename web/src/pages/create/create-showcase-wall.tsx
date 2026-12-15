import { ArrowUpRight, Film, Play, Sparkles } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import {
    SHOWCASE_CATEGORIES,
    filterShowcaseCases,
    type CreateShowcaseCase,
    type ShowcaseCategory,
} from "./create-showcase-cases";
import "./create-showcase-wall.css";

function isShowcaseMotionReduced(): boolean {
    if (typeof window === "undefined") return true;
    const reducedMedia = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const noMotionClass = typeof document !== "undefined" && document.documentElement?.classList?.contains("no-motion");
    return Boolean(reducedMedia || noMotionClass);
}

function ShowcasePreviewVideo({ previewVideoUrl, posterUrl }: { previewVideoUrl: string; posterUrl: string }) {
    const [ready, setReady] = useState(false);
    const videoRef = useRef<HTMLVideoElement | null>(null);

    useEffect(() => {
        return () => {
            const el = videoRef.current;
            if (!el) return;
            el.pause();
            el.removeAttribute("src");
            el.load();
        };
    }, []);

    return (
        <video
            ref={videoRef}
            className="launchpad-showcase-video"
            data-ready={ready ? "true" : undefined}
            src={previewVideoUrl}
            poster={posterUrl}
            autoPlay
            muted
            loop
            playsInline
            preload="none"
            aria-hidden="true"
            onCanPlay={() => setReady(true)}
        />
    );
}

function ShowcaseCoverMedia({ item, previewActive }: { item: CreateShowcaseCase; previewActive: boolean }) {
    const allowPreview = previewActive && !isShowcaseMotionReduced();
    return (
        <div className={`launchpad-showcase-cover is-${item.coverVariant}`}>
            <img
                className="launchpad-showcase-poster"
                src={item.posterUrl}
                alt={item.title}
                loading="lazy"
                decoding="async"
            />
            {allowPreview ? (
                <ShowcasePreviewVideo previewVideoUrl={item.previewVideoUrl} posterUrl={item.posterUrl} />
            ) : null}
            <div className="launchpad-showcase-scrim" aria-hidden="true" />
            <span className="launchpad-showcase-play-pill">
                <Play size={11} aria-hidden="true" />
                <span>做同款</span>
            </span>
        </div>
    );
}

export function CreateShowcaseWall({
    cases,
    activeCaseId,
    disabled,
    onSelectCase,
}: {
    cases: readonly CreateShowcaseCase[];
    activeCaseId?: string | null;
    disabled?: boolean;
    onSelectCase: (item: CreateShowcaseCase, sourceEl: HTMLElement | null) => void;
}) {
    const [category, setCategory] = useState<ShowcaseCategory>("全部");
    const [hoveredCaseId, setHoveredCaseId] = useState<string | null>(null);
    const cardRefs = useRef<Record<string, HTMLButtonElement | null>>({});

    const visibleCases = useMemo(
        () => filterShowcaseCases(cases, category),
        [cases, category],
    );

    if (!cases.length) return null;

    return (
        <section className="launchpad-showcase-wall" aria-label="精选同款案例墙">
            <div className="launchpad-showcase-head">
                <div className="launchpad-showcase-title-group">
                    <span className="launchpad-showcase-eyebrow">
                        <Film size={13} aria-hidden="true" />
                        <span>一秒做同款案例墙</span>
                    </span>
                    <p className="launchpad-showcase-lead">
                        悬停实机成片预览动效，点选任意标杆案例飞入上方对话台，只需替换主角或商品即可开拍
                    </p>
                </div>

                <div className="launchpad-showcase-tabs" role="tablist" aria-label="案例行业分类">
                    {SHOWCASE_CATEGORIES.map((tab) => {
                        const selected = category === tab;
                        return (
                            <button
                                key={tab}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                className="launchpad-showcase-tab"
                                onClick={() => setCategory(tab)}
                            >
                                {tab}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="launchpad-showcase-grid" key={category}>
                {visibleCases.map((item, index) => {
                    const active = activeCaseId === item.id;
                    const previewActive = hoveredCaseId === item.id;
                    const staggerStyle = {
                        "--showcase-stagger": `${Math.min(index, 7) * 24}ms`,
                    } as CSSProperties;
                    return (
                        <button
                            key={item.id}
                            ref={(el) => { cardRefs.current[item.id] = el; }}
                            type="button"
                            className="launchpad-showcase-card"
                            style={staggerStyle}
                            data-active={active ? "true" : undefined}
                            data-preview={previewActive ? "true" : undefined}
                            disabled={disabled}
                            onMouseEnter={() => setHoveredCaseId(item.id)}
                            onMouseLeave={() => setHoveredCaseId((cur) => (cur === item.id ? null : cur))}
                            onFocus={() => setHoveredCaseId(item.id)}
                            onBlur={() => setHoveredCaseId((cur) => (cur === item.id ? null : cur))}
                            onClick={() => onSelectCase(item, cardRefs.current[item.id] ?? null)}
                        >
                            <div className="launchpad-showcase-media">
                                <ShowcaseCoverMedia item={item} previewActive={previewActive} />
                                <span className="launchpad-showcase-badge">{item.badge}</span>
                                <span className="launchpad-showcase-meta-tag">
                                    {item.aspect} · {item.durationLabel}
                                </span>
                            </div>
                            <div className="launchpad-showcase-body">
                                <div className="launchpad-showcase-card-top">
                                    <span className="launchpad-showcase-category">{item.category}</span>
                                    <span className="launchpad-showcase-action">
                                        <Sparkles size={11} aria-hidden="true" />
                                        <span>飞入工作台</span>
                                        <ArrowUpRight size={11} aria-hidden="true" />
                                    </span>
                                </div>
                                <h3 className="launchpad-showcase-card-title">{item.title}</h3>
                                <p className="launchpad-showcase-card-sub">{item.subtitle}</p>
                                {item.phaseTag ? (
                                    <span className="launchpad-showcase-phase-tag">{item.phaseTag}</span>
                                ) : null}
                            </div>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
