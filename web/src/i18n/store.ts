import { useCallback } from "react";
import { create } from "zustand";

import { isGlobalDomainHost } from "@/lib/official-site-urls";
import { translate, type TranslationKey } from "./dictionaries";
import type { AppLocale, LocalePreference, TranslationParams } from "./types";

const LOCALE_STORAGE_KEY = "beeftv.locale";

export function normalizeAppLocale(raw: unknown): AppLocale | null {
    if (typeof raw !== "string") return null;
    const lower = raw.trim().toLowerCase();
    if (!lower) return null;
    if (lower === "en" || lower.startsWith("en-")) return "en";
    if (lower === "zh" || lower.startsWith("zh-")) return "zh-CN";
    return null;
}

export function normalizeLocalePreference(raw: unknown): LocalePreference {
    if (raw === "auto") return "auto";
    return normalizeAppLocale(raw) ?? "auto";
}

declare const __BEEFTV_DEFAULT_LOCALE__: string | undefined;

export function resolveSiteDefaultLocale(hostname?: string | null): AppLocale | null {
    const buildLocale = typeof __BEEFTV_DEFAULT_LOCALE__ !== "undefined" ? __BEEFTV_DEFAULT_LOCALE__ : undefined;
    const envLocale = normalizeAppLocale(buildLocale);
    if (envLocale) return envLocale;
    const host = hostname ?? (typeof window !== "undefined" ? window.location?.hostname ?? "" : "");
    if (isGlobalDomainHost(host)) return "en";
    return null;
}

export function detectBrowserLocale(): AppLocale {
    if (typeof navigator === "undefined") return "zh-CN";
    const candidates = Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language];
    for (const candidate of candidates) {
        const normalized = normalizeAppLocale(candidate);
        if (normalized) return normalized;
        if (typeof candidate === "string" && candidate.trim().length > 0) {
            // Non-Chinese browser languages default to English for international users.
            return "en";
        }
    }
    return "zh-CN";
}

function readUrlLocaleOverride(): AppLocale | null {
    if (typeof window === "undefined" || !window.location?.search) return null;
    try {
        const param = new URLSearchParams(window.location.search).get("lang");
        return normalizeAppLocale(param);
    } catch {
        return null;
    }
}

function readStoredPreference(): LocalePreference | null {
    if (typeof window === "undefined" || !window.localStorage) return null;
    try {
        const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
        if (!raw) return null;
        return normalizeLocalePreference(raw);
    } catch {
        return null;
    }
}

function writeStoredPreference(preference: LocalePreference): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, preference);
    } catch {
        // Ignore storage errors in restricted contexts.
    }
}

export function resolveEffectiveLocale(
    preference: LocalePreference | null,
    hostname?: string | null,
    options?: { respectUrlOverride?: boolean },
): AppLocale {
    if (options?.respectUrlOverride !== false) {
        const urlOverride = readUrlLocaleOverride();
        if (urlOverride) return urlOverride;
    }
    if (preference === "en" || preference === "zh-CN") return preference;
    const siteDefault = resolveSiteDefaultLocale(hostname);
    if (siteDefault) return siteDefault;
    // Explicit "auto" preference follows browser/OS language; unset preference
    // preserves the default Chinese experience on non-global hosts and local desktop builds.
    if (preference === "auto") {
        if (typeof window === "undefined" || !window.location?.hostname) return "zh-CN";
        return detectBrowserLocale();
    }
    return "zh-CN";
}

function clearUrlLocaleOverride(): void {
    if (typeof window === "undefined" || !window.location?.search || !window.history?.replaceState) return;
    try {
        const url = new URL(window.location.href);
        if (!url.searchParams.has("lang")) return;
        url.searchParams.delete("lang");
        const nextUrl = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(window.history.state, "", nextUrl);
    } catch {
        // Ignore history restrictions in embedded/sandboxed contexts.
    }
}

const DOCUMENT_DESCRIPTIONS: Record<AppLocale, string> = {
    en: "AI filmmaking & short-drama creation workspace",
    "zh-CN": "AI 影视与短剧创作工作台",
};

export function applyDocumentLocale(locale: AppLocale): void {
    if (typeof document === "undefined") return;
    document.documentElement.lang = locale;
    document.documentElement.dataset.locale = locale;
    const desc = document.querySelector?.('meta[name="description"]');
    if (desc) {
        desc.setAttribute("content", DOCUMENT_DESCRIPTIONS[locale]);
    }
}

type LocaleStore = {
    preference: LocalePreference;
    locale: AppLocale;
    setPreference: (preference: LocalePreference) => void;
    hydratePreference: (preference: LocalePreference) => void;
    refreshAutoLocale: () => void;
};

const storedPreference = readStoredPreference();
const initialLocale = resolveEffectiveLocale(storedPreference);
const initialPreference: LocalePreference = storedPreference ?? initialLocale;
applyDocumentLocale(initialLocale);

export const useLocaleStore = create<LocaleStore>()((set, get) => ({
    preference: initialPreference,
    locale: initialLocale,
    setPreference: (next) => {
        const normalized = normalizeLocalePreference(next);
        writeStoredPreference(normalized);
        clearUrlLocaleOverride();
        const resolved = resolveEffectiveLocale(normalized, undefined, { respectUrlOverride: false });
        applyDocumentLocale(resolved);
        set({ preference: normalized, locale: resolved });
    },
    hydratePreference: (next) => {
        const normalized = normalizeLocalePreference(next);
        writeStoredPreference(normalized);
        const resolved = resolveEffectiveLocale(normalized, undefined, { respectUrlOverride: true });
        applyDocumentLocale(resolved);
        set({ preference: normalized, locale: resolved });
    },
    refreshAutoLocale: () => {
        const currentStored = readStoredPreference();
        const resolved = resolveEffectiveLocale(currentStored ?? get().preference);
        if (resolved !== get().locale) {
            applyDocumentLocale(resolved);
            set({ locale: resolved });
        }
    },
}));

export function getActiveLocale(): AppLocale {
    return useLocaleStore.getState().locale;
}

export function isEnglishLocale(locale: AppLocale = getActiveLocale()): boolean {
    return locale === "en";
}

export function t(key: TranslationKey, params?: TranslationParams, locale?: AppLocale): string {
    return translate(locale ?? getActiveLocale(), key, params);
}

/** Inline bilingual picker for module-scoped domain text and structured copy. */
export function l<T = string>(zh: T, en: T, locale?: AppLocale): T {
    return (locale ?? getActiveLocale()) === "en" ? en : zh;
}

export function useI18n() {
    const locale = useLocaleStore((state) => state.locale);
    const preference = useLocaleStore((state) => state.preference);
    const setPreference = useLocaleStore((state) => state.setPreference);
    const isEn = locale === "en";
    const translateBound = useCallback(
        (key: TranslationKey, params?: TranslationParams) => translate(locale, key, params),
        [locale],
    );
    const pickBound = useCallback(
        <T = string>(zh: T, en: T): T => (isEn ? en : zh),
        [isEn],
    );
    return {
        locale,
        preference,
        isEn,
        setPreference,
        t: translateBound,
        l: pickBound,
    };
}
