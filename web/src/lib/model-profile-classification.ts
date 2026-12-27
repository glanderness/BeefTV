import { isDedicatedMediaToolCapability, type MediaCapabilities } from "@/lib/media-capabilities";
import type { VideoPrevisCapability } from "@/lib/model-capabilities-previs";

export type ModelProductCategory = "text" | "image" | "video" | "audio" | "3d-model" | "3d-previs" | "tool" | "transcription";
export type ModelSettingsGroup = "text" | "image" | "video" | "audio" | "3d" | "tool";

export type ClassifiableModelProfile = {
    capability?: string;
    supportedEndpointTypes?: string[];
    mediaCapabilities?: MediaCapabilities;
    capabilityConfig?: {
        video?: {
            previs?: VideoPrevisCapability;
        };
    };
};

export type ModelProfileClassification = {
    category: ModelProductCategory | null;
    settingsGroup: ModelSettingsGroup | null;
    specialBadgeLabel: string;
    preserveEmptyCapability: boolean;
    excludedFromGeneralPickers: boolean;
    skipProtocolValidation: boolean;
};

const EMPTY_CLASSIFICATION: ModelProfileClassification = {
    category: null,
    settingsGroup: null,
    specialBadgeLabel: "",
    preserveEmptyCapability: false,
    excludedFromGeneralPickers: false,
    skipProtocolValidation: false,
};

export function isTranscriptionOnlyEndpointTypes(endpoints?: string[]): boolean {
    return Boolean(
        endpoints?.some((ep) => {
            const normalized = ep.trim().toLowerCase();
            return normalized === "audio.transcriptions" || normalized === "audio-transcriptions" || normalized === "transcriptions";
        }),
    );
}

export function is3DOnlyEndpointTypes(endpoints?: string[]): boolean {
    const normalized = (endpoints || []).map((value) => value.trim().toLowerCase()).filter(Boolean);
    return normalized.length > 0 && normalized.every((ep) => ep === "3d" || ep === "tokenhub-3d" || ep === "3d-generation" || ep === "model-3d");
}

export function is3DPrevisProfile(profile?: Pick<ClassifiableModelProfile, "capability" | "capabilityConfig"> | null): boolean {
    return Boolean(profile && !profile.capability && profile.capabilityConfig?.video?.previs);
}

/**
 * 模型产品分类的唯一真相源：统一驱动设置页分组与徽标、普通选择器过滤、
 * 配置归一化保空（防止协议反写覆盖）以及协议校验豁免。
 */
export function classifyModelProfile(profile?: ClassifiableModelProfile | null): ModelProfileClassification {
    if (!profile) return EMPTY_CLASSIFICATION;
    if (is3DPrevisProfile(profile)) {
        return {
            category: "3d-previs",
            settingsGroup: "3d",
            specialBadgeLabel: "3D 白模预演",
            preserveEmptyCapability: true,
            excludedFromGeneralPickers: true,
            skipProtocolValidation: true,
        };
    }
    if (is3DOnlyEndpointTypes(profile.supportedEndpointTypes)) {
        return {
            category: "3d-model",
            settingsGroup: "3d",
            specialBadgeLabel: "3D 模型",
            preserveEmptyCapability: true,
            excludedFromGeneralPickers: true,
            skipProtocolValidation: true,
        };
    }
    if (!profile.capability && isDedicatedMediaToolCapability(profile.mediaCapabilities)) {
        return {
            category: "tool",
            settingsGroup: "tool",
            specialBadgeLabel: "",
            preserveEmptyCapability: true,
            excludedFromGeneralPickers: true,
            skipProtocolValidation: true,
        };
    }
    if (!profile.capability && isTranscriptionOnlyEndpointTypes(profile.supportedEndpointTypes)) {
        return {
            category: "transcription",
            settingsGroup: "audio",
            specialBadgeLabel: "",
            preserveEmptyCapability: true,
            excludedFromGeneralPickers: true,
            skipProtocolValidation: true,
        };
    }
    const capability = profile.capability;
    if (capability === "text" || capability === "image" || capability === "video" || capability === "audio") {
        return {
            category: capability,
            settingsGroup: capability,
            specialBadgeLabel: "",
            preserveEmptyCapability: false,
            excludedFromGeneralPickers: false,
            skipProtocolValidation: false,
        };
    }
    return EMPTY_CLASSIFICATION;
}
