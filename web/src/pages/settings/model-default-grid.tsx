import { AudioLines, Bot, Film, Image, MessageSquareText, ScanEye } from "lucide-react";
import { Select } from "@/components/ui/base/select";
import { assistantModelOptions, normalizeAssistantModel } from "@/lib/assistant-model";
import { mediaReviewModelOptions, normalizeMediaReviewModel } from "@/lib/media-review-model";
import { filterDefaultImageModels, groupModelsByDisplayName } from "@/lib/model-selection";
import {
    filterModelsByCapability,
    isBuiltinBeefTVChannel,
    modelDisplayName,
    resolveModelChannel,
    type AiConfig,
    type ModelCapability,
} from "@/stores/use-config-store";
import { isWebWorkspaceMode, workspaceCapabilities } from "@/services/workspace-mode";
import { Button } from "@/components/ui/base/buttons";
import { useI18n } from "@/i18n";

export type DefaultModelKey = "imageModel" | "videoModel" | "textModel" | "audioModel" | "assistantModel" | "mediaReviewModel";

type CapabilityRow = {
    kind: "capability";
    id: string;
    capability: ModelCapability;
    modelKey: DefaultModelKey;
    titleZh: string;
    titleEn: string;
    icon: typeof Image;
};

type AssistantRow = {
    kind: "assistant" | "media-review";
    id: string;
    modelKey: DefaultModelKey;
    titleZh: string;
    titleEn: string;
    icon: typeof Image;
};

const rows: Array<CapabilityRow | AssistantRow> = [
    { kind: "capability", id: "image", capability: "image", modelKey: "imageModel", titleZh: "默认生图模型", titleEn: "Default Image Model", icon: Image },
    { kind: "capability", id: "video", capability: "video", modelKey: "videoModel", titleZh: "默认视频模型", titleEn: "Default Video Model", icon: Film },
    { kind: "capability", id: "text", capability: "text", modelKey: "textModel", titleZh: "默认文本模型", titleEn: "Default Text Model", icon: MessageSquareText },
    { kind: "assistant", id: "assistant", modelKey: "assistantModel", titleZh: "助手模型", titleEn: "Assistant Model", icon: Bot },
    { kind: "media-review", id: "multimodal", modelKey: "mediaReviewModel", titleZh: "默认多模态模型", titleEn: "Default Multimodal Model", icon: ScanEye },
    { kind: "capability", id: "audio", capability: "audio", modelKey: "audioModel", titleZh: "默认音频模型", titleEn: "Default Audio Model", icon: AudioLines },
];

/**
 * Excludes non-generative reference-only utility models (such as BiRefNet cutout)
 * using declared image capabilities (with undeclared BYOK fallback) from default
 * image-generation dropdown candidates.
 */
export function filterDefaultCapabilityModels(
    models: ReadonlyArray<string>,
    capability: ModelCapability,
    config: Pick<AiConfig, "channels" | "models">,
): string[] {
    if (capability !== "image" || models.length === 0) return [...models];
    return filterDefaultImageModels(config, models);
}

export function ModelDefaultGrid({ config, onChange, onOpenChannels }: { config: AiConfig; onChange: (key: DefaultModelKey, model: string) => void; onOpenChannels?: () => void }) {
    const { l } = useI18n();
    const localMode = workspaceCapabilities().local;
    const webMode = isWebWorkspaceMode();
    const assistantModel = normalizeAssistantModel(config, config.assistantModel);
    const assistantOptions = assistantModelOptions(config);
    const mediaReviewModel = normalizeMediaReviewModel(config, config.mediaReviewModel);
    const mediaReviewOptions = mediaReviewModelOptions(config);
    return (
        <div className="model-default-settings">
            {rows.map((row) => {
                const title = l(row.titleZh, row.titleEn);
                const isAssistant = row.kind === "assistant";
                const isMediaReview = row.kind === "media-review";
                const rawCapabilityModels = row.kind === "capability" ? filterModelsByCapability(config.models, row.capability, config.channels) : [];
                const models = row.kind === "capability"
                    ? filterDefaultCapabilityModels(rawCapabilityModels, row.capability, config)
                    : isAssistant
                      ? assistantOptions
                      : mediaReviewOptions;
                const selected = isAssistant ? assistantModel : isMediaReview ? mediaReviewModel : config[row.modelKey];
                const groups = row.kind === "capability" && row.capability === "video"
                    ? groupModelsByDisplayName(config, models)
                    : models.map((model) => ({ key: model, models: [model] }));
                const options = groups.map((group) => {
                    const model = group.models.includes(selected) ? selected : group.models[0];
                    const label = modelDisplayName(config, model);
                    const modelChannel = resolveModelChannel(config, model);
                    const channel = webMode ? "" : (isBuiltinBeefTVChannel(modelChannel) ? "BeefTV" : modelChannel.name || l("未命名渠道", "Untitled provider"));
                    return { value: model, label, searchLabel: channel ? `${label} ${channel}` : label, channel };
                });
                if (isAssistant) {
                    const followUnsupported = Boolean(config.textModel?.trim()) && !normalizeAssistantModel(config, config.textModel);
                    const followLabel = followUnsupported
                        ? l("跟随默认文本模型（当前默认模型不支持助手）", "Follow default text model (unsupported for assistant)")
                        : l("跟随默认文本模型", "Follow default text model");
                    options.unshift({ value: "", label: followLabel, searchLabel: l("跟随默认文本模型", "Follow default text model"), channel: "" });
                }
                if (isMediaReview) options.unshift({ value: "", label: l("不使用独立多模态模型", "No separate multimodal model"), searchLabel: l("不使用独立多模态模型", "No separate multimodal model"), channel: "" });
                const unavailable = isAssistant || isMediaReview ? Boolean(config[row.modelKey] && !selected) : Boolean(selected && !options.some((option) => option.value === selected));
                const value = unavailable ? undefined : (isAssistant || isMediaReview) && !config[row.modelKey] ? "" : options.some((option) => option.value === selected) ? selected : undefined;
                const Icon = row.icon;
                return (
                    <section key={row.id} className="model-default-setting-row" aria-labelledby={`default-${row.id}-title`}>
                        <div className="model-default-setting-label">
                            <Icon className="size-4 shrink-0 text-foreground/50" />
                            <h3 id={`default-${row.id}-title`}>{title}</h3>
                        </div>
                        <div className="model-default-setting-control">
                            <Select
                                aria-label={title}
                                className="model-default-select"
                                value={value}
                                options={options}
                                placeholder={unavailable ? l("已选模型不可用，请重新选择", "Selected model unavailable") : options.length ? l("选择模型", "Select model") : l("暂无可用模型", "No models available")}
                                disabled={!options.length}
                                showSearch={{ optionFilterProp: "searchLabel" }}
                                listHeight={256}
                                popupMatchSelectWidth
                                classNames={{ popup: { root: `model-default-select-popup model-default-select-popup-${row.id}` } }}
                                optionRender={(option) => (
                                    <div className="model-default-select-option">
                                        <span>{option.data.label}</span>
                                        {option.data.channel ? <span className="model-default-select-channel">{option.data.channel}</span> : null}
                                    </div>
                                )}
                                onChange={(model) => onChange(row.modelKey, model)}
                            />
                            {!options.length && localMode && onOpenChannels ? <Button variant="link" size="sm" onClick={onOpenChannels}>{l("添加模型渠道", "Add Provider")}</Button> : null}
                        </div>
                    </section>
                );
            })}
        </div>
    );
}
