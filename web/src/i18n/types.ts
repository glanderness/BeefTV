export type AppLocale = "zh-CN" | "en";
export type LocalePreference = "auto" | AppLocale;

export type TranslationParams = Record<string, string | number | boolean | null | undefined>;
