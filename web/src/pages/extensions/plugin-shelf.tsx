import { Dropdown } from "@/components/ui/base/dropdown";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/base/skeleton";
import { Spin } from "@/components/ui/base/spin";
import { ArrowRight, ChevronDown, Download, FileText, Maximize2, Minimize2, Search, Settings2, Star, X } from "lucide-react";
import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { AppModal } from "@/components/ui/product/app-modal";
import type { PluginInstallConfirmRequest, RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { listPluginRecommendations, pluginMarketReadme, searchCommunityPlugins, type PluginRecommendation } from "@/services/api/plugins";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { PluginMarkdown } from "../plugins/plugin-markdown";
import { MarketCatalog } from "./discovery";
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
    const [submitted, submit] = useState("");
    const [scene, setScene] = useState("全部");
    const { card } = usePluginCards(select);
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
    const results = useQuery({
        queryKey: ["plugin-community", registry, submitted],
        queryFn: ({ signal }) => searchCommunityPlugins(submitted, registry, signal),
        enabled: remote && !!submitted,
        retry: false,
    });
    const visible = remote ? results.data?.items ?? [] : items.filter(item =>
        (category === "全部" || (item.category || "其他") === category) && matchesPlugin(item, query)
    );
    const current = selected && (items.find(item => item.id === selected.id) ?? selected);
    const installed = current && plugins.some(({ manifest }) => manifest.id === current.id || manifest.id === current.packageName);
    const updateQuery = (value: string) => {
        search(value);
        submit("");
    };
    const clearSearch = () => {
        updateQuery("");
        input.current?.focus();
    };
    const source = mirrors.find(item => item.value === communityRegistry)?.label;
    const runSearch = () => {
        const term = query.trim();
        if (!term || results.isFetching) return;
        if (term === submitted) void results.refetch();
        else submit(term);
    };
    function marketStatus() {
        if (!remote) {
            if (items.length) return null;
            if (fresh.isPending) return <Skeleton active />;
            if (fresh.isError) return <Callout tone="warning" title="暂时无法读取插件，请检查网络后重试"
                action={<Button onClick={() => void fresh.refetch()}>重试</Button>} />;
            return null;
        }
        if (!submitted) return <></>;
        if (results.isPending) return <div className="plugin-community-message" role="status">正在搜索…</div>;
        if (results.isError) return <div className="plugin-community-message" role="alert">
            暂时无法读取插件，请检查网络
            <button type="button" className="extension-pill" onClick={runSearch} disabled={results.isFetching}>重试</button>
        </div>;
        if (visible.length) return null;
        return <div className="plugin-community-message" role="status">
            未找到匹配的插件
            <button type="button" className="extension-pill" onClick={clearSearch}>重新搜索</button>
        </div>;
    }
    return <>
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
            query={query}
            search={updateQuery}
            searchControl={remote ? (
                <div className="plugin-community-search" role="search" aria-label="社区搜索">
                    <Search size={15} aria-hidden="true" />
                    <input ref={input} aria-label="搜索插件" placeholder="搜索 npm 插件"
                        value={query} onChange={event => updateQuery(event.target.value)}
                        onKeyDown={event => {
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) runSearch();
                        }} />
                    {query && <button type="button" aria-label="清空搜索" onClick={clearSearch}>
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
                    <button type="button" className="plugin-community-submit" aria-label="搜索" disabled={!query.trim() || results.isFetching} onClick={runSearch}>
                        {results.isFetching ? <Spin size="small" /> : <ArrowRight size={15} aria-hidden="true" />}
                    </button>
                </div>
            ) : null}
            status={marketStatus()}
        />
        {current && <PluginPreview item={{ ...current, installed }} card={card(current)} registry={registry}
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

function PluginPreview({ item, card, registry, manage, close, install }: {
    item: PluginRecommendation;
    card: Card;
    registry: string;
    manage: () => void;
    close: () => void;
    install: () => void;
}) {
    const [full, setFull] = useState(false);
    const readme = useQuery({
        queryKey: ["plugin-readme", item.id, item.packageName, item.version, registry, item.installed],
        queryFn: ({ signal }) => pluginMarketReadme(item, registry, signal),
        retry: false,
    });
    const Expand = full ? Minimize2 : Maximize2;
    return <AppModal open flush width="min(1200px, calc(100vw - 32px))" footer={null}
        className="sk-dialog plugin-preview" aria-label={item.name} transitionName="skill-view"
        styles={{ mask: { backdropFilter: "blur(7px)" } }} onCancel={() => full ? setFull(false) : close()}>
        <div className={full ? "sk-detail sk-full" : "sk-detail"}>
            <div className="sk-intro">
                {card.artwork}
                <div className="sk-summary">
                    <div className="sk-title"><h1>{item.name}</h1><Byline card={card} /></div>
                    <p>{item.description}</p>
                    <div className="sk-actions">
                        {item.installed && <button type="button" className="sk-primary" onClick={manage}><Settings2 size={15} />管理插件</button>}
                        {isWebWorkspaceMode() ? <p>请在桌面端安装插件</p> :
                            <button type="button" className={item.installed ? "" : "sk-primary"} onClick={install}>
                                <Download size={15} />{item.installed ? "重新安装" : "安装插件"}
                            </button>}
                        <button type="button" aria-pressed={card.favorite} onClick={card.save}>
                            <Star size={15} fill={card.favorite ? "currentColor" : "none"} />{card.favorite ? "已收藏" : "收藏"}
                        </button>
                    </div>
                </div>
            </div>
            <div className="sk-files sk-files-empty">
                <section>
                    <header><FileText size={15} />插件说明
                        <button type="button" aria-label={full ? "退出全屏" : "全屏查看"} onClick={() => setFull(!full)}><Expand size={16} /></button>
                    </header>
                    <div className="sk-paper" tabIndex={0}>
                        {readme.isPending ? <Skeleton active /> : readme.isError ?
                            <Callout tone="warning" title="插件说明加载失败" action={<Button onClick={() => void readme.refetch()}>重试</Button>} /> :
                            readme.data ? <PluginMarkdown className="plugin-details-document" source={readme.data} /> : "作者暂未提供插件说明"}
                    </div>
                </section>
            </div>
        </div>
    </AppModal>;
}
