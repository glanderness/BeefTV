import { expect, test } from "bun:test";
import { featuredSkillExamples, findSkillExample } from "../src/pages/extensions/skill-stories";
import { discoveryArt } from "../src/pages/extensions/discovery-data";
import { skillType } from "../src/pages/skills/skill-library";
import { skillDisplayAuthor, skillSummary } from "../src/pages/skills/skill-presentation";
import { creationPath, prioritizeSkills } from "../src/pages/extensions/skill-launch";

test("opening a case only seeds the selected skill and an editable draft", () => {
    const skill = { skillId: "a&b" };
    const prompt = "保留镜头 & 节奏\n试样 #1";
    const url = new URL(creationPath(skill, prompt), "http://localhost");
    expect(url.pathname).toBe("/");
    expect([...url.searchParams]).toEqual([
        ["skill", skill.skillId],
        ["prompt", prompt],
    ]);
    expect(creationPath(skill)).toBe("/?skill=a%26b");
});

test("project launches keep the destination separate from editable skill prompts", () => {
    const canvasId = "项目 & 试拍/2";
    const prompt = "保留节奏 #1&canvasId=other";
    const url = new URL(creationPath({ skillId: "demo" }, prompt, canvasId), "http://localhost");
    expect([...url.searchParams]).toEqual([
        ["skill", "demo"],
        ["prompt", prompt],
        ["canvasId", canvasId],
    ]);
    expect(creationPath({ skillId: "demo" }, undefined, "p")).toBe("/?skill=demo&canvasId=p");
});

test("context prioritizes enabled skills without rewriting the original order or adding choices", () => {
    const other = { skillId: "custom", isAdded: true };
    const disabled = { skillId: "viral-video-clone", isAdded: false };
    const edit = { skillId: "talking-head-auto-edit", isAdded: true };
    const ugc = { skillId: "product-multilingual-ugc", isAdded: true };
    const list = [other, disabled, edit, ugc];
    expect(prioritizeSkills(list, "video")).toEqual({ skills: [edit, other, disabled, ugc], suggestedId: edit.skillId });
    expect(prioritizeSkills(list, "image").suggestedId).toBe(ugc.skillId);
    expect(prioritizeSkills(list, "audio").skills).toBe(list);
    expect(prioritizeSkills(list).skills).toBe(list);
    expect(list).toEqual([other, disabled, edit, ugc]);
});

test("typed skills preserve existing notes and only consume the first type line", () => {
    expect(skillType("类型：提示词")).toEqual({ kind: "提示词", notes: "" });
    expect(skillType("类型：提示词\nnotes")).toEqual({ kind: "提示词", notes: "notes" });
    expect(skillType("其他说明\n类型：提示词")).toEqual({ kind: "Skill", notes: "其他说明\n类型：提示词" });
});

test("a featured example uses only a matching skill and its own cover", () => {
    const { example, cover } = discoveryArt("viral-video-clone");
    expect(example?.skillId).toBe("viral-video-clone");
    expect(cover).toBe(example?.posterUrl);
    expect(discoveryArt("unknown").cover).toBeUndefined();
});

test("featured skills use distinct skill identities and only their own example prompts", () => {
    const pairs = featuredSkillExamples.map(({ skillId, id }) => [skillId, id]);
    expect(pairs).toEqual([
        ["viral-video-clone", "showcase-viral-style-transfer"],
        ["beeftv-drama-precheck", "showcase-drama-wuxia-action"],
        ["product-multilingual-ugc", "showcase-ugc-multilang-matrix"],
        ["14811816970252", "showcase-drama-3s-hook"],
        ["talking-head-auto-edit", "showcase-talk-broll-auto"],
    ]);

    const wuxia = findSkillExample("beeftv-drama-precheck", "showcase-drama-wuxia-action");
    expect(wuxia?.prompt).toContain("过审预检");
    expect(findSkillExample("viral-video-clone", wuxia!.id)).toBeUndefined();
    expect(findSkillExample("beeftv-drama-precheck", null)).toBeUndefined();
});

test("skill attribution keeps contributors and normalizes the official display name", () => {
    expect(skillDisplayAuthor("lucky加一")).toBe("lucky加一");
    expect(skillDisplayAuthor(" @lucky加一 ")).toBe("lucky加一");
    expect(skillDisplayAuthor("BeefTV 官方")).toBe("BeefTV");
    expect(skillDisplayAuthor("")).toBe("");
});

test("each builtin package has a short UI summary and other packages keep their own description", async () => {
    const seed = await Bun.file(new URL("../../backend/internal/skills/seed/skills.json", import.meta.url)).json() as Array<{ skill_id: string; description: string }>;
    for (const { skill_id, description } of seed) {
        const summary = skillSummary(description, skill_id);
        expect(summary).not.toBe(description);
        expect(summary.length).toBeLessThanOrEqual(46);
    }
    expect(skillSummary("  自定义说明\n保留内容。  ")).toBe("自定义说明 保留内容。");
});

test("creative skills use distinct bundled artwork and featured skills retain their own examples", async () => {
    const ids = [
        "novel-to-manju-agent", "ai-drama-reference-art", "seedance-clip-writer", "beeftv-h3-prompt",
        "beeftv-climax-first", "beeftv-director-styles", "beeftv-seed-audio-prompt", "beeftv-seedream-prompt",
        "beeftv-wan3-prompt", "beeftv-kling3-prompt", "beeftv-happywan-prompt", "beeftv-seedance25-prompt",
        "beeftv-kling4-prompt", "beeftv-director-stage", "official-storyboard-text",
    ];
    const covers = ids.map(id => discoveryArt(id).cover);
    expect(new Set(covers).size).toBe(ids.length);
    for (const cover of covers) {
        expect(cover).toStartWith("/skill-covers/");
        expect(await Bun.file(new URL("../public" + cover, import.meta.url)).exists()).toBeTrue();
    }
    for (const { skillId } of featuredSkillExamples) {
        const { example, cover } = discoveryArt(skillId);
        expect(example?.skillId).toBe(skillId);
        expect(cover).toBe(example?.posterUrl);
    }
});

test("utility skills leave room for the brand instead of borrowing a still", () => {
    for (const id of ["beeftv-media-review", "beeftv-timeline-deliver", "beeftv-ecosystem", "beeftv-canvas-guide",
        "beeftv-feishu-review", "official-interview-outline", "official-material-inventory"]) {
        expect(discoveryArt(id).cover).toBeUndefined();
        expect(discoveryArt(id).example).toBeUndefined();
    }
});
