import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui/base/select";
import { AudioLines, Play, Square, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { EntitySamplePlayer } from "./entity-sample-player";
import { useRenderableAudioUrl } from "@/hooks/use-renderable-audio-url";
import { CHARACTER_VOICE_UPLOAD_ACCEPT, isSupportedCharacterVoiceFile } from "@/lib/character-voice-formats";
import { entityCardVoiceSampleResourceId } from "@/lib/entity-card";
import { collectCatalogPresetVoices, type CatalogPresetVoiceOption } from "@/lib/model-selection";
import { getPlayingAudioVoiceId, isPlayableVoicePreviewUrl, previewAudioVoice, stopAudioVoicePreview } from "@/lib/voice-preview-player";
import { listVoiceProfiles } from "@/services/api/projects";
import { resourceFileUrl, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import type { AudioAsset, EntityVoiceBinding } from "@/stores/asset-types";
import { useConfigStore } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

type Props = {
    open: boolean;
    visible: boolean;
    value: EntityVoiceBinding;
    libraryAudioAssets: AudioAsset[];
    canvasAudioNodes?: CanvasNodeData[];
    readOnly?: boolean;
    uploadingSample: boolean;
    onUploadingChange: (uploading: boolean) => void;
    onChange: (next: EntityVoiceBinding) => void;
};

type PresetSelectItem = {
    value: string;
    label: string;
    voiceKey: string;
    voiceName: string;
    provider?: string;
    language?: string;
    timbre?: string;
    profileId?: string;
    sampleResourceId?: string;
};

type PresetSelectGroup = {
    label: string;
    options: Array<{ value: string; label: string }>;
};

export function EntityCardVoiceSection({ open, visible, value, libraryAudioAssets, canvasAudioNodes = [], readOnly = false, uploadingSample, onUploadingChange, onChange }: Props) {
    const { message } = useFeedback();
    const config = useConfigStore((state) => state.config);
    const audioInputRef = useRef<HTMLInputElement>(null);
    const sampleAudioRef = useRef<HTMLAudioElement>(null);
    const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(() => getPlayingAudioVoiceId());

    const uploadSession = useRef(0);
    useEffect(() => {
        return () => { uploadSession.current += 1; };
    }, [open]);

    const pauseSampleAudio = () => {
        const el = sampleAudioRef.current;
        if (!el) return;
        try {
            el.pause();
        } catch {
            // Ignore pause failure on detached media elements
        }
    };

    const profilesQuery = useQuery({
        queryKey: ["workspace-voice-profiles"],
        queryFn: ({ signal }) => listVoiceProfiles(signal),
        enabled: open,
        staleTime: 60_000,
        retry: 1,
    });

    useEffect(() => {
        if (!open || !visible) {
            stopAudioVoicePreview();
            pauseSampleAudio();
            setPlayingVoiceId(null);
        }
        return () => {
            stopAudioVoicePreview();
        };
    }, [open, visible]);

    const currentTrimmedVoiceKey = value.voiceKey?.trim() || "";
    useEffect(() => {
        const active = getPlayingAudioVoiceId();
        if (active && active !== currentTrimmedVoiceKey) {
            stopAudioVoicePreview();
            setPlayingVoiceId(null);
        }
    }, [currentTrimmedVoiceKey]);

    const profiles = profilesQuery.data?.profiles ?? [];
    const sampleResourceId = entityCardVoiceSampleResourceId(value);
    const rawSampleStorageKey = value.sampleStorageKey?.trim() || (sampleResourceId ? resourceStorageKey(sampleResourceId) : undefined);
    const rawSampleAudioUrl = sampleResourceId ? resourceFileUrl(sampleResourceId) : value.sampleUrl?.trim() || "";
    const hasSampleAudio = Boolean(rawSampleStorageKey || rawSampleAudioUrl);

    const sampleAudio = useRenderableAudioUrl(rawSampleStorageKey, rawSampleAudioUrl, {
        enabled: open && hasSampleAudio,
        eager: true,
    });

    const catalogVoiceGroups = useMemo(() => collectCatalogPresetVoices(config), [config]);

    const { presetSelectOptions, presetItemsByValue, previewUrlByVoiceKey } = useMemo(() => {
        const itemsByValue = new Map<string, PresetSelectItem>();
        const previewByKey = new Map<string, string>();
        const groups: PresetSelectGroup[] = [];
        const catalogVoiceKeys = new Set<string>();

        for (const group of catalogVoiceGroups) {
            const opts: Array<{ value: string; label: string }> = [];
            for (const voice of group.options as CatalogPresetVoiceOption[]) {
                const optValue = `catalog:${voice.voiceKey}`;
                catalogVoiceKeys.add(voice.voiceKey);
                if (voice.previewUrl) previewByKey.set(voice.voiceKey, voice.previewUrl);
                itemsByValue.set(optValue, {
                    value: optValue,
                    label: voice.label,
                    voiceKey: voice.voiceKey,
                    voiceName: voice.label,
                    provider: voice.provider,
                });
                opts.push({ value: optValue, label: voice.label });
            }
            if (opts.length) {
                groups.push({ label: group.label, options: opts });
            }
        }

        const customProfileOpts: Array<{ value: string; label: string }> = [];
        const legacyProfileOpts: Array<{ value: string; label: string }> = [];
        const currentVoiceKey = value.voiceKey?.trim() || "";
        const hasCatalogVoices = catalogVoiceKeys.size > 0;

        for (const profile of profiles) {
            if (catalogVoiceKeys.has(profile.voiceKey)) continue;
            const isLegacyBuiltin = profile.provider === "openai_compatible" && !profile.sampleResourceId;
            if (isLegacyBuiltin && hasCatalogVoices && profile.voiceKey !== currentVoiceKey) {
                continue;
            }
            const optValue = `profile:${profile.id}`;
            const label = [profile.name, profile.language, profile.timbre].filter(Boolean).join(" · ");
            itemsByValue.set(optValue, {
                value: optValue,
                label,
                profileId: profile.id,
                voiceKey: profile.voiceKey,
                voiceName: profile.name,
                provider: profile.provider,
                language: profile.language,
                timbre: profile.timbre,
                sampleResourceId: profile.sampleResourceId?.trim() || undefined,
            });
            if (isLegacyBuiltin) {
                legacyProfileOpts.push({ value: optValue, label });
            } else {
                customProfileOpts.push({ value: optValue, label });
            }
        }

        if (customProfileOpts.length) {
            groups.push({ label: "自定义音色档案", options: customProfileOpts });
        }
        if (legacyProfileOpts.length) {
            groups.push({ label: hasCatalogVoices ? "历史兼容音色" : "通用预设音色", options: legacyProfileOpts });
        }

        // Preserve any previously saved custom voiceKey so opening an existing card never hides its binding.
        if (currentVoiceKey && !Array.from(itemsByValue.values()).some((item) => item.voiceKey === currentVoiceKey)) {
            const optValue = `bound:${currentVoiceKey}`;
            const label = value.voiceName?.trim() || currentVoiceKey;
            itemsByValue.set(optValue, {
                value: optValue,
                label,
                voiceKey: currentVoiceKey,
                voiceName: label,
                provider: value.provider,
            });
            groups.push({ label: "当前已绑定", options: [{ value: optValue, label }] });
        }

        return {
            presetSelectOptions: groups,
            presetItemsByValue: itemsByValue,
            previewUrlByVoiceKey: previewByKey,
        };
    }, [catalogVoiceGroups, profiles, value.voiceKey, value.voiceName, value.provider]);

    const selectedPresetValue = useMemo(() => {
        const key = value.voiceKey?.trim();
        if (key) {
            if (presetItemsByValue.has(`catalog:${key}`)) return `catalog:${key}`;
            for (const item of presetItemsByValue.values()) {
                if (item.voiceKey === key) return item.value;
            }
        }
        if (value.profileId && presetItemsByValue.has(`profile:${value.profileId}`)) {
            return `profile:${value.profileId}`;
        }
        return undefined;
    }, [presetItemsByValue, value.profileId, value.voiceKey]);

    const selectedPreviewUrl = useMemo(() => {
        const key = value.voiceKey?.trim();
        if (!key) return "";
        return previewUrlByVoiceKey.get(key) || "";
    }, [previewUrlByVoiceKey, value.voiceKey]);

    const canPreviewSelectedVoice = Boolean(value.voiceKey?.trim() && isPlayableVoicePreviewUrl(selectedPreviewUrl));

    const existingSampleOptions = useMemo(() => {
        const items: Array<{ value: string; label: string; resourceId?: string; storageKey?: string; url: string; title: string }> = [];
        const seen = new Set<string>();
        for (const node of canvasAudioNodes) {
            const storageKey = node.metadata?.storageKey;
            const resourceId = resourceIdFromStorageKey(storageKey);
            const url = resourceId ? resourceFileUrl(resourceId) : node.metadata?.content || "";
            if (!url && !resourceId) continue;
            const key = resourceId ? `res:${resourceId}` : `url:${url}`;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({
                value: key,
                label: `画布音频 · ${node.title || "未命名音频"}`,
                resourceId: resourceId || undefined,
                storageKey: storageKey || (resourceId ? resourceStorageKey(resourceId) : undefined),
                url,
                title: node.title || "画布音频样本",
            });
        }
        for (const asset of libraryAudioAssets) {
            const resourceId = resourceIdFromStorageKey(asset.data.storageKey);
            const url = resourceId ? resourceFileUrl(resourceId) : asset.data.url || "";
            if (!url && !resourceId) continue;
            const key = resourceId ? `res:${resourceId}` : `url:${url}`;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({
                value: key,
                label: asset.title || "未命名音频",
                resourceId: resourceId || undefined,
                storageKey: asset.data.storageKey || (resourceId ? resourceStorageKey(resourceId) : undefined),
                url,
                title: asset.title || "素材库音频样本",
            });
        }
        return items;
    }, [canvasAudioNodes, libraryAudioAssets]);

    const handleSelectProfile = (selectedValue: string | undefined) => {
        stopAudioVoicePreview();
        pauseSampleAudio();
        setPlayingVoiceId(null);
        if (!selectedValue) {
            onChange({
                ...value,
                profileId: undefined,
                voiceKey: undefined,
                voiceName: hasSampleAudio ? "自定义音色样本" : undefined,
                provider: undefined,
            });
            return;
        }
        const picked = presetItemsByValue.get(selectedValue);
        if (!picked) return;
        const profileSampleId = picked.sampleResourceId;
        onChange({
            ...value,
            profileId: picked.profileId,
            voiceKey: picked.voiceKey,
            voiceName: picked.voiceName,
            provider: picked.provider,
            language: picked.language || value.language,
            timbre: picked.timbre || value.timbre,
            ...(profileSampleId
                ? {
                      sampleResourceId: profileSampleId,
                      sampleStorageKey: resourceStorageKey(profileSampleId),
                      sampleUrl: resourceFileUrl(profileSampleId),
                  }
                : {}),
        });
    };

    const clearSample = () => {
        pauseSampleAudio();
        onChange({
            ...value,
            sampleResourceId: undefined,
            sampleStorageKey: undefined,
            sampleUrl: undefined,
            ...(value.voiceKey?.trim() ? {} : { voiceName: undefined }),
        });
    };

    const handleUploadAudioSample = async (file?: File) => {
        if (!file || readOnly || uploadingSample) return;
        if (!isSupportedCharacterVoiceFile(file)) {
            message.warning("不支持该音频格式，请上传 MP3、WAV、M4A、AAC、FLAC、OGG、Opus 或 WebM 音频");
            return;
        }
        const session = uploadSession.current;
        onUploadingChange(true);
        try {
            const resource = await uploadResourceFile(file, "audio");
            if (session !== uploadSession.current) return;
            onChange({
                ...value,
                voiceName: (value.voiceKey && value.voiceName) || file.name.replace(/\.[^.]+$/, "") || "自定义音色样本",
                sampleResourceId: resource.id,
                sampleStorageKey: resourceStorageKey(resource.id),
                sampleUrl: resourceFileUrl(resource.id),
            });
            message.success("已上传参考音色样本");
        } catch (error) {
            if (session === uploadSession.current) message.error(error instanceof Error ? error.message : "上传音频失败");
        } finally {
            if (session === uploadSession.current) onUploadingChange(false);
        }
    };

    const handleTogglePreview = () => {
        const key = currentTrimmedVoiceKey;
        if (!key || !canPreviewSelectedVoice) return;
        pauseSampleAudio();
        if (playingVoiceId === key) {
            stopAudioVoicePreview();
            setPlayingVoiceId(null);
            return;
        }
        void previewAudioVoice(key, selectedPreviewUrl, (nextPlaying) => setPlayingVoiceId(nextPlaying), {
            onError: (msg) => message.warning(msg),
        });
    };

    const isPlayingSelectedVoice = Boolean(currentTrimmedVoiceKey && playingVoiceId === currentTrimmedVoiceKey);

    const disabled = readOnly || uploadingSample;
    return (
        <section className="entity-voice" aria-label="角色音色绑定">
            <input
                ref={audioInputRef}
                type="file"
                accept={CHARACTER_VOICE_UPLOAD_ACCEPT}
                hidden
                disabled={disabled}
                onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void handleUploadAudioSample(file);
                }}
            />
            <div className="flex min-h-[30px] items-center justify-between">
                <span>音色</span>
                {hasSampleAudio && !readOnly && (
                    <Button size="sm" variant="text" loading={uploadingSample} icon={<Upload size={14} />}
                        onClick={() => audioInputRef.current?.click()}>替换音频</Button>
                )}
            </div>
            <div className="entity-sample" onDragOver={event => {
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = disabled ? "none" : "copy";
            }} onDrop={event => {
                event.preventDefault();
                event.stopPropagation();
                if (disabled) return;
                if (event.dataTransfer.files.length > 1) {
                    message.warning("请一次添加一段参考音频");
                    return;
                }
                void handleUploadAudioSample(event.dataTransfer.files[0]);
            }}>
                {hasSampleAudio ? (
                    <>
                        {sampleAudio.url ? (
                            <EntitySamplePlayer
                                key={sampleAudio.url}
                                audioRef={sampleAudioRef}
                                url={sampleAudio.url}
                                onPlay={() => {
                                    stopAudioVoicePreview();
                                    setPlayingVoiceId(null);
                                }}
                                onError={sampleAudio.handleMediaError}
                            />
                        ) : sampleAudio.failed ? (
                            <span role="alert">音频加载失败 <Button size="sm" variant="link" onClick={sampleAudio.retry}>重试</Button></span>
                        ) : <span role="status">正在加载音频…</span>}
                        {!readOnly && <Button size="sm" variant="text" aria-label="移除参考音频" disabled={disabled} icon={<X size={15} />} onClick={clearSample} />}
                    </>
                ) : (
                    <button type="button" className="entity-drop" disabled={disabled} aria-label="上传音频"
                        onClick={() => audioInputRef.current?.click()}>
                        <AudioLines size={22} strokeWidth={1.6} />
                        <strong>{readOnly ? "暂无参考音频" : uploadingSample ? "正在上传…" : "点击上传或拖入音频"}</strong>
                    </button>
                )}
            </div>
            <div className="entity-audio-sources flex items-center gap-2">
                {existingSampleOptions.length > 0 && (
                    <Select
                        className="min-w-0 flex-1"
                        showSearch
                        disabled={disabled}
                        optionFilterProp="label"
                        placeholder={canvasAudioNodes.length ? "画布与素材库" : "从素材库选择"}
                        aria-label="从已有音频选择参考样本"
                        value={null}
                        options={existingSampleOptions.map(({ value, label }) => ({ value, label }))}
                        onChange={key => {
                            const picked = existingSampleOptions.find(item => item.value === key);
                            if (!picked) return;
                            pauseSampleAudio();
                            onChange({
                                ...value,
                                voiceName: (value.voiceKey && value.voiceName) || picked.title,
                                sampleResourceId: picked.resourceId,
                                sampleStorageKey: picked.storageKey,
                                sampleUrl: picked.url,
                            });
                        }}
                    />
                )}
                <Select
                    className="min-w-0 flex-1"
                    allowClear
                    showSearch
                    disabled={disabled}
                    optionFilterProp="label"
                    loading={profilesQuery.isLoading && catalogVoiceGroups.length === 0}
                    placeholder="选择预设音色"
                    aria-label="选择预设音色"
                    popupMatchSelectWidth={224}
                    value={selectedPresetValue ?? null}
                    options={presetSelectOptions}
                    onChange={handleSelectProfile}
                />
                {canPreviewSelectedVoice && (
                    <Button size="sm" variant="text" icon={isPlayingSelectedVoice ? <Square size={13} /> : <Play size={13} />} onClick={handleTogglePreview}>
                        {isPlayingSelectedVoice ? "停止" : "试听"}
                    </Button>
                )}
            </div>
            {profilesQuery.isError && (
                <div role="alert">自定义音色加载失败 <Button variant="link" onClick={() => void profilesQuery.refetch()}>重试</Button></div>
            )}
        </section>
    );
}
