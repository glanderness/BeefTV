import { afterEach, describe, expect, test } from "bun:test";

import {
    l,
    normalizeAppLocale,
    normalizeLocalePreference,
    resolveEffectiveLocale,
    resolveSiteDefaultLocale,
    t,
    useLocaleStore,
} from "../src/i18n";
import { dictionaries } from "../src/i18n/dictionaries";
import {
    isGlobalDomainHost,
    officialBillingUrl,
    officialCloudSpaceUrl,
    officialDocsUrl,
    officialDownloadUrl,
    officialHelpVideosUrl,
    officialMembershipUrl,
    officialRegisterUrl,
    officialResetPasswordUrl,
    officialTeamUrl,
    officialTopupUrl,
    resolveOfficialSiteOrigin,
} from "../src/lib/official-site-urls";

afterEach(() => {
    useLocaleStore.getState().setPreference("zh-CN");
});

describe("i18n locale normalization and resolution", () => {
    test("normalizes Chinese and English tags", () => {
        expect(normalizeAppLocale("en")).toBe("en");
        expect(normalizeAppLocale("en-US")).toBe("en");
        expect(normalizeAppLocale("EN-gb")).toBe("en");
        expect(normalizeAppLocale("zh")).toBe("zh-CN");
        expect(normalizeAppLocale("zh-CN")).toBe("zh-CN");
        expect(normalizeAppLocale("zh-TW")).toBe("zh-CN");
        expect(normalizeAppLocale("fr-FR")).toBeNull();
        expect(normalizeAppLocale("")).toBeNull();
        expect(normalizeLocalePreference("auto")).toBe("auto");
        expect(normalizeLocalePreference("en-US")).toBe("en");
        expect(normalizeLocalePreference("invalid")).toBe("auto");
    });

    test("resolves beeftv.ai domains to English by default and preserves zh-CN elsewhere when unset", () => {
        expect(resolveSiteDefaultLocale("beeftv.ai")).toBe("en");
        expect(resolveSiteDefaultLocale("studio.beeftv.ai")).toBe("en");
        expect(resolveSiteDefaultLocale("beeftv.cn")).toBeNull();
        expect(resolveEffectiveLocale(null, "beeftv.ai")).toBe("en");
        expect(resolveEffectiveLocale("auto", "beeftv.ai")).toBe("en");
        expect(resolveEffectiveLocale("zh-CN", "beeftv.ai")).toBe("zh-CN");
        expect(resolveEffectiveLocale("en", "beeftv.cn")).toBe("en");
        expect(resolveEffectiveLocale(null, "beeftv.cn")).toBe("zh-CN");
        expect(resolveEffectiveLocale("auto", "beeftv.cn")).toBe("zh-CN");
    });

    test("translates keys and interpolates parameters in both locales", () => {
        expect(t("nav.create", undefined, "zh-CN")).toBe("开始创作");
        expect(t("nav.create", undefined, "en")).toBe("Create");
        expect(t("canvas.voice.clickHangup", { phase: "Listening" }, "en")).toBe("Listening (Click to end)");
        expect(l("中文", "English", "zh-CN")).toBe("中文");
        expect(l("中文", "English", "en")).toBe("English");

        useLocaleStore.getState().setPreference("en");
        expect(t("nav.settings")).toBe("Settings");
        expect(l("新建画布", "New Canvas")).toBe("New Canvas");
    });

    test("keeps zh-CN and en dictionaries in exact key parity", () => {
        const zhKeys = Object.keys(dictionaries["zh-CN"]).sort();
        const enKeys = Object.keys(dictionaries.en).sort();
        expect(enKeys).toEqual(zhKeys);
        for (const key of enKeys) {
            expect(dictionaries.en[key as keyof typeof dictionaries.en].trim().length).toBeGreaterThan(0);
        }
    });
});

describe("official-site-urls dynamic origin routing", () => {
    test("recognizes global beeftv.ai hosts", () => {
        expect(isGlobalDomainHost("beeftv.ai")).toBe(true);
        expect(isGlobalDomainHost("studio.beeftv.ai")).toBe(true);
        expect(isGlobalDomainHost("beeftv.ai.")).toBe(true);
        expect(isGlobalDomainHost("beeftv.cn")).toBe(false);
        expect(isGlobalDomainHost("notbeeftv.ai")).toBe(false);
    });

    test("derives official console and help URLs from origin", () => {
        expect(resolveOfficialSiteOrigin()).toBe("https://beeftv.cn");
        expect(resolveOfficialSiteOrigin("https://beeftv.app")).toBe("https://beeftv.cn");
        expect(resolveOfficialSiteOrigin("https://beeftv.ai")).toBe("https://beeftv.ai");
        expect(resolveOfficialSiteOrigin("https://studio.beeftv.ai")).toBe("https://beeftv.ai");
        expect(resolveOfficialSiteOrigin("https://biz.beeftv.cn")).toBe("https://biz.beeftv.cn");

        expect(officialTopupUrl("https://beeftv.ai")).toBe("https://beeftv.ai/console/topup");
        expect(officialBillingUrl("https://beeftv.ai")).toBe("https://beeftv.ai/console/billing");
        expect(officialMembershipUrl("https://beeftv.ai")).toBe("https://beeftv.ai/console/membership");
        expect(officialCloudSpaceUrl("https://beeftv.ai")).toBe("https://beeftv.ai/console/cloud-space");
        expect(officialTeamUrl("https://beeftv.ai")).toBe("https://beeftv.ai/console/team");
        expect(officialRegisterUrl("https://beeftv.ai")).toBe("https://beeftv.ai/register");
        expect(officialResetPasswordUrl("https://beeftv.ai")).toBe("https://beeftv.ai/reset");
        expect(officialDownloadUrl("https://beeftv.ai")).toBe("https://beeftv.ai/#download");
        expect(officialDocsUrl("https://beeftv.ai")).toBe("https://github.com/glanderness/BeefTV#readme");
        expect(officialDocsUrl("https://beeftv.cn")).toBe("https://docs.beeftv.cn/");
        expect(officialHelpVideosUrl("https://beeftv.ai")).toBe("https://beeftv.ai/#agent");
        expect(officialHelpVideosUrl("https://beeftv.cn")).toBe("https://beeftv.cn/help/videos/");
    });
});
