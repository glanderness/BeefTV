import { Blocks } from "lucide-react";
import type { PluginCardProps } from "@/lib/plugins/plugin-types";

export function PluginCard({ name, description, sourceLabel, status, onOpen, openLabel, actions, children, "data-testid": testId }: PluginCardProps) {
    return (
        <section className="product-collection-card plugin-card library-card-surface" data-testid={testId}>
            <button type="button" className="plugin-card-main" aria-label={openLabel || `查看${name}详情`} onClick={onOpen}>
                <div className="plugin-card-heading">
                    <span className="plugin-card-symbol"><Blocks size={19} strokeWidth={1.65} /></span>
                    <div className="min-w-0 flex-1">
                        <div className="plugin-card-title-row">
                            <h3 title={name}>{name}</h3>
                            <span className="plugin-source-label">{sourceLabel}</span>
                        </div>
                        <p className="plugin-card-description">{description}</p>
                    </div>
                </div>
            </button>
            <div className="plugin-card-actions">
                <span role="status" className="plugin-enabled-label">{status}</span>
                {actions}
            </div>
            {children}
        </section>
    );
}
