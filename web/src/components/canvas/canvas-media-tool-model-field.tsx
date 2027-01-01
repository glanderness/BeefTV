import { l, useI18n } from "@/i18n";
import { Select } from "@/components/ui/base/select";
import type { canvasThemes } from "@/lib/canvas-theme";
import type { SeedAudioToolMatch } from "@/lib/seed-audio-tools";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

type CanvasMediaToolModelFieldProps = {
    tools: SeedAudioToolMatch[];
    selectedModelOption: string;
    onSelectModelOption: (modelOption: string) => void;
    toolLabel: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
};

function toolSourceTag(tool: SeedAudioToolMatch): string {
    if (tool.isManagedBeefTV) return l("官方算力", "Official");
    return l("自定义渠道", "Custom");
}

function toolDisplayLabel(tool: SeedAudioToolMatch): string {
    return `${tool.channelName} · ${tool.modelLabel}`;
}

export function CanvasMediaToolModelField({
    tools,
    selectedModelOption,
    onSelectModelOption,
    toolLabel,
    theme,
}: CanvasMediaToolModelFieldProps) {
    useI18n();
    const webMode = isWebWorkspaceMode();
    if (tools.length === 0) {
        return (
            <div
                className="rounded-[var(--r-md)] border px-3 py-2.5 text-xs leading-relaxed"
                style={{ borderColor: theme.node.edge, color: theme.node.muted }}
            >
                {webMode
                    ? l(`暂无${toolLabel}模型，请刷新官方模型目录。`, `No ${toolLabel} models available. Please refresh the official catalog.`)
                    : l(`暂无${toolLabel}模型，请在「模型与渠道」拉取模型或配置自定义渠道 / 协议插件。`, `No ${toolLabel} models available. Fetch models or configure a custom channel/plugin in Models & Channels.`)}
            </div>
        );
    }

    const active = tools.find((item) => item.modelOption === selectedModelOption) || tools[0];
    const displayToolName = (tool: SeedAudioToolMatch) => (webMode ? tool.modelLabel : toolDisplayLabel(tool));

    return (
        <div className="flex min-w-0 items-center gap-3 text-xs">
            <span className="shrink-0 font-medium">{l("处理模型", "Model")}</span>
            {tools.length === 1 ? (
                <span className="min-w-0 flex-1 truncate text-right" style={{ color: theme.node.muted }} title={`${l("处理模型", "Model")} · ${displayToolName(active)} · ${active.modelId}`}>{displayToolName(active)}</span>
            ) : (
                <Select
                    className="min-w-0 flex-1"
                    aria-label={l("处理模型", "Model")}
                    value={active.modelOption}
                    onChange={onSelectModelOption}
                    options={tools.map((item) => ({
                        value: item.modelOption,
                        label: webMode ? item.modelLabel : `${toolDisplayLabel(item)} (${toolSourceTag(item)})`,
                    }))}
                />
            )}
            {!webMode && active.channelName !== toolSourceTag(active) && !(active.isManagedBeefTV && active.channelName === "BeefTV") ? <span className="shrink-0" style={{ color: theme.node.muted }}>{toolSourceTag(active)}</span> : null}
        </div>
    );
}
