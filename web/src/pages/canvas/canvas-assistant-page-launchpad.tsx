import { Dropdown } from "@/components/ui/base/dropdown";
import { Popover } from "@/components/ui/base/popover";
import { BookOpen, ChevronDown, Clapperboard, Film, Palette, Scissors, ShieldCheck, Sparkles } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from "react";

import { useI18n } from "@/i18n";
import { ASSISTANT_STARTER_PROMPTS } from "./canvas-assistant-copy";
import { DIRECTOR_STYLE_STARTERS, type DirectorStyleStarter } from "./canvas-assistant-director-actions";
import { dismissLaunchpadMenuOnEscape, getLaunchpadMenuContainer, launchpadMenuAlign, launchpadMenuFade, useAssistantMenuPanel } from "./canvas-assistant-launchpad-menu";

export type AssistantPageStarter = {
    id: string;
    skillId: string;
    title: string;
    shortTitle?: string;
    description: string;
    prompt: string;
};

type Props = {
    heroEyebrow?: ReactNode;
    heroTitle?: ReactNode;
    heroSubtitle?: string;
    composer: ReactNode;
    error: ReactNode;
    starters?: readonly AssistantPageStarter[];
    styleStarters?: readonly DirectorStyleStarter[];
    activeStarterId: string | null;
    startersDisabled?: boolean;
    launchingToCanvas?: boolean;
    onSelectStarter: (starter: AssistantPageStarter) => void;
    onSelectStyleStarter?: (starter: DirectorStyleStarter) => void;
    showcaseSection?: ReactNode;
};

function starterIconFor(id: string): ComponentType<{ size?: number; strokeWidth?: number }> {
    switch (id) {
        case "viral-video-clone":
            return Film;
        case "short-drama-series":
            return BookOpen;
        case "product-multilingual-ugc":
            return Clapperboard;
        case "talking-head-auto-edit":
            return Scissors;
        case "beeftv-drama-precheck":
            return ShieldCheck;
        default:
            return Sparkles;
    }
}

function useShowcaseDisclosure() {
    const [state, setState] = useState<"closed" | "open" | "closing">("closed");
    const expanded = state === "open";
    const panel = useRef<HTMLDivElement>(null);
    const animation = useRef<Animation | null>(null);

    useLayoutEffect(() => {
        const node = panel.current;
        if (!node) {
            animation.current = null;
            return;
        }
        const previous = animation.current;
        const interrupted = previous?.playState === "running";
        const startHeight = node.getBoundingClientRect().height;
        const startOpacity = getComputedStyle(node).opacity;
        previous?.cancel();
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("no-motion")) {
            if (!expanded) setState("closed");
            return;
        }

        // A single-column gallery can span many screens. Animate only the visible portion.
        const visibleHeight = Math.min(node.scrollHeight, window.innerHeight - node.getBoundingClientRect().top);
        const collapsed = { height: "0px", opacity: 0 };
        const openFrame = { height: `${visibleHeight}px`, opacity: 1 };
        const from = interrupted
            ? { height: `${startHeight}px`, opacity: startOpacity }
            : expanded ? collapsed : openFrame;
        const effect = node.animate([from, expanded ? openFrame : collapsed], {
            duration: expanded ? 340 : 280,
            easing: "cubic-bezier(0.32, 0, 0.18, 1)",
            fill: expanded ? "none" : "forwards",
        });
        animation.current = effect;
        if (!expanded) effect.onfinish = () => setState("closed");
        return () => { effect.onfinish = null; };
    }, [state, expanded]);

    return {
        panel,
        expanded,
        mounted: state !== "closed",
        toggle: () => setState(current => current === "open" ? "closing" : "open"),
    };
}

export function CanvasAssistantPageLaunchpad({
    heroEyebrow,
    heroTitle,
    heroSubtitle,
    composer,
    error,
    starters,
    styleStarters,
    activeStarterId,
    startersDisabled = false,
    launchingToCanvas = false,
    onSelectStarter,
    onSelectStyleStarter,
    showcaseSection,
}: Props) {
    const { l } = useI18n();
    const showcase = useShowcaseDisclosure();
    const showcaseId = useId();
    const [styleMenuOpen, setStyleMenuOpen] = useState(false);
    const styleTrigger = useRef<HTMLButtonElement>(null);
    const stylePanel = useAssistantMenuPanel(styleMenuOpen && !startersDisabled, styleTrigger, "above");
    const dismissStyleOnEscape = (event: KeyboardEvent) =>
        dismissLaunchpadMenuOnEscape(event, () => setStyleMenuOpen(false), styleTrigger.current);

    return (
        <div className="canvas-assistant-page-launchpad" data-launching={launchingToCanvas ? "true" : undefined}>
            <div className="canvas-assistant-launchpad-drag-strip" aria-hidden="true" />
            <div className="canvas-assistant-page-launchpad-inner">
                <div className="canvas-assistant-page-hero">
                    {heroEyebrow ? <div className="canvas-assistant-page-eyebrow">{heroEyebrow}</div> : null}
                    <h1 className="canvas-assistant-page-hero-title">{heroTitle || l("开始下一部作品", "Start your next production")}</h1>
                    {heroSubtitle ? <p className="canvas-assistant-page-hero-sub">{heroSubtitle}</p> : null}
                </div>

                <div className="canvas-assistant-page-composer-stage" data-launchpad-composer-target="true">{composer}</div>

                {error}

                {starters?.length || (styleStarters?.length && onSelectStyleStarter) || showcaseSection ? (
                    <section className="canvas-assistant-page-starters" aria-label={l("快捷工作流", "Quick workflows")}>
                        <div className="canvas-assistant-page-starter-row">
                            {starters?.map((starter) => {
                                const selected = activeStarterId === starter.id;
                                const Icon = starterIconFor(starter.id);
                                return (
                                    <button
                                        key={starter.id}
                                        type="button"
                                        className="canvas-assistant-page-starter-pill"
                                        aria-label={starter.title}
                                        aria-pressed={selected}
                                        disabled={startersDisabled}
                                        onClick={() => onSelectStarter(starter)}
                                    >
                                        <Icon size={14} strokeWidth={1.75} />
                                        <span>{starter.shortTitle || starter.title}</span>
                                    </button>
                                );
                            })}

                            {styleStarters?.length && onSelectStyleStarter ? (
                                <Popover
                                    open={styleMenuOpen && !startersDisabled}
                                    onOpenChange={(next) => setStyleMenuOpen(next && !startersDisabled)}
                                    trigger="click"
                                    placement="top"
                                    motion={{ motionName: launchpadMenuFade }}
                                    align={launchpadMenuAlign}
                                    getPopupContainer={getLaunchpadMenuContainer}
                                    classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
                                    arrow={false}
                                    content={
                                        <div ref={stylePanel} className="studio-style-popover" role="menu" aria-label={l("导演风格模板", "Director style presets")} onKeyDownCapture={dismissStyleOnEscape}>
                                            {styleStarters.map((starter) => (
                                                <button
                                                    key={starter.id}
                                                    type="button"
                                                    role="menuitem"
                                                    className="studio-style-popover-item app-menu-row"
                                                    disabled={startersDisabled}
                                                    onClick={() => {
                                                        setStyleMenuOpen(false);
                                                        onSelectStyleStarter(starter);
                                                    }}
                                                >
                                                    {starter.label}
                                                </button>
                                            ))}
                                        </div>
                                    }
                                >
                                    <button
                                        ref={styleTrigger}
                                        type="button"
                                        className="canvas-assistant-page-starter-pill"
                                        aria-haspopup="menu"
                                        aria-expanded={styleMenuOpen && !startersDisabled}
                                        onKeyDownCapture={styleMenuOpen ? dismissStyleOnEscape : undefined}
                                        disabled={startersDisabled}
                                    >
                                        <Palette size={14} strokeWidth={1.75} />
                                        <span>{l("导演风格", "Director Styles")}</span>
                                        <ChevronDown size={13} strokeWidth={1.8} className="studio-starter-chevron" aria-hidden="true" />
                                    </button>
                                </Popover>
                            ) : null}

                            {showcaseSection ? (
                                <button
                                    type="button"
                                    className="canvas-assistant-page-starter-pill canvas-assistant-page-showcase-toggle"
                                    aria-expanded={showcase.expanded}
                                    aria-controls={showcase.mounted ? showcaseId : undefined}
                                    onClick={showcase.toggle}
                                >
                                    <span>{showcase.expanded ? l("收起案例", "Hide Templates") : l("更多案例", "Templates")}</span>
                                    <ChevronDown size={13} strokeWidth={1.8} className="studio-starter-chevron" aria-hidden="true" />
                                </button>
                            ) : null}
                        </div>
                        {showcase.mounted && showcaseSection ? (
                            <div ref={showcase.panel} id={showcaseId} className="canvas-assistant-page-showcase-panel" inert={!showcase.expanded}>
                                {showcaseSection}
                            </div>
                        ) : null}
                    </section>
                ) : null}
            </div>
        </div>
    );
}

const SIDEBAR_STARTER_LABELS_ZH = ["拆分分镜", "完善选中镜头", "整理画布"] as const;
const SIDEBAR_STARTER_LABELS_EN = ["Break into shots", "Polish selected shots", "Organize canvas"] as const;
const SIDEBAR_STARTER_PROMPTS_EN = [
    "Break this script into a shot-by-shot storyboard",
    "Add framing, camera movement, and lighting details to the selected shots",
    "Organize canvas nodes cleanly and wire them in sequence",
] as const;

export function CanvasAssistantSidebarEmptyState({ onPickDraft, disabled }: { onPickDraft: (draft: string) => void; disabled: boolean }) {
    const { isEn, l } = useI18n();
    const labels = isEn ? SIDEBAR_STARTER_LABELS_EN : SIDEBAR_STARTER_LABELS_ZH;
    const prompts = isEn ? SIDEBAR_STARTER_PROMPTS_EN : ASSISTANT_STARTER_PROMPTS;
    return (
        <div className="canvas-assistant-empty">
            <h3>
                {isEn ? (
                    <>What shall we direct with <span className="canvas-assistant-brand whitespace-nowrap">BeefTV Agent</span>?</>
                ) : (
                    <>想和 <span className="canvas-assistant-brand whitespace-nowrap">BeefTV Agent</span> 一起做点什么？</>
                )}
            </h3>
            <div className="canvas-assistant-empty-actions" role="group" aria-label={l("创作快捷操作", "Quick actions")}>
                {labels.map((label, index) => (
                    <button key={label} type="button" className="canvas-assistant-empty-action" disabled={disabled}
                        onClick={() => onPickDraft(prompts[index]!)}>
                        {label}
                    </button>
                ))}
                <Dropdown trigger={["click"]} placement="bottom" disabled={disabled} menu={{
                    items: DIRECTOR_STYLE_STARTERS.map(starter => ({
                        key: starter.id, label: starter.label, onClick: () => onPickDraft(starter.draft),
                    })),
                }}>
                    <button type="button" className="canvas-assistant-empty-action" aria-haspopup="menu" disabled={disabled}>
                        {l("导演风格", "Director Styles")} <ChevronDown size={12} aria-hidden="true" />
                    </button>
                </Dropdown>
            </div>
        </div>
    );
}
