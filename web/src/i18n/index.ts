export type { AppLocale, LocalePreference, TranslationParams } from "./types";
export type { TranslationKey } from "./dictionaries";
export {
    applyDocumentLocale,
    detectBrowserLocale,
    getActiveLocale,
    isEnglishLocale,
    l,
    normalizeAppLocale,
    normalizeLocalePreference,
    resolveEffectiveLocale,
    resolveSiteDefaultLocale,
    t,
    useI18n,
    useLocaleStore,
} from "./store";
