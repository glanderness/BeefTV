import { l, useI18n } from "@/i18n";
import { Popover } from "@/components/ui/base/popover";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Check, ChevronRight } from "lucide-react";
import { canvasMenuClass, type CanvasTheme } from "@/lib/canvas-theme";
import type { DisplayModelGroup } from "@/lib/model-selection";
import { useCreationPreferencesStore, type ModelProviderPreferenceKey } from "@/stores/use-creation-preferences-store";
import type { ModelCapability } from "@/stores/use-config-store";
import { isWebWorkspaceMode, workspaceCapabilities } from "@/services/workspace-mode";

const modelLabels = {
    get text() { return l("文本模型", "Text models"); },
    get image() { return l("图片模型", "Image models"); },
    get video() { return l("视频模型", "Video models"); },
    get audio() { return l("音频模型", "Audio models"); },
};

export type ModelProviderGroup = { key: string; label: string; models: DisplayModelGroup[] };

export function ModelProviderMenu({ groups, pinnedModels = [], current, capability, preferenceKey = capability, searchable, theme, renderOption }: {
    groups: ModelProviderGroup[];
    pinnedModels?: DisplayModelGroup[];
    capability: ModelCapability;
    preferenceKey?: ModelProviderPreferenceKey;
    searchable?: boolean;
    current: string;
    theme: CanvasTheme;
    renderOption: (model: DisplayModelGroup, scope?: "pinned" | "provider") => ReactNode;
}) {
    useI18n();
    const webMode = isWebWorkspaceMode();
    const hideProviderSwitch = webMode || (groups.length <= 1 && !workspaceCapabilities().local);
    const preferred = useCreationPreferencesStore(state => state.preferences.providers?.[preferenceKey]);
    const provider = groups.find(group => group.key === preferred)
        ?? groups.find(group => group.models.some(model => model.models.includes(current)))
        ?? groups[0]!;
    const [query, setQuery] = useState("");
    const normalizedQuery = query.trim().toLowerCase();
    const filteredPinned = pinnedModels.filter(model => !normalizedQuery || model.label.toLowerCase().includes(normalizedQuery));
    const filteredModels = provider.models.filter(model => !normalizedQuery || model.label.toLowerCase().includes(normalizedQuery));
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const providerListId = useId();
    const closeProviders = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    return (
        <div role="dialog" aria-label={l(`选择${modelLabels[capability]}`, `Select ${modelLabels[capability]}`)} data-canvas-settings-popover className="provider-model-menu"
            style={{ color: theme.node.text, "--provider-model-active": theme.toolbar.activeBg, "--provider-model-border": theme.toolbar.border } as CSSProperties}>
            {!hideProviderSwitch ? (
                <Popover trigger="click" open={open} onOpenChange={setOpen} arrow={false} destroyOnHidden
                    placement={window.innerWidth < 520 ? "bottomRight" : "rightTop"}
                    getPopupContainer={element => element.parentElement!}
                    classNames={{ root: "app-menu-popup", container: canvasMenuClass(theme) }}
                    afterOpenChange={visible => { if (visible) menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus(); }}
                    content={
                        <div role="menu" aria-label={l("供应商", "Provider")} id={providerListId} ref={menu} className="model-provider-options"
                            style={{ color: theme.node.text }}
                            onKeyDown={event => {
                                event.stopPropagation();
                                if (event.key === "Escape" || event.key === "ArrowLeft") {
                                    event.preventDefault();
                                    closeProviders();
                                } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                                    event.preventDefault();
                                    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
                                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                                    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                                    buttons[next]?.focus();
                                }
                            }}>
                            {groups.map(group => (
                                <button type="button" key={group.key} role="menuitemradio" aria-checked={group.key === provider.key}
                                    className="provider-model-menu-row" onClick={() => {
                                        useCreationPreferencesStore.getState().rememberModelProvider(preferenceKey, group.key);
                                        setQuery("");
                                        closeProviders();
                                    }}>
                                    <span className="truncate">{group.label}</span>
                                    {group.key === provider.key && <Check aria-hidden="true" />}
                                </button>
                            ))}
                        </div>
                    }>
                    <button type="button" ref={trigger} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? providerListId : undefined}
                        className="provider-model-menu-row model-provider-trigger" onKeyDown={event => {
                            if (event.key === "ArrowRight") { event.preventDefault(); setOpen(true); }
                        }}>
                        <span className="shrink-0" style={{ color: theme.node.muted }}>{l("默认供应商", "Default provider")}</span>
                        <span className="ml-auto truncate">{provider.label}</span><ChevronRight aria-hidden="true" />
                    </button>
                </Popover>
            ) : null}
            {searchable && <input type="search" aria-label={l("搜索模型", "Search models")} placeholder={l("搜索模型", "Search models")} className="mt-1 w-full px-2 py-1" value={query} onChange={event => setQuery(event.target.value)} />}
            <div key={provider.key} role="listbox" aria-label={webMode ? modelLabels[capability] : `${provider.label} ${modelLabels[capability]}`} className="provider-model-options">
                {filteredPinned.length > 0 ? (
                    <>
                        <div className="provider-model-section-label">{l("常用模型", "Pinned")}</div>
                        {filteredPinned.map((model) => renderOption(model, "pinned"))}
                        <div className="provider-model-section-divider" aria-hidden="true" />
                        <div className="provider-model-section-label">{l("全部模型", "All models")}</div>
                    </>
                ) : null}
                {filteredModels.map((model) => renderOption(model, "provider"))}
                {!filteredModels.length && !filteredPinned.length && <span role="status" className="px-2 py-1" style={{ color: theme.node.muted }}>{l("没有匹配的模型", "No matching models")}</span>}
            </div>
        </div>
    );
}
