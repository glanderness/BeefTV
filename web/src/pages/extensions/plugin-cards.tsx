import { Callout } from "@/components/ui/product/callout";
import { useState } from "react";
import { Blocks, Cloud, FolderOpen, Layers, NotebookPen, Orbit, Repeat2, ScanEye, ShoppingBag, Store, WandSparkles, Workflow, Zap, type LucideIcon } from "lucide-react";
import { scopedLocalStorage } from "@/lib/user-scope";
import type { PluginRecommendation } from "@/services/api/plugins";
import type { Card } from "./skill-tile";
import "./plugin-art.css";

const symbols: Record<string, LucideIcon> = {
    "beeftv-plugin-infistar": Orbit,
    "beeftv-plugin-ysdui": Layers,
    "beeftv-plugin-market": Store,
    "beeftv-plugin-colab": Cloud,
    "beeftv-plugin-runninghub": Zap,
    "beeftv-plugin-comfyui": Workflow,
    "beeftv-plugin-eagle-asset-connector": FolderOpen,
    "beeftv-plugin-prompt-optimizer": WandSparkles,
    "beeftv-plugin-media-conversion": Repeat2,
    "beeftv-plugin-ai-art-critique": ScanEye,
    "beeftv-plugin-sticky-note": NotebookPen,
    "beeftv-plugin-ecommerce-hero": ShoppingBag,
};

export function PluginArt({ id }: { id: string }) {
    const Icon = Object.hasOwn(symbols, id) ? symbols[id] : Blocks;
    return <div className="sk-media plugin-art app-palette-dark" aria-hidden="true">
        <span><Icon strokeWidth={1.6} /></span>
    </div>;
}

const key = "plugins.bookmarks.v1";
function readFavorites(): PluginRecommendation[] {
    try {
        const items = JSON.parse(scopedLocalStorage.getItem(key) || "[]");
        return Array.isArray(items) ? items.filter(item => typeof item?.id === "string" && typeof item.name === "string") : [];
    } catch {
        return [];
    }
}

export function matchesPlugin(item: PluginRecommendation, query: string) {
    return [item.name, item.id, item.packageName, item.description, item.author, item.category, item.keywords]
        .join(" ").toLowerCase().includes(query.trim().toLowerCase());
}

export function usePluginCards(open: (item: PluginRecommendation) => void) {
    const [failed, setFailed] = useState(false);
    const [favorites, setFavorites] = useState(readFavorites);
    const card = (item: PluginRecommendation): Card => {
        const { id, name, category, description, author, packageName, version } = item;
        const favorite = favorites.some(row => row.id === id);
        return {
            id: "plugin:" + id, name, kind: "插件", author, description,
            scene: category || "社区插件", artwork: <PluginArt id={id} />,
            favorite, open: () => open(item),
            save: () => {
                // Keep just the display fields, never an install URL or an outdated installation state.
                const other = readFavorites().filter(row => row.id !== id);
                const next = favorite ? other : [{ id, name, category, description, author, packageName, version }, ...other];
                const value = JSON.stringify(next);
                scopedLocalStorage.setItem(key, value);
                if (scopedLocalStorage.getItem(key) !== value) {
                    setFailed(true);
                    return;
                }
                setFailed(false);
                setFavorites(next);
            },
        };
    };
    const favoriteWarning = failed && <Callout tone="warning" role="alert" title="收藏未保存，请检查本机存储空间" onClose={() => setFailed(false)} />;
    return { favorites, card, favoriteWarning };
}
