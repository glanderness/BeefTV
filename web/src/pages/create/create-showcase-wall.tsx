import { ArrowUpRight, Film, Play, Sparkles } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import {
    SHOWCASE_CATEGORIES,
    filterShowcaseCases,
    type CreateShowcaseCase,
    type ShowcaseCategory,
    type ShowcaseCoverVariant,
} from "./create-showcase-cases";
import "./create-showcase-wall.css";

function ShowcaseCoverArt({ variant, aspect }: { variant: ShowcaseCoverVariant; aspect: "9:16" | "16:9" }) {
    const gradientId = useId();
    const viewBox = aspect === "9:16" ? "0 0 180 220" : "0 0 240 150";
    return (
        <div className={`launchpad-showcase-cover is-${variant}`} aria-hidden="true">
            <svg className="launchpad-showcase-cover-svg" viewBox={viewBox} preserveAspectRatio="xMidYMid slice">
                <defs>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
                        <stop offset="100%" stopColor="currentColor" stopOpacity="0.04" />
                    </linearGradient>
                </defs>
                <rect width="100%" height="100%" fill={`url(#${gradientId})`} />
                {variant === "viral-swap" || variant === "viral-style" ? (
                    <>
                        <circle cx="42" cy="48" r="24" fill="currentColor" fillOpacity="0.18" />
                        <path d="M18 175 C56 120, 108 118, 162 175" stroke="currentColor" strokeOpacity="0.34" strokeWidth="2.5" fill="none" />
                        <rect x="64" y="64" width="52" height="72" rx="14" stroke="currentColor" strokeOpacity="0.48" strokeWidth="2" fill="currentColor" fillOpacity="0.1" />
                    </>
                ) : variant === "drama-hook" || variant === "drama-wuxia" ? (
                    <>
                        <path d="M22 140 L84 42 L148 140" stroke="currentColor" strokeOpacity="0.38" strokeWidth="2" fill="none" />
                        <circle cx="90" cy="72" r="22" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" fill="currentColor" fillOpacity="0.14" />
                        <line x1="28" y1="168" x2="152" y2="168" stroke="currentColor" strokeOpacity="0.28" strokeWidth="3" strokeLinecap="round" />
                    </>
                ) : variant === "ugc-3beat" || variant === "ugc-skincare" ? (
                    <>
                        <rect x="52" y="40" width="76" height="114" rx="16" stroke="currentColor" strokeOpacity="0.42" strokeWidth="2" fill="currentColor" fillOpacity="0.1" />
                        <rect x="74" y="28" width="32" height="14" rx="5" fill="currentColor" fillOpacity="0.3" />
                        <circle cx="90" cy="96" r="18" fill="currentColor" fillOpacity="0.22" />
                    </>
                ) : (
                    <>
                        <rect x="34" y="34" width="112" height="76" rx="12" stroke="currentColor" strokeOpacity="0.38" strokeWidth="2" fill="currentColor" fillOpacity="0.08" />
                        <path d="M44 134 L136 134 M44 148 L112 148" stroke="currentColor" strokeOpacity="0.42" strokeWidth="3" strokeLinecap="round" />
                    </>
                )}
            </svg>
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
                        点选任意标杆案例，模板与对应模型/工作流技能将自动飞入上方对话台，只需替换主角或商品即可开拍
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

            <div className="launchpad-showcase-grid">
                {visibleCases.map((item) => {
                    const active = activeCaseId === item.id;
                    return (
                        <button
                            key={item.id}
                            ref={(el) => { cardRefs.current[item.id] = el; }}
                            type="button"
                            className="launchpad-showcase-card"
                            data-active={active ? "true" : undefined}
                            disabled={disabled}
                            onClick={() => onSelectCase(item, cardRefs.current[item.id] ?? null)}
                        >
                            <div className="launchpad-showcase-media">
                                <ShowcaseCoverArt variant={item.coverVariant} aspect={item.aspect} />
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
                            </div>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
