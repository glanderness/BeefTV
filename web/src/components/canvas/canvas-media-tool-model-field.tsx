import { Select } from "antd";

import type { canvasThemes } from "@/lib/canvas-theme";
import type { SeedAudioToolMatch } from "@/lib/seed-audio-tools";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

type CanvasMediaToolModelFieldProps = {
    tools: SeedAudioToolMatch[];
    selectedModelOption: string;
    onSelectModelOption: (modelOption: string) => void;
    toolLabel: string;
    promptLabel?: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
};

function toolSourceTag(tool: SeedAudioToolMatch): string {
    if (tool.isManagedBeefTV) return "官方算力";
    return "自定义渠道";
}

function toolDisplayLabel(tool: SeedAudioToolMatch): string {
    return `${tool.channelName} · ${tool.modelLabel}`;
}

export function CanvasMediaToolModelField({
    tools,
    selectedModelOption,
    onSelectModelOption,
    toolLabel,
    promptLabel,
    theme,
}: CanvasMediaToolModelFieldProps) {
    const webMode = isWebWorkspaceMode();
    if (tools.length === 0) {
        return (
            <div
                className="rounded-[var(--r-md)] border px-3 py-2.5 text-xs leading-relaxed"
                style={{ borderColor: theme.node.edge, color: theme.node.muted }}
            >
                {webMode
                    ? `暂无${toolLabel}模型，请刷新官方模型目录。`
                    : `暂无${toolLabel}模型，请在「模型与渠道」拉取模型或配置自定义渠道 / 协议插件。`}
            </div>
        );
    }

    const active = tools.find((item) => item.modelOption === selectedModelOption) || tools[0];
    const modelName = (tool: SeedAudioToolMatch) => tool.isManagedBeefTV && /^seed-audio-1\.5-(video-dubbing|video-translation|stem-separation)$/.test(tool.modelLabel) ? "Seed Audio 1.5" : tool.modelLabel;
    const displayToolName = (tool: SeedAudioToolMatch) => (webMode ? modelName(tool) : tool.channelName + " · " + modelName(tool));

    return (
        <div className="flex min-w-0 items-center gap-3 text-xs">
            <span className="shrink-0 font-medium">{promptLabel || "处理模型"}</span>
            {tools.length === 1 ? (
                <span className="min-w-0 flex-1 truncate text-right" style={{ color: theme.node.muted }} title={`处理模型 · ${displayToolName(active)} · ${active.modelId}`}>{displayToolName(active)}</span>
            ) : (
                <Select
                    className="min-w-0 flex-1"
                    aria-label="处理模型"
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
