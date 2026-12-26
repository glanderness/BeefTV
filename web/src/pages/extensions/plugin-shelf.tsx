import { Dropdown } from "@/components/ui/base/dropdown";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/base/skeleton";
import { Spin } from "@/components/ui/base/spin";
import { ArrowRight, ChevronDown, ChevronRight, Download, Maximize2, Minimize2, Search, Settings2, Star, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { AppModal } from "@/components/ui/product/app-modal";
import type { PluginInstallConfirmRequest, RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { listPluginRecommendations, pluginMarketReadme, searchCommunityPlugins, type PluginRecommendation } from "@/services/api/plugins";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { PluginMarkdown } from "../plugins/plugin-markdown";
import { CatalogEmpty, CatalogLoading, MarketCatalog } from "./discovery";
import { matchesPlugin, usePluginCards } from "./plugin-cards";
import { Byline, type Card } from "./skill-tile";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";

type Props = {
    plugins: RegisteredPlugin[];
    onInstall: (item: PluginInstallConfirmRequest) => void;
};

const defaultRegistry = "https://registry.npmmirror.com";
const mirrors = [
    { value: defaultRegistry, label: "国内镜像" },
    { value: "https://registry.npmjs.org", label: "npm 官方源" },
];

const community = "社区搜索";

export function PluginShelf({ plugins, onInstall }: Props) {
    const location = useLocation();
    const navigate = useNavigate();
    const [selected, select] = useState<PluginRecommendation | undefined>(() => location.state?.pluginFavorite);
    const input = useRef<HTMLInputElement>(null);
    const [communityRegistry, setCommunityRegistry] = useState(defaultRegistry);
    const [query, search] = useState("");
    const [term, setTerm] = useState("");
    const [submitted, submit] = useState("");
    const [scene, setScene] = useState("全部");
    const { card, favoriteWarning } = usePluginCards(select);
    const cached = useQuery({
        queryKey: ["plugin-market", defaultRegistry, "cache"],
        queryFn: ({ signal }) => listPluginRecommendations(signal, defaultRegistry),
        retry: false,
    });
    const fresh = useQuery({
        queryKey: ["plugin-market", defaultRegistry, "live"],
        queryFn: ({ signal }) => listPluginRecommendations(signal, defaultRegistry, false),
        enabled: cached.isFetched,
        retry: false,
    });
    const items = fresh.data?.items?.length ? fresh.data.items : cached.data?.items ?? [];
    const categories = ["全部", ...new Set(items.map(item => item.category || "其他")), community];
    const category = categories.includes(scene) ? scene : "全部";
    const remote = category === community;
    const registry = remote ? communityRegistry : defaultRegistry;
    const editing = term.trim() !== submitted;
    const results = useQuery({
        queryKey: ["plugin-community", registry, submitted],
        queryFn: ({ signal }) => searchCommunityPlugins(submitted, registry, signal),
        enabled: remote && !!submitted && !editing,
        retry: false,
    });
    const visible = remote ? results.data?.items ?? [] : items.filter(item =>
        (category === "全部" || (item.category || "其他") === category) && matchesPlugin(item, query)
    );
    const current = remote ? selected : selected && (items.find(item => item.id === selected.id) ?? selected);
    const installed = current && plugins.some(({ manifest }) => manifest.id === current.id || manifest.id === current.packageName);
    const clearSearch = () => {
        setTerm("");
        submit("");
        input.current?.focus();
    };
    const source = mirrors.find(item => item.value === communityRegistry)?.label;
    const runSearch = () => {
        const keyword = term.trim();
        if (!keyword || (!editing && results.isFetching)) return;
        if (keyword === submitted) void results.refetch();
        else submit(keyword);
    };
    function marketStatus() {
        if (!remote) {
            if (items.length) return null;
            if (fresh.isPending) return <CatalogLoading />;
            if (fresh.isError) return <Callout tone="warning" title="暂时无法读取插件，请检查网络后重试"
                action={<Button onClick={() => void fresh.refetch()}>重试</Button>} />;
            return null;
        }
        if (!submitted || editing) return <></>;
        if (results.isPending) return <CatalogLoading />;
        if (results.isError) return <div className="plugin-community-message" role="alert">
            暂时无法读取插件，请检查网络
            <button type="button" className="extension-pill" onClick={runSearch} disabled={results.isFetching}>重试</button>
        </div>;
        if (visible.length) return null;
        return <CatalogEmpty title="未找到匹配的插件">
            <button type="button" onClick={clearSearch}>重新搜索</button>
        </CatalogEmpty>;
    }
    return <>
        {!current && favoriteWarning}
        <MarketCatalog
            noun="插件"
            hot={items.filter(item => item.recommended).map(card)}
            cards={visible.map(card)}
            busy={false}
            categories={categories}
            category={category}
            onCategory={value => {
                if (value === category) return;
                setScene(value);
                submit("");
            }}
            query={remote ? term : query}
            search={search}
            searchSuggestions={remote && !submitted && (
                <div className="sk-suggestions" aria-label="搜索示例">
                    {["ComfyUI", "图片处理", "工作流"].map(keyword => (
                        <button type="button" className="extension-pill" key={keyword} onClick={() => {
                            setTerm(keyword);
                            submit(keyword);
                            input.current?.focus();
                        }}>{keyword}</button>
                    ))}
                </div>
            )}
            searchControl={remote ? (
                <div className="plugin-community-search" role="search" aria-label="社区搜索">
                    <Search size={15} aria-hidden="true" />
                    <input ref={input} aria-label="搜索插件" placeholder="插件名称或 npm 包名"
                        value={term} onChange={event => {
                            const next = event.target.value;
                            setTerm(next);
                            if (!next.trim() && submitted) submit("");
                        }}
                        onKeyDown={event => {
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) runSearch();
                        }} />
                    {(term || submitted) && <button type="button" aria-label="清空搜索" onClick={clearSearch}>
                        <X size={14} aria-hidden="true" />
                    </button>}
                    <Dropdown trigger={["click"]} placement="bottomRight" autoFocus classNames={{ root: "app-menu-popup" }}
                        menu={{
                            className: "app-menu-surface",
                            items: mirrors.map(({ value, label }) => ({ key: value, label })),
                            selectable: true,
                            selectedKeys: [communityRegistry],
                            onClick: ({ key }) => setCommunityRegistry(key),
                        }}>
                        <button type="button" className="plugin-community-registry" aria-label={`插件下载源：${source}`} aria-haspopup="menu">
                            {source}<ChevronDown size={13} aria-hidden="true" />
                        </button>
                    </Dropdown>
                    <button type="button" className="plugin-community-submit" aria-label="搜索" disabled={!term.trim() || (!editing && results.isFetching)} onClick={runSearch}>
                        {!editing && results.isFetching ? <Spin size="small" /> : <ArrowRight size={15} aria-hidden="true" />}
                    </button>
                </div>
            ) : null}
            status={marketStatus()}
        />
        {current && <PluginPreview favoriteWarning={favoriteWarning} item={{ ...current, installed }} card={card(current)} registry={registry}
            manage={() => navigate("/skills?tab=installed-plugins")}
            close={() => {
                select(undefined);
                if (location.state?.pluginFavorite) navigate(-1);
            }}
            install={() => {
                const { id, packageName, name, version, description, author } = current;
                select(undefined);
                onInstall({ source: packageName || id, name, version, description, author, registry });
            }} />}
    </>;
}

function PluginPreview({ item, card, registry, manage, close, install, favoriteWarning }: {
    favoriteWarning: ReactNode;
    item: PluginRecommendation;
    card: Card;
    registry: string;
    manage: () => void;
    close: () => void;
    install: () => void;
}) {
    const [open, setOpen] = useState(true);
    const [view, setView] = useState<"overview" | "docs" | "full">("overview");
    const full = view === "full";
    const expanded = view !== "overview";
    const readme = useQuery({
        queryKey: ["plugin-readme", item.id, item.packageName, item.version, registry, item.installed],
        queryFn: ({ signal }) => pluginMarketReadme(item, registry, signal),
        enabled: expanded,
        retry: false,
    });
    const Expand = full ? Minimize2 : Maximize2;
    const width = full ? 1200 : expanded ? 760 : 560;
    return <AppModal open={open} afterClose={close} flush width={`min(${width}px, calc(100vw - 32px))`} footer={null}
        className="sk-dialog plugin-preview" aria-label={item.name} transitionName="skill-view"
        styles={{ mask: { backdropFilter: "blur(7px)" } }} onCancel={() => full ? setView("docs") : setOpen(false)}>
        <div className={full ? "sk-detail sk-full" : "sk-detail"}>
            <div className="plugin-overview">
                {!full && <div className="plugin-overview-heading">
                    {card.artwork}
                    <div className="sk-title">
                        <h1>{item.name}</h1>
                        {item.version && <span className="sk-byline">{item.version}</span>}
                        <Byline card={card} />
                    </div>
                </div>}
                {!full && item.description && <p>{item.description}</p>}
                {!full && favoriteWarning}
                <div className="plugin-toolbar">
                    {full ? <span>{item.name}</span> :
                        <button type="button" className="sk-doc-toggle" aria-expanded={expanded}
                            onClick={() => setView(expanded ? "overview" : "docs")}>
                            <ChevronRight size={15} />插件说明
                        </button>}
                    {expanded && <button type="button" className="plugin-expand" aria-label={full ? "退出全屏" : "全屏查看"}
                        onClick={() => setView(full ? "docs" : "full")}><Expand size={16} /></button>}
                    {!full && <div className="sk-actions">
                        {item.installed && <button type="button" className="sk-primary" onClick={manage}><Settings2 size={15} />管理插件</button>}
                        {isWebWorkspaceMode() ? <p>请在桌面端安装插件</p> :
                            <button type="button" className={item.installed ? "" : "sk-primary"} onClick={install}>
                                <Download size={15} />{item.installed ? "重新安装" : "安装插件"}
                            </button>}
                        <button type="button" className="sk-icon-btn" aria-label={card.favorite ? "取消收藏" : "收藏"} title={card.favorite ? "取消收藏" : "收藏"} aria-pressed={card.favorite} onClick={card.save}>
                            <Star size={15} fill={card.favorite ? "currentColor" : "none"} />
                        </button>
                    </div>}
                </div>
            </div>
            {expanded && <div className="sk-files sk-files-empty">
                <section aria-label="插件说明">
                    <div className="sk-paper" tabIndex={0}>
                        {readme.isPending ? <Skeleton active /> : readme.isError ?
                            <Callout tone="warning" title="插件说明加载失败" action={<Button onClick={() => void readme.refetch()}>重试</Button>} /> :
                            readme.data ? <PluginMarkdown className="plugin-details-document" source={readme.data} /> : "作者暂未提供插件说明"}
                    </div>
                </section>
            </div>}
        </div>
    </AppModal>;
}
