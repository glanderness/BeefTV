import type { AppLocale, TranslationParams } from "../types";
import { authEn, authZh } from "./auth";
import { canvasEn, canvasZh } from "./canvas";
import { commonEn, commonZh } from "./common";
import { navEn, navZh } from "./nav";
import { settingsEn, settingsZh } from "./settings";
import { workspaceEn, workspaceZh } from "./workspace";

export const dictionaries = {
    "zh-CN": {
        ...commonZh,
        ...navZh,
        ...authZh,
        ...settingsZh,
        ...workspaceZh,
        ...canvasZh,
    },
    en: {
        ...commonEn,
        ...navEn,
        ...authEn,
        ...settingsEn,
        ...workspaceEn,
        ...canvasEn,
    },
} as const;

export type TranslationKey = keyof (typeof dictionaries)["zh-CN"];

export function interpolate(template: string, params?: TranslationParams): string {
    if (!params) return template;
    return template.replace(/\{(\w+)\}/gu, (match, token: string) => {
        const value = params[token];
        return value === undefined || value === null ? match : String(value);
    });
}

export function translate(locale: AppLocale, key: TranslationKey, params?: TranslationParams): string {
    const table = dictionaries[locale] ?? dictionaries["zh-CN"];
    const template = table[key] ?? dictionaries["zh-CN"][key] ?? key;
    return interpolate(template, params);
}
