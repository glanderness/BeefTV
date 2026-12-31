import { Blocks, BookOpen, Compass, Layers3, Plus, Upload, type LucideIcon } from "lucide-react";
import type { MouseEventHandler } from "react";
import { useSearchParams } from "react-router";
import { useI18n } from "@/i18n";
import { useUserStore } from "@/stores/use-user-store";
import "./extensions.css";
import { Tooltip } from "@/components/ui/base/tooltip";

type PillProps = {
    icon: LucideIcon;
    label: string;
    pressed?: boolean;
    onClick: MouseEventHandler<HTMLButtonElement>;
};

export function ExtensionPill({ icon: Icon, label, pressed, onClick }: PillProps) {
    return (
        <button type="button" className="extension-pill" aria-pressed={pressed} onClick={onClick}>
            <Icon size={15} aria-hidden="true" />
            <span>{label}</span>
        </button>
    );
}

export function ExtensionNavigation({ section }: { section: "market" | "plugins" | "mine" }) {
    const { l } = useI18n();
    const plugins = useUserStore(state => state.features.pluginCenterEnabled);
    const [, setParams] = useSearchParams();
    return (
        <nav className="extension-nav" aria-label={plugins ? l("技能与插件", "Skills & Plugins") : l("技能", "Skills")}>
            <ExtensionPill icon={Compass} label={l("技能市场", "Skill Store")} pressed={section === "market"} onClick={() => setParams({ tab: "market" })} />
            {plugins && <ExtensionPill icon={Blocks} label={l("插件市场", "Plugin Store")} pressed={section === "plugins"} onClick={() => setParams({ tab: "plugins" })} />}
            <ExtensionPill icon={Layers3} label={l("我的", "Library")} pressed={section === "mine"} onClick={() => section !== "mine" && setParams({ tab: "saved" })} />
        </nav>
    );
}

type Actions = {
    primary?: () => void;
    showTooltips: boolean;
} & (
    | { noun: "技能"; onImport?: () => void }
    | { noun: "插件"; guide: () => void }
);

export function ExtensionActions(props: Actions) {
    const { l } = useI18n();
    const { noun, primary, showTooltips } = props;
    return (
        <div className="sk-top-actions">
            {noun === "插件" && (
                <Tooltip title={showTooltips ? l("插件开发指南", "Plugin Developer Guide") : null} placement="bottom">
                    <button type="button" aria-label={l("插件开发指南", "Plugin Developer Guide")} className="extension-pill" onClick={props.guide}>
                        <BookOpen size={15} aria-hidden="true" />
                        <span>{l("开发指南", "Dev Guide")}</span>
                    </button>
                </Tooltip>
            )}
            {primary && <div className="sk-new" role="group" aria-label={noun === "插件" ? l("添加插件", "Add Plugin") : l("添加技能", "Add Skill")}>
                <ExtensionPill icon={Plus} label={noun === "插件" ? l("安装插件", "Install Plugin") : l("新建技能", "New Skill")} onClick={primary} />
                {noun === "技能" && props.onImport && (
                    <Tooltip title={showTooltips ? l("导入技能包", "Import Skill Package") : null} placement="bottom">
                        <button type="button" className="extension-pill" aria-label={l("导入技能包", "Import Skill Package")} onClick={props.onImport}>
                            <Upload size={15} aria-hidden="true" />
                            <span>{l("导入", "Import")}</span>
                        </button>
                    </Tooltip>
                )}
            </div>}
        </div>
    );
}
