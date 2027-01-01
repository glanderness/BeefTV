import { l, useI18n } from "@/i18n";
import { Select } from "@/components/ui/base/select";
import type { CSSProperties } from "react";
import { ChevronDown, Image as ImageIcon, LoaderCircle, MessageSquare, Music2, Play, Sparkles, Video } from "lucide-react";

import { modelCapabilityConfigFor, videoSupportsAdvancedControls, videoSupportsTaskTypeConstraints } from "@/lib/model-capabilities";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import { VIDEO_EDIT_OPERATION_LABELS } from "@/lib/video-edit-operations";
import { CanvasH3Controls, CanvasH3UnsupportedFrames } from "./canvas-h3-controls";
import { declaredOrOmniVideoCapability, hasDeclaredModelCapability, isBeefTVModelRoute, resolveVideoOperation } from "@/lib/model-selection";
import { hasConnectedExplicitVideoFrame, resolveVideoReferenceCapabilities } from "@/lib/canvas/video-reference-mode";

import { useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { buildGenerationConfig as buildNodeConfig, buildCanvasGenerationRequirements } from "@/lib/canvas/canvas-generation-config";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata, CanvasVideoEditOperation, CanvasWorkspaceMode } from "@/types/canvas";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";

type CanvasConfigNodePanelProps = {
    config?: AiConfig;
    node: CanvasNodeData;
    isRunning: boolean;
    inputSummary: { textCount: number; imageCount: number; videoCount: number; audioCount: number; characterCount: number };
    connectedImageNodeIds?: readonly string[];
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
    onGenerate: (nodeId: string) => void;
    onComposerToggle: () => void;
    workspaceMode?: CanvasWorkspaceMode;
};

const videoOperationOptions: Array<{ label: string; value: CanvasVideoEditOperation }> = [
    { label: "文生视频", value: "text_to_video" },
    { label: "图生视频", value: "image_to_video" },
    { label: "全模态参考", value: "reference_to_video" },
    ...VIDEO_EDIT_OPERATION_LABELS,
    { label: "运镜调整", value: "camera_motion" },
    { label: "音频生视频", value: "audio_to_video" },
    { label: "版本对比", value: "compare_versions" },
];

function localizedVideoOperationLabel(value: CanvasVideoEditOperation, fallback: string) {
    if (value === "text_to_video") return l("文生视频", "Text to video");
    if (value === "image_to_video") return l("首帧 / 首尾帧", "Start / End frame");
    if (value === "reference_to_video") return l("参考生成", "Reference");
    if (value === "camera_motion") return l("运镜调整", "Camera motion");
    if (value === "audio_to_video") return l("音频生视频", "Audio to video");
    if (value === "compare_versions") return l("版本对比", "Compare versions");
    return fallback;
}

export function buildConfigNodeVideoOperationOptions(config: AiConfig, inputSummary: CanvasConfigNodePanelProps["inputSummary"]) {
    const videoProfile = modelCapabilityConfigFor(config, config.model).video;
    const { maxFrameImages, maxFrameAudios } = resolveVideoReferenceCapabilities(config.model, videoProfile, hasDeclaredModelCapability(config, config.model, "video"), isBeefTVModelRoute(config.model, config));
    const visualCount = inputSummary.imageCount + inputSummary.characterCount;
    const totalMediaCount = visualCount + inputSummary.videoCount + inputSummary.audioCount;
    return videoOperationOptions
        .filter(
            (option) =>
                ["text_to_video", "image_to_video", "reference_to_video", "inpaint", "extend", "audio_to_video"].includes(option.value) &&
                videoProfile?.operations.includes(option.value),
        )
        .map((option) => ({
            ...option,
            label: localizedVideoOperationLabel(option.value, option.label),
            disabled:
                option.value === "image_to_video"
                    ? visualCount < 1 ||
                      visualCount > maxFrameImages ||
                      inputSummary.characterCount > 0 ||
                      inputSummary.videoCount > 0 ||
                      inputSummary.audioCount > maxFrameAudios
                    : ["inpaint", "extend"].includes(option.value)
                      ? inputSummary.videoCount < 1
                      : option.value === "text_to_video"
                        ? totalMediaCount > 0
                        : option.value === "audio_to_video"
                          ? inputSummary.audioCount < 1 || visualCount + inputSummary.videoCount > 0
                          : totalMediaCount < 1,
        }));
}

export function CanvasConfigNodePanel({ config: configProp, node, isRunning, inputSummary, connectedImageNodeIds, onConfigChange, onGenerate, onComposerToggle, workspaceMode = "professional" }: CanvasConfigNodePanelProps) {
    useI18n();
    useRuntimeProtocolCatalogVersion();
    const effectiveConfig = useEffectiveConfig();
    const globalConfig = configProp || effectiveConfig;
    const theme = canvasThemes[useActiveTheme()];
    const mode = node.metadata?.generationMode === "video" || node.metadata?.generationMode === "audio" ? node.metadata.generationMode : "image";
    const simpleMode = workspaceMode === "simple";
    const requirements = buildCanvasGenerationRequirements(globalConfig, node, mode, inputSummary, undefined, connectedImageNodeIds);
    const config = buildNodeConfig(globalConfig, node, mode, requirements);
    const videoProfile = mode === "video" ? modelCapabilityConfigFor(config, config.model).video : undefined;
    const videoRefCaps = mode === "video"
        ? resolveVideoReferenceCapabilities(config.model, videoProfile, hasDeclaredModelCapability(config, config.model, "video"), isBeefTVModelRoute(config.model, config))
        : undefined;
    const controlsSupported = videoSupportsAdvancedControls(videoProfile);
    const chipStyle = { background: theme.node.fill, color: theme.node.text };
    const hasAnyInput = Boolean(inputSummary.textCount || inputSummary.imageCount || inputSummary.videoCount || inputSummary.audioCount || inputSummary.characterCount);
    const hasComposerContent = Boolean((node.metadata?.composerContent ?? node.metadata?.prompt ?? "").trim());
    const canGenerate = hasComposerContent || (mode === "audio" ? inputSummary.textCount > 0 : hasAnyInput);

    return (
        <div className="canvas-config-node-panel thin-scrollbar flex h-full w-full cursor-move flex-col gap-3.5 overflow-y-auto px-4 pb-4 pt-8 text-sm" style={{ color: theme.node.text }} onWheel={(event) => event.stopPropagation()}>
            <div className="flex min-h-9 items-center justify-between gap-3">
                <div className="shrink-0 text-sm font-semibold">{simpleMode ? l("快速生成", "Quick generate") : l("生成配置", "Generation config")}</div>
                {simpleMode ? (
                    <span className="rounded-md px-2 py-1 text-[var(--fs-tiny)]" style={{ background: theme.node.fill, color: theme.node.muted }}>
                        {l("自动配置", "Auto")}
                    </span>
                ) : (
                    <div className="cursor-default" data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                        <SegmentedControl
                            size="sm"
                            className="canvas-config-mode !rounded-md !p-0.5"
                            value={mode}
                            onChange={(value) => onConfigChange(node.id, { generationMode: value as CanvasGenerationMode })}
                            options={[
                                {
                                    value: "image",
                                    label: (
                                        <span className="inline-flex items-center gap-1">
                                            <ImageIcon className="size-3.5" />
                                            {l("生图", "Image")}
                                        </span>
                                    ),
                                },
                                {
                                    value: "video",
                                    label: (
                                        <span className="inline-flex items-center gap-1">
                                            <Video className="size-3.5" />
                                            {l("视频", "Video")}
                                        </span>
                                    ),
                                },
                                {
                                    value: "audio",
                                    label: (
                                        <span className="inline-flex items-center gap-1">
                                            <Music2 className="size-3.5" />
                                            {l("音频", "Audio")}
                                        </span>
                                    ),
                                },
                            ]}
                        />
                    </div>
                )}
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <InputChip label={l("提示词", "Prompts")} value={l(`${inputSummary.textCount} 个`, `${inputSummary.textCount}`)} style={chipStyle} />
                <InputChip label={l("参考图", "Images")} value={l(`${inputSummary.imageCount} 张`, `${inputSummary.imageCount}`)} style={chipStyle} />
                <InputChip label={l("参考视频", "Videos")} value={l(`${inputSummary.videoCount} 个`, `${inputSummary.videoCount}`)} style={chipStyle} />
                <InputChip label={l("参考音频", "Audio")} value={l(`${inputSummary.audioCount} 个`, `${inputSummary.audioCount}`)} style={chipStyle} />
                {inputSummary.characterCount ? <InputChip label={l("角色卡", "Characters")} value={l(`${inputSummary.characterCount} 个`, `${inputSummary.characterCount}`)} style={chipStyle} /> : null}
            </div>

            <button
                type="button"
                className="canvas-config-prompt-button group flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left"
                style={{ background: theme.node.fill, color: theme.node.text }}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={onComposerToggle}
            >
                <span className="grid size-7 shrink-0 place-items-center rounded-md" style={{ background: theme.node.panel }}>
                    {simpleMode ? <MessageSquare className="size-3.5" /> : <Sparkles className="size-3.5" />}
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block text-[var(--fs-label)] font-semibold">{simpleMode ? l("编辑生成内容", "Edit prompt") : l("组装提示词", "Compose prompt")}</span>
                    <span className="block truncate text-[var(--fs-tiny)]" style={{ color: theme.node.muted }}>
                        {hasComposerContent ? l("已填写，可继续编辑或引用素材", "Ready — edit or add @ references") : l("输入提示词，或用 @ 引用连接素材", "Enter a prompt or use @ to reference media")}
                    </span>
                </span>
                <ChevronDown className="size-3.5 -rotate-90 opacity-45 transition-transform group-hover:translate-x-0.5" />
            </button>

            {mode === "video" && !simpleMode ? (
                <div className="cursor-default" data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    {(videoSupportsTaskTypeConstraints(videoProfile) || controlsSupported) ? (
                        <Select
                            aria-label={l("视频生成模式", "Video generation mode")}
                            className="w-full"
                            value={resolveVideoOperation(
                                inputSummary,
                                node.metadata?.videoEditOperation,
                                declaredOrOmniVideoCapability(config, config.model),
                                {
                                    hasExplicitFrame: inputSummary.imageCount > 0 && hasConnectedExplicitVideoFrame(node.metadata, connectedImageNodeIds),
                                },
                            )}
                            options={buildConfigNodeVideoOperationOptions(config, inputSummary)}
                            onChange={(value) => onConfigChange(node.id, { videoEditOperation: value as CanvasVideoEditOperation })}
                        />
                    ) : (
                        <div
                            className="flex h-9 min-w-0 items-center gap-2 rounded-lg border px-2 text-[var(--fs-label)]"
                            style={{ background: theme.node.fill, borderColor: theme.node.stroke, color: theme.node.text }}
                            title={l("已连接的图片、视频和音频会自动传给模型", "Connected images, videos, and audio are sent to the model automatically")}
                        >
                            <ImageIcon className="size-3.5 shrink-0 opacity-75" />
                            <span className="shrink-0 font-medium">{videoProfile?.operations.includes("reference_to_video") ? l("参考生成", "Reference") : l("图片生成", "Image to video")}</span>
                            <span className="min-w-0 truncate opacity-60">{l("已连接媒体自动映射", "Connected media mapped automatically")}</span>
                        </div>
                    )}
                </div>
            ) : null}

            {mode === "video" && !simpleMode && (controlsSupported || videoProfile?.duration.continuous) ? (
                <CanvasH3Controls
                    controls={videoProfile?.controls}
                    durationConfig={videoProfile?.duration}
                    value={node.metadata?.videoH3Options}
                    duration={config.videoSeconds}
                    onDurationChange={(seconds) => onConfigChange(node.id, { seconds })}
                    onChange={(videoH3Options) => {
                        if (config.model) useCreationPreferencesStore.getState().rememberVideoH3OptionsPreference(config.model, videoH3Options);
                        onConfigChange(node.id, { videoH3Options });
                    }}
                />
            ) : null}
            {mode === "video" && videoRefCaps ? (
                <CanvasH3UnsupportedFrames
                    metadata={node.metadata}
                    middleFrameSupported={videoRefCaps.middleFrameSupport !== "unsupported"}
                    endFrameSupported={videoRefCaps.endFrameSupported}
                    onChange={(patch) => onConfigChange(node.id, patch)}
                />
            ) : null}

            {simpleMode ? (
                <div className="rounded-lg px-3 py-2.5 text-[var(--fs-label)]" style={{ background: theme.node.fill, color: theme.node.muted }}>
                    {l("将使用当前默认模型与生成参数", "Uses current default model and settings")}
                </div>
            ) : null}

            <PluginNodePanelsSection node={node} onConfigChange={onConfigChange} />

            <Button variant="primary" className="mt-auto !h-9 !w-full !cursor-pointer !rounded-lg" disabled={isRunning || !canGenerate} onMouseDown={(event) => event.stopPropagation()} onClick={() => onGenerate(node.id)}>
                <span className="inline-flex items-center gap-1.5">
                    {isRunning ? (
                        <>
                            <LoaderCircle className="size-4 animate-spin" />
                            <span>{l("生成中", "Generating")}</span>
                        </>
                    ) : (
                        <>
                            <span>{l("生成", "Generate")}</span>
                            <Play className="size-4" />
                            <span>{l("开始生成", "Start")}</span>
                        </>
                    )}
                </span>
            </Button>
        </div>
    );
}

function PluginNodePanelsSection({
    node,
    onConfigChange,
}: {
    node: CanvasNodeData;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeMetadata>) => void;
}) {
    const entries = usePluginSlot("canvas.nodePanel");
    const matching = entries.filter(
        (entry) => !entry.payload.nodeTypes?.length || entry.payload.nodeTypes.includes(node.type),
    );
    if (matching.length === 0) return null;
    return (
        <div className="flex flex-col gap-2">
            {matching.map((entry) => {
                const Comp = entry.payload.component;
                return (
                    <div key={entry.entryId} className="rounded-lg border border-border/50 p-2.5 text-xs">
                        {entry.payload.title ? (
                            <div className="mb-1.5 font-medium opacity-75">{entry.payload.title}</div>
                        ) : null}
                        <Comp
                            node={node}
                            updateNode={(patch) => {
                                if (patch.metadata) {
                                    onConfigChange(node.id, patch.metadata);
                                }
                            }}
                            updateMetadata={(patch) => onConfigChange(node.id, patch as Partial<CanvasNodeMetadata>)}
                        />
                    </div>
                );
            })}
        </div>
    );
}

function InputChip({ label, value, style }: { label: string; value: string; style: CSSProperties }) {
    return (
        <div className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[var(--fs-label)]" style={style}>
            <span>{label}</span>
            <span className="font-medium">{value}</span>
        </div>
    );
}
