import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SkillTile, type Card } from "../src/pages/extensions/skill-tile";
import { builtinMarketStatusLabel, localSkillStatusLabel, marketSkillStatusLabel } from "../src/pages/skills/skill-card-status";

test("local skill status distinguishes origin, plugin/fork ownership, and enabled state", () => {
    expect(localSkillStatusLabel({ sourceType: "builtin", isOwner: false, isAdded: true })).toEqual({ label: "官方 · 已启用", tone: "active" });
    expect(localSkillStatusLabel({ sourceType: "builtin", isOwner: false, isAdded: false })).toEqual({ label: "官方 · 未启用", tone: "muted" });
    expect(localSkillStatusLabel({ sourceType: "builtin", isOwner: true, isAdded: true })).toEqual({ label: "我的 · 已启用", tone: "active" });
    expect(localSkillStatusLabel({ sourceType: "market", isOwner: false, isAdded: true })).toEqual({ label: "市场 · 已启用", tone: "active" });
    expect(localSkillStatusLabel({ sourceType: "market", isOwner: false, isAdded: false })).toEqual({ label: "市场 · 未启用", tone: "muted" });
    expect(localSkillStatusLabel({ sourceType: "plugin", isOwner: false, isAdded: true })).toEqual({ label: "插件 · 已启用", tone: "active" });
    expect(localSkillStatusLabel({ sourceType: "markdown", isOwner: true, isAdded: false })).toEqual({ label: "我的 · 未启用", tone: "muted" });
});

test("market skill status highlights installed, disabled, and update-available skills without altering scene", () => {
    const installed = [
        { sourceType: "market", sourceRef: "s1", sourceCommit: "r1", isAdded: true },
        { sourceType: "market", sourceRef: "s2", sourceCommit: "r2", isAdded: false },
    ];
    expect(marketSkillStatusLabel({ skillId: "s1", releaseId: "r1" }, installed)).toEqual({
        label: "已安装 · 已启用",
        tone: "active",
    });
    expect(marketSkillStatusLabel({ skillId: "s1", releaseId: "r2" }, installed)).toEqual({
        label: "已安装 · 已启用 · 可更新",
        tone: "update",
    });
    expect(marketSkillStatusLabel({ skillId: "s2", releaseId: "r2" }, installed)).toEqual({
        label: "已安装 · 未启用",
        tone: "muted",
    });
    expect(marketSkillStatusLabel({ skillId: "s3", releaseId: "r3" }, installed)).toBeUndefined();
});

test("builtin market status distinguishes enabled and disabled without duplicating scene", () => {
    expect(builtinMarketStatusLabel({ isAdded: true })).toEqual({
        label: "官方 · 已启用",
        tone: "active",
    });
    expect(builtinMarketStatusLabel({ isAdded: false })).toEqual({
        label: "官方 · 未启用",
        tone: "muted",
    });
});

test("SkillTile keeps name area clean and renders status tag in the right corner", () => {
    const card: Card = {
        id: "sk1",
        name: "短剧分镜",
        scene: "分镜与提示词",
        statusLabel: "市场 · 未启用",
        statusTone: "muted",
        author: "BeefTV",
        description: "desc",
        kind: "Skill",
        open: () => {},
    };
    const html = renderToStaticMarkup(createElement(SkillTile, { card, busy: false }));
    expect(html).toContain('data-status-tone="muted"');
    expect(html).toContain('<h3><button type="button" title="短剧分镜">短剧分镜</button></h3>');
    expect(html).toContain('<p class="sk-desc" title="desc">desc</p>');
    expect(html).not.toContain("@BeefTV");
    expect(html).not.toContain("含脚本");
    expect(html).toContain('<span class="sk-tag" data-tone="muted">市场 · 未启用</span>');

    const emptyDescHtml = renderToStaticMarkup(createElement(SkillTile, { card: { ...card, description: "" }, busy: false }));
    expect(emptyDescHtml).toContain('<div class="sk-copy"><h3><button type="button" title="短剧分镜">短剧分镜</button></h3><span class="sk-tag" data-tone="muted">市场 · 未启用</span></div>');
    expect(emptyDescHtml).not.toContain("sk-desc");
});
