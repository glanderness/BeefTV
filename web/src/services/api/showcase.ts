import { useQuery } from "@tanstack/react-query";
import { http } from "@/services/api/request";
import {
    CREATE_SHOWCASE_CASES,
    type CreateShowcaseCase,
    type ShowcaseAuthor,
    type ShowcaseCaseKind,
    type ShowcaseCategory,
    type ShowcaseMediaKind,
    type ShowcaseReplacementHint,
    type ShowcaseSource,
} from "@/pages/create/create-showcase-cases";

export type ShowcaseCatalogResponse = {
    source?: "server" | "offline" | string;
    revision?: string;
    categories?: string[];
    cases?: unknown[];
};

const VALID_CATEGORIES = new Set<Exclude<ShowcaseCategory, "全部">>([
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
        const slotKindRaw = typeof rec.slotMediaKind === "string" ? rec.slotMediaKind.trim() : "image";
        const slotMediaKind: ShowcaseMediaKind = slotKindRaw === "video" || slotKindRaw === "none" ? slotKindRaw : "image";
        const slug = typeof rec.slug === "string" && rec.slug.trim() ? rec.slug.trim() : id;
        const source: ShowcaseSource = rec.source === "community" ? "community" : "official";
        const kind: ShowcaseCaseKind = rec.kind === "canvas_template" ? "canvas_template" : "video_clone";
        const author = normalizeAuthor(rec.author);
        const templateBundleUrl = isSafeHttpsURL(rec.templateBundleUrl) ? rec.templateBundleUrl.trim() : undefined;

        normalized.push({
            id,
            slug,
            source,
            ...(author ? { author } : {}),
            kind,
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
            defaultImageModel: typeof rec.defaultImageModel === "string" && rec.defaultImageModel.trim() ? rec.defaultImageModel.trim() : "gpt-image-2.5",
            defaultVideoModel: typeof rec.defaultVideoModel === "string" && rec.defaultVideoModel.trim() ? rec.defaultVideoModel.trim() : "seedance-2.5",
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

export function resolveShowcaseCatalogWithFallback(response?: ShowcaseCatalogResponse | null): readonly CreateShowcaseCase[] {
    const serverCases = normalizeShowcaseCatalogCases(response?.cases);
    return serverCases.length > 0 ? serverCases : CREATE_SHOWCASE_CASES;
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
    return useQuery({
        queryKey: ["beeftv-showcase-catalog"],
        queryFn: ({ signal }) => fetchShowcaseCatalog(signal),
        initialData: CREATE_SHOWCASE_CASES,
        staleTime: 60_000,
        retry: false,
    });
}
