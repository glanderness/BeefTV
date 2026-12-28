import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@/i18n";
import { http } from "@/services/api/request";
import type { RemoteResource } from "@/services/api/resources";
import {
    CREATE_SHOWCASE_CASES,
    localizeShowcaseCase,
    type CreateShowcaseCase,
    type ShowcaseAuthor,
    type ShowcaseCaseKind,
    type ShowcaseCategory,
    type ShowcaseExecutionMode,
    type ShowcaseMediaKind,
    type ShowcaseReplacementHint,
    type ShowcaseSource,
    type ShowcaseStarterAsset,
} from "@/pages/create/create-showcase-cases";

export type ShowcaseCatalogResponse = {
    source?: "server" | "offline" | string;
    revision?: string;
    categories?: string[];
    cases?: unknown[];
};

const VALID_CATEGORIES = new Set<Exclude<ShowcaseCategory, "全部">>([
    "模型直出",
    "爆款复刻",
    "漫剧短剧",
    "电商带货",
    "口播剪辑",
]);

function isSafeMediaURL(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("/showcase/")) return true;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === "https:";
    } catch {
        return false;
    }
}

function isSafeHttpsURL(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    try {
        return new URL(trimmed).protocol === "https:";
    } catch {
        return false;
    }
}

function normalizeAuthor(raw: unknown): ShowcaseAuthor | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const rec = raw as Record<string, unknown>;
    const handle = typeof rec.handle === "string" ? rec.handle.trim() : "";
    const displayName = typeof rec.displayName === "string" ? rec.displayName.trim() : "";
    if (!handle && !displayName) return undefined;
    const avatarUrl = isSafeHttpsURL(rec.avatarUrl) ? rec.avatarUrl.trim() : undefined;
    return {
        handle: handle || displayName,
        displayName: displayName || handle,
        ...(avatarUrl ? { avatarUrl } : {}),
    };
}

function normalizeHints(raw: unknown): ShowcaseReplacementHint[] {
    if (!Array.isArray(raw)) return [];
    const out: ShowcaseReplacementHint[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        const label = typeof rec.label === "string" ? rec.label.trim() : "";
        const value = typeof rec.value === "string" ? rec.value.trim() : "";
        if (id && label && value) {
            out.push({ id, label, value });
        }
    }
    return out;
}

function normalizeStarterAssets(raw: unknown): ShowcaseStarterAsset[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: ShowcaseStarterAsset[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const kind = rec.kind === "video" || rec.kind === "audio" ? rec.kind : rec.kind === "image" ? "image" : null;
        const label = typeof rec.label === "string" ? rec.label.trim() : "";
        const url = isSafeMediaURL(rec.url) ? rec.url.trim() : "";
        const role = typeof rec.role === "string" && rec.role.trim() ? rec.role.trim() : undefined;
        if (kind && label && url) {
            out.push({ kind, label, url, ...(role ? { role } : {}) });
        }
    }
    return out.length > 0 ? out : undefined;
}

function normalizeSlotMediaKind(raw: unknown): ShowcaseMediaKind {
    if (raw === "video" || raw === "none" || raw === "audio" || raw === "image_or_audio") {
        return raw;
    }
    return "image";
}

function normalizeExecutionMode(raw: unknown): ShowcaseExecutionMode | undefined {
    if (raw === "prompt_direct" || raw === "reference_media" || raw === "video_clone" || raw === "multi_step") {
        return raw;
    }
    return undefined;
}

export function normalizeShowcaseCatalogCases(rawCases: unknown): CreateShowcaseCase[] {
    if (!Array.isArray(rawCases)) return [];
    const normalized: CreateShowcaseCase[] = [];
    for (const item of rawCases) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        const categoryRaw = typeof rec.category === "string" ? rec.category.trim() : "";
        const title = typeof rec.title === "string" ? rec.title.trim() : "";
        const previewVideoUrl = isSafeMediaURL(rec.previewVideoUrl) ? rec.previewVideoUrl.trim() : "";
        if (!id || !title || !previewVideoUrl || !VALID_CATEGORIES.has(categoryRaw as Exclude<ShowcaseCategory, "全部">)) {
            continue;
        }
        const posterUrl = isSafeMediaURL(rec.posterUrl) ? rec.posterUrl.trim() : "/showcase/viral-character-swap.webp";
        const aspectRaw = typeof rec.aspect === "string" ? rec.aspect.trim() : "9:16";
        const aspect: "9:16" | "16:9" | "1:1" = aspectRaw === "16:9" || aspectRaw === "1:1" ? aspectRaw : "9:16";
        const slotMediaKind = normalizeSlotMediaKind(typeof rec.slotMediaKind === "string" ? rec.slotMediaKind.trim() : "image");
        const mode = normalizeExecutionMode(typeof rec.mode === "string" ? rec.mode.trim() : undefined);
        const slug = typeof rec.slug === "string" && rec.slug.trim() ? rec.slug.trim() : id;
        const source: ShowcaseSource = rec.source === "community" ? "community" : "official";
        const kind: ShowcaseCaseKind = rec.kind === "canvas_template" ? "canvas_template" : "video_clone";
        const author = normalizeAuthor(rec.author);
        const templateBundleUrl = isSafeHttpsURL(rec.templateBundleUrl) ? rec.templateBundleUrl.trim() : undefined;
        const featuredModels = Array.isArray(rec.featuredModels)
            ? rec.featuredModels.filter((m): m is string => typeof m === "string" && Boolean(m.trim())).map((m) => m.trim())
            : undefined;
        const seedReferenceVideo = typeof rec.seedReferenceVideo === "boolean" ? rec.seedReferenceVideo : undefined;
        const hasAudio = typeof rec.hasAudio === "boolean" ? rec.hasAudio : undefined;
        const workflowSummary = typeof rec.workflowSummary === "string" && rec.workflowSummary.trim()
            ? rec.workflowSummary.trim()
            : undefined;
        const starterAssets = normalizeStarterAssets(rec.starterAssets);

        normalized.push({
            id,
            slug,
            source,
            ...(author ? { author } : {}),
            kind,
            ...(mode ? { mode } : {}),
            ...(templateBundleUrl ? { templateBundleUrl } : {}),
            category: categoryRaw as Exclude<ShowcaseCategory, "全部">,
            title,
            subtitle: typeof rec.subtitle === "string" ? rec.subtitle.trim() : "",
            badge: typeof rec.badge === "string" ? rec.badge.trim() : undefined,
            durationLabel: typeof rec.durationLabel === "string" && rec.durationLabel.trim() ? rec.durationLabel.trim() : "15s",
            aspect,
            coverVariant: (typeof rec.coverVariant === "string" && rec.coverVariant.trim()
                ? rec.coverVariant.trim()
                : "viral-swap") as CreateShowcaseCase["coverVariant"],
            posterUrl,
            previewVideoUrl,
            referenceVideoUrl: isSafeMediaURL(rec.referenceVideoUrl) ? rec.referenceVideoUrl.trim() : undefined,
            defaultImageModel: typeof rec.defaultImageModel === "string" && rec.defaultImageModel.trim() ? rec.defaultImageModel.trim() : "gpt-image-2.6",
            defaultVideoModel: typeof rec.defaultVideoModel === "string" && rec.defaultVideoModel.trim() ? rec.defaultVideoModel.trim() : "minimax-h3-beeftv",
            ...(featuredModels?.length ? { featuredModels } : {}),
            ...(seedReferenceVideo !== undefined ? { seedReferenceVideo } : {}),
            ...(hasAudio !== undefined ? { hasAudio } : {}),
            ...(workflowSummary ? { workflowSummary } : {}),
            ...(starterAssets ? { starterAssets } : {}),
            skillId: typeof rec.skillId === "string" ? rec.skillId.trim() : "",
            slotPlaceholder: typeof rec.slotPlaceholder === "string" && rec.slotPlaceholder.trim() ? rec.slotPlaceholder.trim() : "【替换为你的主体或要求】",
            slotMediaKind,
            slotLabel: typeof rec.slotLabel === "string" ? rec.slotLabel.trim() : undefined,
            promptTemplate: typeof rec.promptTemplate === "string" ? rec.promptTemplate.trim() : "",
            replacementHints: normalizeHints(rec.replacementHints),
        });
    }
    return normalized;
}

const BUILTIN_TEMPLATE_BUNDLE_BY_ID = new Map(
    CREATE_SHOWCASE_CASES
        .filter((item): item is CreateShowcaseCase & { templateBundleUrl: string } => Boolean(item.templateBundleUrl))
        .map((item) => [item.id, item.templateBundleUrl] as const),
);

export function resolveShowcaseCatalogWithFallback(response?: ShowcaseCatalogResponse | null): readonly CreateShowcaseCase[] {
    const serverCases = normalizeShowcaseCatalogCases(response?.cases);
    if (serverCases.length === 0) return CREATE_SHOWCASE_CASES;
    return serverCases.map((item) => {
        if (item.templateBundleUrl) return item;
        const fallbackBundleUrl = BUILTIN_TEMPLATE_BUNDLE_BY_ID.get(item.id);
        return fallbackBundleUrl ? { ...item, templateBundleUrl: fallbackBundleUrl } : item;
    });
}

export async function fetchShowcaseCatalog(signal?: AbortSignal, refresh = false): Promise<readonly CreateShowcaseCase[]> {
    try {
        const res = await http.get<ShowcaseCatalogResponse>(
            refresh ? "/beeftv/showcase?refresh=1" : "/beeftv/showcase",
            { signal },
        );
        return resolveShowcaseCatalogWithFallback(res);
    } catch {
        return CREATE_SHOWCASE_CASES;
    }
}

export function useShowcaseCatalog() {
    const { isEn } = useI18n();
    const query = useQuery({
        queryKey: ["beeftv-showcase-catalog"],
        queryFn: ({ signal }) => fetchShowcaseCatalog(signal),
        initialData: CREATE_SHOWCASE_CASES,
        staleTime: 60_000,
        retry: false,
    });
    const localizedData = useMemo(
        () => (query.data ?? CREATE_SHOWCASE_CASES).map((item) => localizeShowcaseCase(item, isEn)),
        [isEn, query.data],
    );
    return {
        ...query,
        data: localizedData,
    };
}

export async function importShowcaseMediaResource(
    url: string,
    kind: "image" | "video" | "audio" | "file",
    meta?: { idempotencyKey?: string },
): Promise<RemoteResource> {
    const cleanKind = kind === "video" || kind === "audio" ? kind : "image";
    const key = meta?.idempotencyKey?.trim();
    const data = await http.post<{ resource: RemoteResource }>(
        "/beeftv/showcase/import-media",
        { url, kind: cleanKind },
        key ? { headers: { "X-Idempotency-Key": key } } : undefined,
    );
    return data.resource;
}

export async function fetchShowcaseTemplateBundle(
    url: string,
    signal?: AbortSignal,
): Promise<Blob> {
    const cleanUrl = url.trim();
    if (!isSafeHttpsURL(cleanUrl)) {
        throw new Error("同款画布链接无效");
    }
    const response = await http.raw<Blob>({
        method: "POST",
        url: "/beeftv/showcase/fetch-bundle",
        data: { url: cleanUrl },
        responseType: "blob",
        timeout: 120_000,
        signal,
    });
    const blob = response.data;
    if (!(blob instanceof Blob) || blob.size < 4) {
        throw new Error("同款画布包内容为空，请稍后重试");
    }
    return blob;
}
