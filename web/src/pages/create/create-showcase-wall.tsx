import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { useI18n } from "@/i18n";
import { Play } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
    getVisibleShowcaseCategories,
    filterShowcaseCases,
    localizeShowcaseCase,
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
                alt=""
                loading="lazy"
                decoding="async"
            />
            {allowPreview ? (
                <ShowcasePreviewVideo previewVideoUrl={item.previewVideoUrl} posterUrl={item.posterUrl} />
            ) : null}
            <div className="launchpad-showcase-scrim" aria-hidden="true" />
            <span className="launchpad-showcase-play-dot" aria-hidden="true">
                <Play size={11} fill="currentColor" strokeWidth={0} />
            </span>
        </div>
    );
}

const SHOWCASE_CATEGORY_EN: Record<ShowcaseCategory, string> = {
    全部: "All",
    模型直出: "Direct Gen",
    爆款复刻: "Viral Remix",
    漫剧短剧: "Short Drama",
    电商带货: "Commerce UGC",
    口播剪辑: "Talking Head",
};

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
    const { isEn, l } = useI18n();
    const visibleCategories = useMemo(() => getVisibleShowcaseCategories(cases), [cases]);
    const [category, setCategory] = useState<ShowcaseCategory>("全部");
    const [hoveredCaseId, setHoveredCaseId] = useState<string | null>(null);
    const cardRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const tabsContainerRef = useRef<HTMLDivElement | null>(null);
    const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const [indicator, setIndicator] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

    const activeCategory = visibleCategories.includes(category) ? category : "全部";

    const gridRef = useWorkspaceSwitchFade(activeCategory);
    const visibleCases = useMemo(
        () => filterShowcaseCases(cases, activeCategory),
        [cases, activeCategory],
    );

    useLayoutEffect(() => {
        const container = tabsContainerRef.current;
        const activeTab = tabRefs.current[activeCategory];
        if (!container || !activeTab) {
            setIndicator(null);
            return;
        }
        const update = () => {
            const left = activeTab.offsetLeft;
            const top = activeTab.offsetTop;
            const width = activeTab.offsetWidth;
            const height = activeTab.offsetHeight;
            if (width > 0) {
                setIndicator({ left, top, width, height });
            }
        };
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(container);
        observer.observe(activeTab);
        return () => observer.disconnect();
    }, [activeCategory, visibleCategories.length]);

    if (!cases.length) return null;

    return (
        <section className="launchpad-showcase-wall" aria-label={l("案例墙", "Featured Templates")}>
            <div className="launchpad-showcase-head">
                <div
                    ref={tabsContainerRef}
                    className="launchpad-showcase-tabs"
                    data-indicator-ready={indicator ? "true" : undefined}
                    role="tablist"
                    aria-label={l("案例分类", "Template categories")}
                >
                    {indicator ? (
                        <span
                            className="launchpad-showcase-tab-indicator"
                            aria-hidden="true"
                            style={{
                                width: `${indicator.width}px`,
                                height: `${indicator.height}px`,
                                transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
                            }}
                        />
                    ) : null}
                    {visibleCategories.map((tab) => {
                        const selected = activeCategory === tab;
                        return (
                            <button
                                key={tab}
                                ref={(el) => { tabRefs.current[tab] = el; }}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                className="launchpad-showcase-tab"
                                onClick={() => setCategory(tab)}
                            >
                                {isEn ? (SHOWCASE_CATEGORY_EN[tab] ?? tab) : tab}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="launchpad-showcase-grid" ref={gridRef}>
                {visibleCases.map((rawItem) => {
                    const item = localizeShowcaseCase(rawItem, isEn);
                    const active = activeCaseId === rawItem.id;
                    const previewActive = hoveredCaseId === rawItem.id;
                    return (
                        <button
                            key={rawItem.id}
                            ref={(el) => { cardRefs.current[rawItem.id] = el; }}
                            type="button"
                            className="launchpad-showcase-card"
                            data-active={active ? "true" : undefined}
                            data-preview={previewActive ? "true" : undefined}
                            disabled={disabled}
                            onMouseEnter={() => setHoveredCaseId(rawItem.id)}
                            onMouseLeave={() => setHoveredCaseId((cur) => (cur === rawItem.id ? null : cur))}
                            onFocus={() => setHoveredCaseId(rawItem.id)}
                            onBlur={() => setHoveredCaseId((cur) => (cur === rawItem.id ? null : cur))}
                            onClick={() => onSelectCase(rawItem, cardRefs.current[rawItem.id] ?? null)}
                        >
                            <div className="launchpad-showcase-media">
                                <ShowcaseCoverMedia item={item} previewActive={previewActive} />
                            </div>
                            <div className="launchpad-showcase-body">
                                <h3 className="launchpad-showcase-card-title">{item.title}</h3>
                                {item.subtitle ? (
                                    <p className="launchpad-showcase-card-sub">{item.subtitle}</p>
                                ) : null}
                            </div>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
