import { describe, expect, test } from "bun:test";

import { creativeBibleDraftSnapshot, modelPolicyOptions } from "@/components/project/creative-bible-drawer";
import type { AiConfig } from "@/stores/use-config-store";

describe("Creative Bible dirty snapshot comparison", () => {
    const baseDraft = {
        title: "霓虹雨夜",
        logline: "侦探追查记忆走私案",
        visualStyle: "35mm 胶片实拍",
        colorPalette: "青蓝 + 琥珀",
        cameraRules: "慢推镜为主",
        taboos: "禁止字幕水印",
        lockNote: "",
        productionPolicy: { primaryVideoModel: "Seedance 2.5", firstHandAnchorsOnly: true },
        characters: [{ id: "char-1", name: "林岚", appearance: "短发", voice: "沉稳" }],
        locations: [{ id: "loc-1", name: "雨夜码头甲板", description: "潮湿木甲板", lighting: "雾夜暖灯" }],
        props: [{ id: "prop-1", name: "黄铜怀表", description: "做旧黄铜壳体，表盖裂纹" }],
    };

    test("treats whitespace-only edits and unnamed blank rows as clean (not dirty)", () => {
        const baseline = creativeBibleDraftSnapshot(baseDraft);
        const withWhitespaceAndBlankRow = creativeBibleDraftSnapshot({
            ...baseDraft,
            title: "  霓虹雨夜  ",
            visualStyle: "35mm 胶片实拍 ",
            productionPolicy: { primaryVideoModel: " Seedance 2.5 ", firstHandAnchorsOnly: true },
            characters: [
                { id: "char-1", name: " 林岚 ", appearance: "短发", voice: "沉稳" },
                { id: "char-2", name: "   ", appearance: "", voice: "" },
            ],
            locations: [
                ...baseDraft.locations,
                { id: "loc-2", name: "", description: "", lighting: "" },
            ],
            props: [
                ...baseDraft.props,
                { id: "prop-2", name: "  ", description: "" },
            ],
        });
        expect(withWhitespaceAndBlankRow).toBe(baseline);
    });

    test("detects real edits across world fields, policy, characters, locations, and props", () => {
        const baseline = creativeBibleDraftSnapshot(baseDraft);
        expect(creativeBibleDraftSnapshot({ ...baseDraft, visualStyle: "水彩手绘" })).not.toBe(baseline);
        expect(creativeBibleDraftSnapshot({ ...baseDraft, productionPolicy: {} })).not.toBe(baseline);
        expect(
            creativeBibleDraftSnapshot({
                ...baseDraft,
                characters: [{ ...baseDraft.characters[0], voice: "清冷克制" }],
            }),
        ).not.toBe(baseline);
        expect(
            creativeBibleDraftSnapshot({
                ...baseDraft,
                locations: [...baseDraft.locations, { id: "loc-2", name: "档案室", description: "", lighting: "" }],
            }),
        ).not.toBe(baseline);
        expect(
            creativeBibleDraftSnapshot({
                ...baseDraft,
                props: [...baseDraft.props, { id: "prop-2", name: "铁皮信箱", description: "锈迹斑斑" }],
            }),
        ).not.toBe(baseline);
    });

    test("modelPolicyOptions stores canonical modelId as value while showing displayName in label", () => {
        const config = {
            channels: [
                {
                    id: "beeftv",
                    name: "BeefTV",
                    baseUrl: "https://beeftv.cn/v1",
                    apiKey: "",
                    apiFormat: "openai",
                    enabled: true,
                    models: ["seedance-2.0-pro", "wan2.7-t2v-2026-06-12"],
                    modelProfiles: [
                        { model: "seedance-2.0-pro", displayName: "Seedance 2.0 Pro", capability: "video", protocol: "beeftv_video" },
                        { model: "wan2.7-t2v-2026-06-12", displayName: "万相 2.7 文生视频", capability: "video", protocol: "beeftv_video" },
                    ],
                },
            ],
        } as unknown as AiConfig;
        expect(modelPolicyOptions(config, "video")).toEqual([
            { value: "seedance-2.0-pro", label: "Seedance 2.0 Pro (seedance-2.0-pro)" },
            { value: "wan2.7-t2v-2026-06-12", label: "万相 2.7 文生视频 (wan2.7-t2v-2026-06-12)" },
        ]);
    });
});
