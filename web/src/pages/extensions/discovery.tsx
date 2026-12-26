import { useNavigate, useSearchParams } from "react-router";
import { useUserStore } from "@/stores/use-user-store";
import { matchesPlugin, usePluginCards } from "./plugin-cards";
import { Select } from "@/components/ui/base/select";
import { ExtensionGrid, SkillTile, type Card } from "./skill-tile";
import { kinds } from "../skills/skill-library";
import { scenes } from "./discovery-data";
import {
    AudioLines, Blocks, Boxes, ChevronLeft, ChevronRight, Clapperboard, Cloud, FolderOpen,
    Globe, Images, LayoutGrid, PackageOpen, PenLine, ScanEye, Search, ShoppingBag, Sparkles,
    Star, WandSparkles, Workflow, type LucideIcon,
} from "lucide-react";
import { ExtensionPill } from "./extension-header";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";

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

const skillViews = [
    ["mine", "已安装"],
    ["drafts", "编辑草稿"],
    ["publish", "投稿管理"],
];

export function SkillLibraryNav({ view, change }: Pick<LibraryProps, "view" | "change">) {
    const plugins = useUserStore(state => state.features.pluginCenterEnabled);
    const skills = skillViews.some(([id]) => id === view);
    return (
        <nav className="sk-library-nav" aria-label={plugins ? "我的技能与插件" : "我的技能"}>
            <ExtensionPill icon={Star} label="我的收藏" pressed={view === "saved"} onClick={() => view !== "saved" && change("saved")} />
            <ExtensionPill icon={Sparkles} label="我的技能" pressed={skills} onClick={() => change("mine")} />
            {plugins && <ExtensionPill icon={Blocks} label="我的插件" pressed={view === "installed-plugins"} onClick={() => change("installed-plugins")} />}
        </nav>
    );
}

export function SkillViews({ view, change, settings, hasDrafts }: Pick<LibraryProps, "view" | "change" | "settings" | "hasDrafts">) {
    return (
        <div className="sk-skill-views">
            <nav aria-label="技能管理">
                {skillViews.filter(([id]) => id !== "drafts" || hasDrafts).map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={id === view} onClick={() => change(id)}>{label}</button>
                ))}
            </nav>
            {settings}
        </div>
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

export function MarketCatalog({ noun, hot, cards, query, search, busy, status, categories, category, onCategory, searchControl, pagination }: MarketProps) {
    const dedupHot = hot.length > 0 && !query.trim() && category === "全部";
    const hotIds = dedupHot ? new Set(hot.map(card => card.id)) : null;
    const directoryCards = hotIds ? cards.filter(card => !hotIds.has(card.id)) : cards;
    return (
        <div className="sk-scroll">
            {!!hot.length && (
                <Rail title="热门推荐">
                    {hot.map(card => <SkillTile key={card.id} card={card} featured busy={busy} />)}
                </Rail>
            )}
            <section className="sk-section sk-directory">
                <h2>{dedupHot ? `更多${noun}` : `全部${noun}`}</h2>
                <div className="sk-tools sk-market-tools">
                    <nav className="sk-market-nav" aria-label={noun + "分类"}>
                        {categories.map(label => (
                            <ExtensionPill key={label} icon={categoryIcons.get(label) ?? Blocks} label={label} pressed={label === category}
                                onClick={event => {
                                    onCategory(label);
                                    event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                                }} />
                        ))}
                    </nav>
                    {searchControl ?? <DirectorySearch label={"搜索" + noun} query={query} search={search} />}
                </div>
                {status || (directoryCards.length ? (
                    <CardGrid key={category} cards={directoryCards} busy={busy} />
                ) : dedupHot ? (
                    <p className="text-xs text-[var(--user-ink-muted)] py-4">以上为当前全部推荐</p>
                ) : <div className="sk-blank"><PackageOpen size={76} strokeWidth={1} />没有匹配的{noun}</div>)}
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
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const saved = view === "saved";
    const mixed = useUserStore(state => state.features.pluginCenterEnabled) && saved;
    const { card, favorites } = usePluginCards(pluginFavorite => navigate("/skills?tab=plugins", { state: { pluginFavorite } }));
    const options = ["全部类型", ...(mixed ? ["全部技能", "插件"] : []), ...kinds].map(value => ({
        label: value === "Skill" ? "通用技能" : value, value,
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
    const noun = saved ? "收藏" : view === "drafts" ? "草稿" : "技能";
    const hasFilters = Boolean(query) || !all || (view === "mine" && enabledFilter !== "all");
    return (
        <div className="sk-scroll">
            <section className="sk-section sk-directory">
                <div className="sk-tools">
                    <SkillLibraryNav view={view} change={change} />
                    <DirectorySearch label={"搜索" + noun} query={query} search={value => {
                        search(value);
                        rememberFilters(kind, value);
                    }} />
                    {view === "mine" && (
                        <Select aria-label="启用状态" value={enabledFilter} options={[
                            { label: "全部状态", value: "all" },
                            { label: "已启用", value: "enabled" },
                            { label: "未启用", value: "disabled" },
                        ]} onChange={setEnabledFilter} />
                    )}
                    <Select aria-label="类型" value={kind} options={options} onChange={value => {
                        setKind(value);
                        rememberFilters(value, query);
                    }} />
                </div>
                {!saved && <SkillViews view={view} change={change} settings={settings} hasDrafts={hasDrafts} />}
                {kind !== "插件" && status}
                {!status && <CardGrid cards={skills} busy={busy} title={mixed && all ? "技能" : undefined} />}
                {kind !== "插件" && pagination}
                <CardGrid cards={plugins} busy={false} title={all ? "插件" : undefined} />
                {(!status || kind === "插件") && !skills.length && !plugins.length && (
                    <div className="sk-blank">
                        <PackageOpen size={76} strokeWidth={1} />
                        {hasFilters ? "没有匹配的" + noun : (
                            <p>
                                暂无{noun}，
                                {saved || view === "mine" ? <button type="button" onClick={() => change("market")}>发现技能</button> :
                                    <button type="button" onClick={create}>新建技能</button>}
                                {mixed && <>或<button type="button" onClick={() => change("plugins")}>发现插件</button></>}
                            </p>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}
