import { Blocks, BookOpen, Compass, Layers3, Plus, Upload, type LucideIcon } from "lucide-react";
import type { MouseEventHandler } from "react";
import { useSearchParams } from "react-router";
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
    const plugins = useUserStore(state => state.features.pluginCenterEnabled);
    const [, setParams] = useSearchParams();
    return (
        <nav className="extension-nav" aria-label={plugins ? "技能与插件" : "技能"}>
            <ExtensionPill icon={Compass} label="技能市场" pressed={section === "market"} onClick={() => setParams({ tab: "market" })} />
            {plugins && <ExtensionPill icon={Blocks} label="插件市场" pressed={section === "plugins"} onClick={() => setParams({ tab: "plugins" })} />}
            <ExtensionPill icon={Layers3} label="我的" pressed={section === "mine"} onClick={() => section !== "mine" && setParams({ tab: "saved" })} />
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
    const { noun, primary, showTooltips } = props;
    return (
        <div className="sk-top-actions">
            {noun === "插件" && (
                <Tooltip title={showTooltips ? "插件开发指南" : null} placement="bottom">
                    <button type="button" aria-label="插件开发指南" className="extension-pill" onClick={props.guide}>
                        <BookOpen size={15} aria-hidden="true" />
                        <span>开发指南</span>
                    </button>
                </Tooltip>
            )}
            {primary && <div className="sk-new" role="group" aria-label={"添加" + noun}>
                <ExtensionPill icon={Plus} label={noun === "插件" ? "安装插件" : "新建技能"} onClick={primary} />
                {noun === "技能" && props.onImport && (
                    <Tooltip title={showTooltips ? "导入技能包" : null} placement="bottom">
                        <button type="button" className="extension-pill" aria-label="导入技能包" onClick={props.onImport}>
                            <Upload size={15} aria-hidden="true" />
                            <span>导入</span>
                        </button>
                    </Tooltip>
                )}
            </div>}
        </div>
    );
}
