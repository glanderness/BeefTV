import { Button, Input, Select, Tag } from "antd";
import { CheckCircle2, ImagePlus, RefreshCw, UserRound, Volume2, VolumeX } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import type { ProjectAsset, VoiceProfile } from "@/services/api/projects";

export const REPRESENTATION_ROLES = [
    { value: "primary", label: "主定妆（Primary）" },
    { value: "front", label: "正面视角（Front）" },
    { value: "side", label: "侧面视角（Side）" },
    { value: "back", label: "背面视角（Back）" },
    { value: "turnaround_sheet", label: "三视图母版（Turnaround）" },
] as const;

type CharacterBibleCardProps = {
    asset: ProjectAsset;
    heroModel: string;
    voiceProfiles: VoiceProfile[];
    voicesLoading: boolean;
    selectedRole: string;
    costumeValue: string;
    voiceInstructions: string;
    busy: boolean;
    onSelectRole: (role: string) => void;
    onCostumeChange: (value: string) => void;
    onVoiceInstructionsChange: (value: string) => void;
    onTriggerUpload: () => void;
    onSaveDefinition: () => void;
    onBumpVersion: () => void;
    onBindVoice: (voiceProfileId: string) => void;
    onClearVoice: () => void;
};

export function CharacterBibleCard({
    asset,
    heroModel,
    voiceProfiles,
    voicesLoading,
    selectedRole,
    costumeValue,
    voiceInstructions,
    busy,
    onSelectRole,
    onCostumeChange,
    onVoiceInstructionsChange,
    onTriggerUpload,
    onSaveDefinition,
    onBumpVersion,
    onBindVoice,
    onClearVoice,
}: CharacterBibleCardProps) {
    const card = asset.character;
    const reps = card?.representations || [];
    const primaryRep = reps.find((item) => item.role === "primary") || reps[0];
    const voiceValue = card?.voice?.profile.id || undefined;

    return (
        <article className="sds-character-card">
            <div className="sds-character-head">
                <div className="sds-character-title-wrap">
                    <h3 className="sds-character-name">{asset.title}</h3>
                    <Tag>v{card?.version ?? asset.versionCount ?? 1}</Tag>
                    <Tag color={card?.visualStatus === "ready" ? "green" : card?.visualStatus === "partial" ? "blue" : "default"}>
                        {card?.visualStatus === "ready"
                            ? "三视图就绪"
                            : card?.visualStatus === "partial"
                              ? `已传 ${reps.length} 视角`
                              : "待上传定妆"}
                    </Tag>
                    <Tag color={card?.voiceStatus === "ready" ? "green" : "default"}>
                        {card?.voiceStatus === "ready" ? "音色已锁" : "待绑音色"}
                    </Tag>
                </div>
                <Button size="small" icon={<RefreshCw className="size-3.5" />} loading={busy} onClick={onBumpVersion}>
                    升版定稿
                </Button>
            </div>

            <div className="sds-character-body">
                <div className="sds-character-media">
                    {primaryRep ? (
                        <CachedResourceImage
                            storageKey={`resource:${primaryRep.resourceId}`}
                            previewSize={256}
                            alt={asset.title}
                            className="sds-character-thumb"
                        />
                    ) : (
                        <div className="sds-character-thumb-placeholder">
                            <UserRound className="size-6" />
                            <span>待上传定妆母图</span>
                        </div>
                    )}
                    <div className="sds-rep-badges">
                        {REPRESENTATION_ROLES.map((roleOpt) => {
                            const hit = reps.some((r) => r.role === roleOpt.value);
                            return (
                                <span
                                    key={roleOpt.value}
                                    className="sds-rep-dot"
                                    data-ready={hit ? "true" : "false"}
                                    title={roleOpt.label}
                                >
                                    {hit ? <CheckCircle2 className="size-3" /> : null}
                                    {roleOpt.value === "turnaround_sheet" ? "三视图" : roleOpt.label.slice(0, 2)}
                                </span>
                            );
                        })}
                    </div>
                </div>

                <div className="sds-character-fields">
                    <div className="sds-field-stack">
                        <span className="sds-field-label">上传 / 替换角色视角图（{heroModel} 精修母图）</span>
                        <div className="sds-inline-actions">
                            <Select
                                size="small"
                                value={selectedRole}
                                options={REPRESENTATION_ROLES.map((r) => ({ value: r.value, label: r.label }))}
                                onChange={onSelectRole}
                                style={{ width: 170 }}
                            />
                            <Button size="small" icon={<ImagePlus className="size-3.5" />} loading={busy} onClick={onTriggerUpload}>
                                上传视角图
                            </Button>
                        </div>
                    </div>

                    <div className="sds-field-stack">
                        <span className="sds-field-label">固定服装关键词（换衣会升版并触发旧镜头告警）</span>
                        <div className="sds-inline-actions">
                            <Input
                                size="small"
                                value={costumeValue}
                                placeholder="输入固定服装、发型、饰品关键词"
                                onChange={(event) => onCostumeChange(event.target.value)}
                            />
                            <Button size="small" loading={busy} onClick={onSaveDefinition}>
                                保存锚点
                            </Button>
                        </div>
                    </div>

                    <div className="sds-field-stack">
                        <span className="sds-field-label">专属 TTS 音色与语气指令</span>
                        <div className="sds-inline-actions">
                            <Select
                                size="small"
                                loading={voicesLoading}
                                value={voiceValue}
                                placeholder="选择专属音色"
                                options={voiceProfiles.map((p) => ({
                                    value: p.id,
                                    label: `${p.name} · ${p.timbre || p.provider}`,
                                }))}
                                onChange={onBindVoice}
                                style={{ minWidth: 180, flex: 1 }}
                            />
                            {card?.voice ? (
                                <Button size="small" icon={<VolumeX className="size-3.5" />} loading={busy} onClick={onClearVoice}>
                                    解绑
                                </Button>
                            ) : (
                                <span className="sds-muted-stat">
                                    <Volume2 className="size-3.5 inline mr-1" />
                                    未绑定
                                </span>
                            )}
                        </div>
                        <Input
                            size="small"
                            value={voiceInstructions}
                            placeholder="语气指令（如：冷冽低沉，语速略慢，带压迫感）"
                            onChange={(event) => onVoiceInstructionsChange(event.target.value)}
                        />
                    </div>
                </div>
            </div>
        </article>
    );
}
