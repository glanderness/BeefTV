import assert from "node:assert/strict";
import test from "node:test";

import { boundDiagnosticsForFeedback } from "@/components/account-settings/web-diagnostics-pane";
import { formatLibraryTime } from "@/components/canvas/library-card-shell";
import { formatDisplayAppVersion } from "@/components/layout/app-changelog-modal";
import { useLocaleStore } from "@/i18n";
import { entityCategoryLabel, entityCategoryShortLabel } from "@/lib/entity-card";
import { knownOfficialModelDisplayName } from "@/lib/model-display-name";
import { releaseUnsupportedReasons, skillMatchesWebEnvironment } from "@/pages/skills/market-copy";
import { skillSummary } from "@/pages/skills/skill-presentation";

test.afterEach(() => {
    useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
});

test("formatDisplayAppVersion strips commit hash suffix on Web only", () => {
    assert.equal(formatDisplayAppVersion("v3.1.0-d11e202", true), "v3.1.0");
    assert.equal(formatDisplayAppVersion("3.1.0-99210c96b", true), "v3.1.0");
    assert.equal(formatDisplayAppVersion("v3.1.0-d11e202", false), "v3.1.0-d11e202");
    assert.equal(formatDisplayAppVersion("v3.1.0", true), "v3.1.0");
    assert.equal(formatDisplayAppVersion("v3.1.0-beta.1", true), "v3.1.0-beta.1");
});

test("formatLibraryTime formats EN and ZH relative times cleanly", () => {
    const now = new Date("2027-01-01T14:30:00");
    const justNow = new Date("2027-01-01T14:29:40");
    const minsAgo = new Date("2027-01-01T14:15:00");
    const earlierToday = new Date("2027-01-01T09:05:00");
    const yesterday = new Date("2026-12-31T18:20:00");
    const older = new Date("2026-11-05T10:00:00");

    assert.equal(formatLibraryTime(justNow, now, "en"), "Edited just now");
    assert.equal(formatLibraryTime(minsAgo, now, "en"), "15m ago");
    assert.equal(formatLibraryTime(earlierToday, now, "en"), "Today 09:05");
    assert.equal(formatLibraryTime(yesterday, now, "en"), "Yesterday 18:20");
    assert.ok(formatLibraryTime(older, now, "en").includes("2026"));
    assert.ok(!formatLibraryTime(older, now, "en").includes("年"));

    assert.equal(formatLibraryTime(justNow, now, "zh-CN"), "刚刚编辑");
    assert.equal(formatLibraryTime(minsAgo, now, "zh-CN"), "15 分钟前");
    assert.equal(formatLibraryTime(earlierToday, now, "zh-CN"), "今天 09:05");
    assert.equal(formatLibraryTime(yesterday, now, "zh-CN"), "昨天 18:20");
    assert.equal(formatLibraryTime(older, now, "zh-CN"), "2026年11月5日");
});

test("coze-2-2-turbo-261215 resolves to friendly display name", () => {
    assert.equal(knownOfficialModelDisplayName("coze-2-2-turbo-261215"), "Coze 2.2 Turbo");
    assert.equal(knownOfficialModelDisplayName("coze-2-2-turbo"), "Coze 2.2 Turbo");
});

test("entityCategoryLabel respects active locale", () => {
    useLocaleStore.setState({ locale: "en", preference: "en" });
    assert.equal(entityCategoryLabel("character"), "Character");
    assert.equal(entityCategoryLabel("environment"), "Environment");
    assert.equal(entityCategoryLabel("prop"), "Prop");
    assert.equal(entityCategoryShortLabel("environment"), "Scene");

    useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
    assert.equal(entityCategoryLabel("character"), "角色卡");
    assert.equal(entityCategoryLabel("environment"), "场景卡");
    assert.equal(entityCategoryLabel("prop"), "道具卡");
});

test("skillSummary returns localized builtin summary", () => {
    useLocaleStore.setState({ locale: "en", preference: "en" });
    assert.ok(skillSummary("fallback", "beeftv-h3-prompt").includes("MiniMax H3"));
    assert.ok(!/[\u4e00-\u9fff]/.test(skillSummary("fallback", "beeftv-h3-prompt")));
    useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
    assert.ok(/[\u4e00-\u9fff]/.test(skillSummary("fallback", "beeftv-h3-prompt")));
});

test("skillMatchesWebEnvironment filters desktop-only and locale-mismatched skills", () => {
    assert.equal(skillMatchesWebEnvironment({ requirements: ["beeftv.canvas"] }, true, "en"), true);
    assert.equal(skillMatchesWebEnvironment({ requirements: ["desktop.byok"] }, true, "en"), false);
    assert.equal(skillMatchesWebEnvironment({ requirements: ["desktop.mcp"] }, true, "zh-CN"), false);
    assert.equal(skillMatchesWebEnvironment({ requirements: ["desktop.local_control"] }, true, "en"), false);
    assert.equal(skillMatchesWebEnvironment({ requirements: ["desktop.byok"] }, false, "en"), true);

    assert.equal(skillMatchesWebEnvironment({ locales: ["zh-CN"] }, true, "en"), false);
    assert.equal(skillMatchesWebEnvironment({ locales: ["zh-CN"] }, true, "zh-CN"), true);
    assert.equal(skillMatchesWebEnvironment({ locales: ["zh-CN"] }, false, "en"), true);

    useLocaleStore.setState({ locale: "en", preference: "en" });
    const reasons = releaseUnsupportedReasons({ requirements: ["desktop.byok"] }, undefined, true);
    assert.ok(reasons.some((r) => r.includes("desktop-only")));
});

test("boundDiagnosticsForFeedback caps serialized payload under 48 KB", () => {
    const bigEvents = Array.from({ length: 120 }, (_, i) => ({
        id: `ev-${i}`,
        msg: "x".repeat(900),
    }));
    const result = boundDiagnosticsForFeedback(
        { profile: "web", exportedAt: "2027-01-01T00:00:00Z", runtime: {}, checks: [{ id: "c1", status: "ok" }], clientEvents: bigEvents },
        48_000,
    );
    const bytes = new TextEncoder().encode(JSON.stringify(result)).length;
    assert.ok(bytes <= 48_000);
    assert.ok(Array.isArray(result.clientEvents));
    assert.ok((result.clientEvents as unknown[]).length < 120);
    assert.equal(result.clientEventsTruncated, true);
});
