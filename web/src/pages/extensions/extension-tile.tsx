import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Scene } from "./discovery-data";

export type ExtensionTileProps = {
    icon: LucideIcon;
    name: string;
    summary: string;
    source?: string;
    onOpen: () => void;
    actions: ReactNode;
    cover?: string;
    scene?: Scene;
    kind?: "技能" | "插件";
};

export function ExtensionTile({ icon: Icon, name, summary, source, onOpen, actions, cover, scene, kind }: ExtensionTileProps) {
    return (
        <article aria-label={name}>
            <button type="button" className="ext-tile-body" onClick={onOpen}
                title={source ? `${name} · ${source}` : name} aria-description={source}>
                <span className="ext-symbol">
                    {cover ? <img src={cover} loading="lazy" alt="" /> : <Icon size={20} strokeWidth={1.65} aria-hidden />}
                    {kind && <small>{kind}</small>}
                </span>
                <span className="ext-caption">
                    <strong>{name}</strong>
                    <span className="ext-sub">{summary}</span>
                    {scene && <span className="ext-scene">{scene}</span>}
                </span>
            </button>
            <div className="ext-tile-actions">{actions}</div>
        </article>
    );
}
