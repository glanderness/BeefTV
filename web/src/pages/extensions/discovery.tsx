import { useNavigate, useSearchParams } from "react-router";
import { useI18n } from "@/i18n";
import { useUserStore } from "@/stores/use-user-store";
import { matchesPlugin, usePluginCards } from "./plugin-cards";
import { Popover } from "@/components/ui/base/popover";
import { Select } from "@/components/ui/base/select";
import { ExtensionGrid, SkillTile, type Card } from "./skill-tile";
import { kinds } from "../skills/skill-library";
import { scenes } from "./discovery-data";
import {
    AudioLines, Blocks, Boxes, ChevronLeft, ChevronRight, Clapperboard, Cloud, FolderOpen,
    Globe, Images, MoreHorizontal, LayoutGrid, PackageOpen, PenLine, ScanEye, Search, ShoppingBag, Sparkles,
    Star, WandSparkles, Workflow, type LucideIcon,
} from "lucide-react";
import { ExtensionPill } from "./extension-header";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useWorkspaceSwitchFade, workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";

import "./discovery.css";
import "./skill-directory.css";
import { Input } from "@/components/ui/base/input";

export function Rail({ title, children }: { title: string; children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const [ends, setEnds] = useState({ start: true, end: true });
    useEffect(() => {
        const rail = ref.current!;
        const update = () => {
            const start = rail.scrollLeft < 1;
            const end = rail.scrollWidth - rail.clientWidth - rail.scrollLeft < 1;
            setEnds((old) => (old.start === start && old.end === end ? old : { start, end }));
        };
        const observer = new ResizeObserver(update);
        observer.observe(rail);
        rail.addEventListener("scroll", update);
        return () => {
            observer.disconnect();
            rail.removeEventListener("scroll", update);
        };
    }, [children]);
    const move = (direction: number) => {
        const rail = ref.current!;
        const [first, second] = rail.children;
        const step = second ? second.getBoundingClientRect().x - first.getBoundingClientRect().x : rail.clientWidth;
        rail.scrollBy({ left: direction * step, behavior: workspaceMotionReduced() ? "instant" : "smooth" });
    };
    return (
        <section className="sk-section sk-rail-section">
            <div className="sk-line">
                <h2>{title}</h2>
                {!(ends.start && ends.end) && (
                    <div className="sk-arrows">
                        <button type="button" aria-label={title + "上一组"} disabled={ends.start} onClick={() => move(-1)}>
                            <ChevronLeft size={14} />
                        </button>
                        <button type="button" aria-label={title + "下一组"} disabled={ends.end} onClick={() => move(1)}>
                            <ChevronRight size={14} />
                        </button>
                    </div>
                )}
            </div>
            <div ref={ref} className="sk-rail">
                {children}
            </div>
        </section>
    );
}

type LibraryProps = {
    mine: boolean;
    view: string;
    change: (tab: string) => void;
    cards: Card[];
    hot: Card[];
    query: string;
    search: (value: string) => void;
    busy: boolean;
    settings?: ReactNode;
    hasDrafts?: boolean;
    status: ReactNode;
    pagination: ReactNode;
    create: () => void;
};

const SKILL_CATEGORY_EN: Record<string, string> = {
    全部: "All",
    完整工作流: "Full Workflows",
    剧本创作: "Scripting",
    "角色/场景": "Characters & Scenes",
    分镜与提示词: "Storyboards & Prompts",
    剪辑音频: "Editing & Audio",
    工具集成: "Integrations",
    生成服务: "Providers",
    画布工具: "Canvas Tools",
    素材集成: "Asset Sources",
    画布分析: "Analysis",
    电商创作: "E-Commerce",
    社区搜索: "Community",
};

const skillViews = [
    ["mine", "已安装", "Installed"],
    ["drafts", "编辑草稿", "Drafts"],
    ["publish", "投稿管理", "Submissions"],
] as const;

export function SkillLibraryNav({ view, change }: Pick<LibraryProps, "view" | "change">) {
    const { l } = useI18n();
    const plugins = useUserStore(state => state.features.pluginCenterEnabled);
    const skills = skillViews.some(([id]) => id === view);
    return (
        <nav className="sk-library-nav" aria-label={plugins ? l("我的技能与插件", "My Skills & Plugins") : l("我的技能", "My Skills")}>
            <ExtensionPill icon={Star} label={l("收藏", "Saved")} pressed={view === "saved"} onClick={() => view !== "saved" && change("saved")} />
            <ExtensionPill icon={Sparkles} label={l("技能", "Skills")} pressed={skills} onClick={() => change("mine")} />
            {plugins && <ExtensionPill icon={Blocks} label={l("插件", "Plugins")} pressed={view === "installed-plugins"} onClick={() => change("installed-plugins")} />}
        </nav>
    );
}

export function SkillViews({ view, change, settings, hasDrafts }: Pick<LibraryProps, "view" | "change" | "settings" | "hasDrafts">) {
    const { isEn, l } = useI18n();
    const trigger = useRef<HTMLButtonElement>(null);
    const first = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const items = skillViews.filter(([id]) => id !== view && (id !== "drafts" || hasDrafts));
    return (
        <Popover trigger="click" placement="bottomRight" arrow={false} open={open} onOpenChange={setOpen}
            afterOpenChange={shown => { if (shown && trigger.current?.matches(":focus-visible")) first.current?.focus(); }}
            classNames={{ root: "app-menu-popup", container: "app-menu-surface" }}
            content={<div className="sk-more-panel" onKeyDown={event => {
                if (event.key === "Escape") {
                    setOpen(false);
                    trigger.current?.focus();
                }
            }}>
                {items.map(([id, zhLabel, enLabel], index) => {
                    const label = isEn ? enLabel : zhLabel;
                    return (
                        <button key={id} type="button" ref={index === 0 ? first : undefined} className="app-menu-row" onClick={() => { setOpen(false); change(id); }}>
                            {id === "drafts" && hasDrafts ? l(`${label}（有未保存草稿）`, `${label} (unsaved)`) : label}
                        </button>
                    );
                })}
                {settings}
            </div>}>
            <button ref={trigger} className="extension-pill sk-tool" type="button" aria-label={hasDrafts ? l("技能管理（有编辑草稿）", "Manage skills (unsaved drafts)") : l("技能管理", "Manage skills")} aria-expanded={open}>
                <MoreHorizontal size={17} />
                {hasDrafts && <span className="ml-0.5 size-1.5 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />}
            </button>
        </Popover>
    );
}

export function DirectorySearch({ label, query, search }: Pick<LibraryProps, "query" | "search"> & { label: string }) {
    return <Input prefix={<Search size={15} />} placeholder={label} aria-label={label} value={query} allowClear
        onChange={event => search(event.target.value)} />;
}

type MarketProps = Pick<LibraryProps, "hot" | "cards" | "query" | "search" | "busy" | "status"> & {
    noun: "技能" | "插件";
    categories: readonly string[];
    category: string;
    onCategory: (category: string) => void;
    searchControl?: ReactNode;
    searchSuggestions?: ReactNode;
    pagination?: ReactNode;
};

const categoryIcons = new Map<string, LucideIcon>([
    ["全部", LayoutGrid],
    ["完整工作流", Workflow],
    ["剧本创作", PenLine],
    ["角色/场景", Images],
    ["分镜与提示词", Clapperboard],
    ["剪辑音频", AudioLines],
    ["工具集成", Boxes],
    ["生成服务", Cloud],
    ["画布工具", WandSparkles],
    ["素材集成", FolderOpen],
    ["画布分析", ScanEye],
    ["电商创作", ShoppingBag],
    ["社区搜索", Globe],
]);

export function CatalogLoading() {
    return (
        <div className="sk-grid sk-grid-compact sk-loading" role="status" aria-label="正在加载">
            {Array.from({ length: 6 }, (_, index) => (
                <div key={index} className="sk-card sk-compact" aria-hidden="true">
                    <span className="sk-media" /><span className="sk-copy" />
                </div>
            ))}
        </div>
    );
}

export function CatalogEmpty({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <div className="sk-blank" role="status">
            <PackageOpen size={28} strokeWidth={1.5} />
            <strong>{title}</strong>
            {children && <div className="sk-empty-actions">{children}</div>}
        </div>
    );
}

export function MarketCatalog({ noun, hot, cards, query, search, busy, status, categories, category, onCategory, searchControl, searchSuggestions, pagination }: MarketProps) {
    const { isEn, l } = useI18n();
    const scroll = useRef<HTMLDivElement>(null);
    const filtering = category !== "全部" || !!query.trim();
    const hotIds = !filtering && hot.length ? new Set(hot.map(card => card.id)) : null;
    const directoryCards = hotIds ? cards.filter(card => !hotIds.has(card.id)) : cards;
    const displayNoun = noun === "插件" ? l("插件", "Plugins") : l("技能", "Skills");
    const displayCategory = isEn ? (SKILL_CATEGORY_EN[category] ?? category) : category;
    const title = hotIds ? l(`更多${noun}`, `More ${displayNoun}`)
        : !searchControl && query.trim() ? l("搜索结果", "Search Results")
        : category === "全部" ? l(`全部${noun}`, `All ${displayNoun}`) : displayCategory;
    const results = useWorkspaceSwitchFade(category);
    useLayoutEffect(() => {
        if (scroll.current) scroll.current.scrollTop = 0;
    }, [category, query]);
    return (
        <div ref={scroll} className={searchSuggestions ? "sk-scroll sk-community-start" : "sk-scroll"}>
            {hotIds && (
                <Rail title={l("热门推荐", "Featured")}>
                    {hot.map(card => <SkillTile key={card.id} card={card} featured busy={busy} />)}
                </Rail>
            )}
            <section className="sk-section sk-directory">
                <div className="sk-tools sk-market-tools">
                    {!searchControl && <div className="sk-market-heading">
                        <h2>{title}{!status && !hotIds && <span>{directoryCards.length}</span>}</h2>
                        <DirectorySearch label={l(`搜索${noun}`, `Search ${displayNoun.toLowerCase()}`)} query={query} search={search} />
                    </div>}
                    <nav className="sk-market-nav" aria-label={l(`${noun}分类`, `${displayNoun} categories`)}>
                        {categories.map(label => (
                            <ExtensionPill key={label} icon={categoryIcons.get(label) ?? Blocks} label={isEn ? (SKILL_CATEGORY_EN[label] ?? label) : label} pressed={label === category}
                                onClick={event => {
                                    onCategory(label);
                                    event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                                }} />
                        ))}
                    </nav>
                    {searchControl && <div className="sk-market-heading">
                        <h2>{title}</h2>
                        {searchControl}
                        {searchSuggestions}
                    </div>}
                </div>
                <div ref={results} className="sk-results">
                    {status || (directoryCards.length ? <CardGrid cards={directoryCards} busy={busy} /> : hotIds ? (
                        <p className="text-xs text-[var(--user-ink-muted)] py-4">{l("以上为当前全部推荐", "You've reached the end of featured items")}</p>
                    ) : (
                        <CatalogEmpty title={l(`没有匹配的${noun}`, `No matching ${displayNoun.toLowerCase()}`)}>
                            {filtering && <button type="button" onClick={() => {
                                search("");
                                onCategory("全部");
                            }}>{l("清除筛选", "Clear Filters")}</button>}
                        </CatalogEmpty>
                    ))}
                </div>
                {pagination}
            </section>
        </div>
    );
}

export function Catalog(props: LibraryProps) {
    const [scene, setScene] = useState("全部");
    if (props.mine) return <Library {...props} />;
    return <MarketCatalog {...props} noun="技能" categories={scenes} category={scene} onCategory={setScene}
        cards={props.cards.filter(card => scene === "全部" || scene === card.scene)} />;
}

function CardGrid({ cards, busy, title }: { cards: Card[]; busy: boolean; title?: string }) {
    if (!cards.length) return null;
    return (
        <section className="sk-card-group" aria-label={title}>
            {title && <h2>{title}</h2>}
            <ExtensionGrid>
                {cards.map(item => <SkillTile key={item.id} card={item} busy={busy} />)}
            </ExtensionGrid>
        </section>
    );
}

function Library({ view, change, cards, query, search, busy, settings, hasDrafts, status, pagination, create }: LibraryProps) {
    const { isEn, l } = useI18n();
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const saved = view === "saved";
    const mixed = useUserStore(state => state.features.pluginCenterEnabled) && saved;
    const { card, favorites, favoriteWarning } = usePluginCards(pluginFavorite => navigate("/skills?tab=plugins", { state: { pluginFavorite } }));
    const kindLabelMap: Record<string, string> = {
        全部类型: l("全部类型", "All Types"),
        全部技能: l("全部技能", "All Skills"),
        插件: l("插件", "Plugins"),
        Skill: l("通用技能", "General Skills"),
    };
    const options = ["全部类型", ...(mixed ? ["全部技能", "插件"] : []), ...kinds].map(value => ({
        label: kindLabelMap[value] ?? (isEn ? (SKILL_CATEGORY_EN[value] ?? value) : value), value,
    }));
    const [kind, setKind] = useState(() => options.find(option => option.value === params.get("kind"))?.value ?? "全部类型");
    const [enabledFilter, setEnabledFilter] = useState<"all" | "enabled" | "disabled">("all");
    const rememberFilters = (type: string, text: string) => {
        if (!saved) return;
        const next = new URLSearchParams(params);
        if (type === "全部类型") next.delete("kind");
        else next.set("kind", type);
        if (text) next.set("q", text);
        else next.delete("q");
        setParams(next, { replace: true });
    };
    const all = kind === "全部类型";
    const statusFilteredCards = view === "mine"
        ? cards.filter(item => enabledFilter === "all" || (enabledFilter === "enabled" ? item.enabled === true : item.enabled === false))
        : cards;
    const skills = statusFilteredCards.filter(item => all || kind === "全部技能" || kind === item.kind);
    const plugins = mixed && (all || kind === "插件") ? favorites.filter(item => matchesPlugin(item, query)).map(card) : [];
    const noun = saved ? l("收藏", "saved items") : view === "drafts" ? l("草稿", "drafts") : l("技能", "skills");
    const hasFilters = Boolean(query) || !all || (view === "mine" && enabledFilter !== "all");
    return (
        <div className="sk-scroll">
            {favoriteWarning}
            <section className="sk-section sk-directory">
                <div className="sk-tools">
                    <SkillLibraryNav view={view} change={change} />
                    <DirectorySearch label={l(`搜索${noun}`, `Search ${noun}`)} query={query} search={value => {
                        search(value);
                        rememberFilters(kind, value);
                    }} />
                    {view === "mine" && (
                        <Select aria-label={l("启用状态", "Status")} value={enabledFilter} options={[
                            { label: l("全部状态", "All Status"), value: "all" },
                            { label: l("已启用", "Enabled"), value: "enabled" },
                            { label: l("未启用", "Disabled"), value: "disabled" },
                        ]} onChange={setEnabledFilter} />
                    )}
                    <Select aria-label={l("类型", "Type")} value={kind} options={options} onChange={value => {
                        setKind(value);
                        rememberFilters(value, query);
                    }} />
                    {!saved && <SkillViews view={view} change={change} settings={settings} hasDrafts={hasDrafts} />}
                </div>
                {view === "drafts" && <h2 className="sk-subheading">{l("编辑草稿", "Drafts")}</h2>}
                {kind !== "插件" && status}
                {!status && <CardGrid cards={skills} busy={busy} title={mixed && all ? l("技能", "Skills") : undefined} />}
                {kind !== "插件" && pagination}
                <CardGrid cards={plugins} busy={false} title={all ? l("插件", "Plugins") : undefined} />
                {(!status || kind === "插件") && !skills.length && !plugins.length && (
                    <CatalogEmpty title={hasFilters ? l(`没有匹配的${noun}`, `No matching ${noun}`) : l(`暂无${noun}`, `No ${noun} yet`)}>
                        {hasFilters ? (
                            <button type="button" onClick={() => {
                                setKind("全部类型");
                                setEnabledFilter("all");
                                search("");
                                rememberFilters("全部类型", "");
                            }}>{l("清除筛选", "Clear Filters")}</button>
                        ) : <>
                            {saved || view === "mine" ? <button type="button" onClick={() => change("market")}>{l("发现技能", "Explore Skills")}</button> :
                                <button type="button" onClick={create}>{l("新建技能", "New Skill")}</button>}
                            {mixed && <button type="button" onClick={() => change("plugins")}>{l("发现插件", "Explore Plugins")}</button>}
                        </>}
                    </CatalogEmpty>
                )}
            </section>
        </div>
    );
}
