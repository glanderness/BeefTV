import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { ExtensionActions, ExtensionNavigation } from "@/pages/extensions/extension-header";
import { Catalog, MarketCatalog, SkillLibraryNav, SkillViews } from "@/pages/extensions/discovery";
import { Media } from "@/pages/extensions/skill-tile";
import { marketBuiltins } from "@/pages/extensions/discovery-data";
import { matchesPlugin, PluginArt } from "@/pages/extensions/plugin-cards";
import { useUserStore } from "@/stores/use-user-store";

const item = {
    id: "comfy", name: "ComfyUI", category: "生成服务", keywords: ["本机算力"],
    author: "BeefTV", packageName: "beeftv-plugin-comfyui", description: "在画布中使用工作流", version: "1",
};

test("plugin search covers package, author, keywords and usage", () => {
    for (const term of ["COMFY", " beeftv-plugin ", "beeftv", "生成", "工作流", "算力"]) {
        expect(matchesPlugin(item, term)).toBeTrue();
    }
    expect(matchesPlugin(item, "Eagle")).toBeFalse();
});

test("the two markets use the same featured and compact cards", () => {
    for (const noun of ["插件", "技能"] as const) {
        const entry = { ...item, kind: noun, scene: item.category, artwork: <PluginArt id={item.id} />, open() {}, save() {} };
        const extra = { ...entry, id: "extra-1", name: "更多条目" };
        const html = renderToStaticMarkup(<MarketCatalog noun={noun} hot={[entry]} cards={[entry, extra]} busy={false} status={null}
            categories={["全部", item.category]} category="全部" onCategory={() => {}} query="" search={() => {}} />);
        expect(html).toContain("热门推荐");
        expect(html).toContain("更多" + noun);
        expect(html.match(/class="extension-pill"/g)).toHaveLength(2);
        expect(html).toContain('aria-pressed="true"><svg');
        expect(html).toContain('aria-pressed="false"><svg');
        expect(html).toContain("搜索" + noun);
        expect(html.match(/aria-label="收藏"/g)).toHaveLength(2);
        expect(html).toContain("sk-feature");
        expect(html).toContain("sk-compact");
        expect(html).toContain("sk-desc");
    }
});

test("market toolbars omit manual refresh and keep creation, import and plugin actions", () => {
    const noop = () => {};
    const skills = renderToStaticMarkup(<ExtensionActions noun="技能" primary={noop} onImport={noop} showTooltips />);
    expect(skills).toContain("新建技能");
    expect(skills).toContain("导入技能包");
    expect(skills).not.toContain("刷新技能");
    expect(skills).not.toContain("技能编写指南");
    const plugins = renderToStaticMarkup(<ExtensionActions noun="插件" guide={noop} primary={noop} showTooltips />);
    expect(plugins).toContain("插件开发指南");
    expect(plugins).toContain("安装插件");
    expect(plugins).not.toContain("刷新插件");
});

test("plugin discovery and management follow the same workspace feature gate", () => {
    const { pluginCenterEnabled } = useUserStore.getInitialState().features;
    const html = renderToStaticMarkup(<MemoryRouter>
        <ExtensionNavigation section="mine" />
        <SkillLibraryNav view="mine" change={() => {}} />
    </MemoryRouter>);
    expect(html).toContain("技能市场");
    expect(html).toContain(">收藏<");
    expect(html.includes("插件市场")).toBe(pluginCenterEnabled);
    expect(html.includes(">插件<")).toBe(pluginCenterEnabled);
});

test("skill management stays under My Skills and retains the active subview", () => {
    const html = renderToStaticMarkup(<>
        <SkillLibraryNav view="publish" change={() => {}} />
        <SkillViews view="publish" change={() => {}} />
    </>);
    const skills = html.split("</button>").find(button => button.includes(">技能<"));
    expect(skills).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="技能管理"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("已安装");
    expect(html).not.toContain("编辑草稿");
});

test("library views reuse compact market tiles without dropping management or favorites", () => {
    for (const view of ["saved", "mine", "drafts"]) {
        const entry = { ...item, kind: "Skill", scene: "工作流", open() {},
            save: view === "drafts" ? undefined : () => {}, favorite: true, menu: <button>{view === "drafts" ? "删除草稿" : "管理技能"}</button> };
        const html = renderToStaticMarkup(<MemoryRouter>
            <Catalog mine view={view} change={() => {}} cards={[entry]} hot={[]} query="" search={() => {}}
                busy={false} status={null} pagination={null} create={() => {}} />
        </MemoryRouter>);
        expect(html).toContain("sk-grid-compact");
        expect(html).toContain("sk-card sk-compact");
        expect(html).toContain(view === "drafts" ? "删除草稿" : "管理技能");
        expect(html.includes('aria-label="取消收藏"')).toBe(view !== "drafts");
        expect(html).toContain(item.description);
        expect(html.includes("技能管理")).toBe(view !== "saved");
    }
});

test("market recommendations accept only curated bundled skills, even when a personal copy has the same ID", () => {
    const official = { skillId: "viral-video-clone", sourceType: "builtin", isOwner: false, isPrivate: false };
    const entries = marketBuiltins([
        official,
        { ...official, skillId: "unlisted" },
        { ...official, isPrivate: true },
        { ...official, isOwner: true },
        ...["github", "market", "plugin", "zip", "markdown"].map(sourceType => ({ ...official, sourceType })),
    ]);
    expect([...entries.keys()]).toEqual([official.skillId]);
    expect(entries.get(official.skillId)).toBe(official);
});

test("skill market keeps official recommendations and one continuous grid, with no extra sections in My Skills", () => {
    const hub = { ...item, id: "release:one", kind: "Skill", scene: "工具集成", open() {} };
    const builtin = { ...hub, id: "three", builtin: "three", name: "Bundled" };
    const render = (mine: boolean) => renderToStaticMarkup(<MemoryRouter>
        <Catalog mine={mine} view={mine ? "mine" : "market"} change={() => {}} cards={mine ? [builtin] : [builtin, hub]}
            hot={mine ? [] : [builtin]} query="" search={() => {}} busy={false} status={null} pagination={null} create={() => {}} />
    </MemoryRouter>);
    const market = render(false);
    expect(market).toContain("热门推荐");
    expect(market.indexOf("热门推荐")).toBeLessThan(market.indexOf("更多技能"));
    expect(market.match(/class="sk-card-group"/g)).toHaveLength(1);
    expect(market.match(/sk-card sk-compact/g)).toHaveLength(1);
    expect(market).not.toContain("社区技能 · skills.sh");
    const mine = render(true);
    expect(mine).not.toContain("内置示例");
    expect(mine).not.toContain("BeefTV 内置");
});

test("only official covers fall back to the brand in tiles and details", () => {
    const card = { id: "example", name: "Example", scene: "", author: "", description: "", kind: "Skill", open() {} };
    for (const detail of [false, true]) {
        const media = (props: Partial<typeof card> & { brandFallback?: boolean; cover?: string }) =>
            renderToStaticMarkup(<Media card={{ ...card, ...props }} detail={detail} />);
        expect(media({ brandFallback: true })).toContain("sk-brand-cover");
        expect(media({})).not.toContain("sk-brand-cover");
        expect(media({ cover: "/my-image.webp" })).toContain("/my-image.webp");
        expect(media({ brandFallback: true, cover: "/cover.webp" })).not.toContain("sk-brand-cover");
    }
});

test("builtin skill tiles render creator-facing summaries instead of agent routing instructions", () => {
    const entry = {
        ...item,
        id: "14811816970252",
        builtin: "14811816970252",
        name: "剧本资产视频一条龙创作",
        kind: "Skill",
        scene: "完整工作流",
        description: "当用户希望在 BeefTV 中把一句创意或现有剧本从头制作成完整短片时使用。",
        open() {},
    };
    const html = renderToStaticMarkup(<Catalog mine={false} view="market" change={() => {}} cards={[entry]} hot={[]}
        query="" search={() => {}} busy={false} status={null} pagination={null} create={() => {}} />);
    expect(html).toContain("从创意或剧本出发，完成分镜、角色定妆、音视频生成和剪辑交付。");
    expect(html).not.toContain("当用户希望");
});

test("search and category filters focus on results without hiding the skill shortcut", () => {
    const entry = { ...item, kind: "技能", scene: item.category, open() {}, quick: { label: "使用", run() {} } };
    const grid = (query: string, category: string) => renderToStaticMarkup(
        <MarketCatalog noun="技能" hot={[entry]} cards={[entry]} busy={false} status={null}
            categories={["全部", item.category]} category={category} onCategory={() => {}} query={query} search={() => {}} />
    );
    expect(grid("", "全部")).toContain("热门推荐");
    for (const html of [grid("Comfy", "全部"), grid("", item.category)]) {
        expect(html).not.toContain("热门推荐");
        expect(html).toContain('aria-label="使用ComfyUI"');
    }
});

test("skill management indicator surfaces pending drafts visibly", () => {
    const html = renderToStaticMarkup(<SkillViews view="mine" hasDrafts change={() => {}} />);
    expect(html).toContain('aria-label="技能管理（有编辑草稿）"');
});
