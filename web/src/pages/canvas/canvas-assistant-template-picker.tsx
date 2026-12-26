import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { Check, ChevronDown, Eye, Search } from "lucide-react";
import { useRef, useState } from "react";

import {
    showcaseSourceLabel,
    type CreateShowcaseCase,
} from "@/pages/create/create-showcase-cases";
import { Input } from "@/components/ui/base/input";

type Props = {
    templates: readonly CreateShowcaseCase[];
    activeId?: string | null;
    onSelect: (item: CreateShowcaseCase) => void;
    onPreview: (item: CreateShowcaseCase) => void;
};

export function CanvasAssistantTemplatePicker({ templates, activeId, onSelect, onPreview }: Props) {
    const [query, setQuery] = useState("");
    const [sourceFilter, setSourceFilter] = useState("");
    const [categoryFilter, setCategoryFilter] = useState("");
    const listRef = useRef<HTMLDivElement>(null);
    useWorkspaceSwitchFade(`${sourceFilter}:${categoryFilter}`, { ref: listRef });

    const keyword = query.trim().toLowerCase();
    const sources = [...new Set(templates.map(showcaseSourceLabel))];
    const categories = [...new Set(templates.map((item) => item.category))];

    const visibleTemplates = templates.filter((item) => {
        if (sourceFilter && showcaseSourceLabel(item) !== sourceFilter) return false;
        if (categoryFilter && item.category !== categoryFilter) return false;
        if (!keyword) return true;
        return (
            item.title.toLowerCase().includes(keyword)
            || item.subtitle.toLowerCase().includes(keyword)
            || (item.author?.handle?.toLowerCase().includes(keyword) ?? false)
            || (item.author?.displayName?.toLowerCase().includes(keyword) ?? false)
        );
    });

    return (
        <div className="canvas-assistant-studio-skill-picker" role="group" aria-label="可用模版">
            <Input
                autoFocus
                allowClear
                size="sm"
                prefix={<Search size={15} aria-hidden="true" />}
                aria-label="搜索模版"
                placeholder="搜索模版"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
                    const firstResult = listRef.current?.querySelector<HTMLButtonElement>("button[aria-pressed]");
                    if (!firstResult) return;
                    event.preventDefault();
                    firstResult.focus();
                }}
            />

            <div className="canvas-assistant-studio-skill-filters">
                <span>模版</span>
                <label>
                    <select
                        aria-label="按来源筛选模版"
                        value={sourceFilter}
                        onChange={(event) => setSourceFilter(event.target.value)}
                    >
                        <option value="">全部来源</option>
                        {sources.map((value) => (
                            <option key={value}>{value}</option>
                        ))}
                    </select>
                    <ChevronDown size={13} aria-hidden="true" />
                </label>
                <label>
                    <select
                        aria-label="按分类筛选模版"
                        value={categoryFilter}
                        onChange={(event) => setCategoryFilter(event.target.value)}
                    >
                        <option value="">全部分类</option>
                        {categories.map((value) => (
                            <option key={value}>{value}</option>
                        ))}
                    </select>
                    <ChevronDown size={13} aria-hidden="true" />
                </label>
            </div>

            <div ref={listRef} className="canvas-assistant-studio-skill-list">
                {visibleTemplates.length ? (
                    visibleTemplates.map((item) => {
                        const active = activeId === item.id;
                        const authorSuffix = item.source === "community" && item.author?.handle
                            ? ` · @${item.author.handle}`
                            : "";
                        return (
                            <div className="canvas-assistant-studio-skill-row" key={item.id}>
                                <button
                                    type="button"
                                    aria-pressed={active}
                                    aria-label={item.title}
                                    title={`${item.title}${authorSuffix}`}
                                    onClick={() => onSelect(item)}
                                >
                                    {item.posterUrl ? (
                                        <img
                                            className="canvas-assistant-studio-skill-cover"
                                            src={item.posterUrl}
                                            alt=""
                                            loading="lazy"
                                        />
                                    ) : null}
                                    <span className="canvas-assistant-studio-skill-name">
                                        {item.title}{authorSuffix}
                                    </span>
                                    {active ? <Check size={14} aria-hidden="true" /> : null}
                                </button>
                                <button
                                    className="canvas-assistant-studio-skill-preview-btn"
                                    type="button"
                                    aria-label={`预览模版 ${item.title}`}
                                    title="预览样片"
                                    onClick={() => onPreview(item)}
                                >
                                    <Eye size={14} />
                                </button>
                            </div>
                        );
                    })
                ) : (
                    <span>{keyword || sourceFilter || categoryFilter ? "没有匹配的模版" : "暂无可用模版"}</span>
                )}
            </div>
        </div>
    );
}
