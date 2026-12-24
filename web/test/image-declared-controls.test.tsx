import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ImageDeclaredControls, imageDeclaredSummaryParts } from "@/components/image-declared-controls";
import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import type { ImageCapabilityConfig } from "@/lib/model-capabilities";
import type { AiConfig } from "@/stores/use-config-store";

const dashscopeProfile: ImageCapabilityConfig = {
    references: { promptMaxChars: 0, maxImages: 10, maxImageBytes: 0, maskSupported: false },
    size: {
        parameter: "size",
        values: ["1024x1024", "2048x2048", "auto", "1K", "2K"],
        default: "1024x1024",
        allowCustom: true,
        tiers: ["1K", "2K"],
    },
    quality: { supported: false, values: [], default: "standard" },
    transparentBackground: { supported: true, default: false },
    sequentialGeneration: { supported: false, default: false },
    responseFormat: { supported: true, value: "url" },
    outputFormat: { supported: true, values: ["png"], default: "png" },
    maxOutputs: 6,
    controls: {
        consistent_edit: { type: "boolean", default: false },
        prompt_extend: { type: "boolean", default: false },
        prompt_extend_mode: { type: "string", enum: ["direct", "agent"], default: "direct", visible_when: { prompt_extend: true } },
        enable_thinking: { type: "boolean", default: false, visible_when: { prompt_extend: true } },
        negative_prompt: { type: "string", max_chars: 500 },
    },
};

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
    return {
        model: "dashscope-image-sample",
        imageModel: "dashscope-image-sample",
        size: "1024x1024",
        quality: "standard",
        count: "1",
        transparentBackground: "false",
        outputFormat: "png",
        capabilityConfig: { image: dashscopeProfile },
        channels: [
            {
                id: "ali-sample",
                name: "Ali Sample",
                enabled: true,
                models: ["dashscope-image-sample"],
                modelProfiles: [
                    {
                        model: "dashscope-image-sample",
                        capability: "image",
                        capabilityConfig: { image: dashscopeProfile },
                    },
                ],
            },
        ],
        ...overrides,
    } as AiConfig;
}

describe("ImageDeclaredControls Chinese labels and DashScope controls", () => {
    test("shows Chinese summary badges for non-default prompt_extend, enable_thinking, negative_prompt, and consistent_edit", () => {
        expect(imageDeclaredSummaryParts(dashscopeProfile, makeConfig({ imageControls: { prompt_extend: false } }), "")).toEqual([]);
        expect(
            imageDeclaredSummaryParts(
                dashscopeProfile,
                makeConfig({
                    imageControls: {
                        prompt_extend: true,
                        prompt_extend_mode: "agent",
                        enable_thinking: true,
                        consistent_edit: true,
                        negative_prompt: "blurry",
                    },
                }),
                "",
            ),
        ).toEqual(["改写·智能体", "改写思考", "一致编辑", "负向提示"]);
    });

    test("shows dependent controls when prompt_extend defaults to true even if config.imageControls is omitted", () => {
        const defaultOnProfile: ImageCapabilityConfig = {
            ...dashscopeProfile,
            controls: {
                ...dashscopeProfile.controls,
                prompt_extend: { type: "boolean", default: true },
            },
        };
        const html = renderToStaticMarkup(
            <ImageDeclaredControls
                profile={defaultOnProfile}
                config={makeConfig({ capabilityConfig: { image: defaultOnProfile }, imageControls: undefined })}
                seedream=""
                onControlsChange={() => {}}
            />,
        );
        expect(html).toContain("改写模式");
        expect(html).toContain("改写思考");
    });

    test("hides prompt_extend_mode and enable_thinking when prompt_extend is false and renders Chinese labels", () => {
        const htmlOff = renderToStaticMarkup(
            <ImageDeclaredControls
                profile={dashscopeProfile}
                config={makeConfig({ imageControls: { prompt_extend: false } })}
                seedream=""
                onControlsChange={() => {}}
            />,
        );
        expect(htmlOff).toContain("更多参数");
        expect(htmlOff).toContain("提示词改写 关");
        expect(htmlOff).toContain("持续一致编辑 关");
        expect(htmlOff).not.toContain("改写模式");
        expect(htmlOff).not.toContain("改写思考");

        const htmlOn = renderToStaticMarkup(
            <ImageDeclaredControls
                profile={dashscopeProfile}
                config={makeConfig({ imageControls: { prompt_extend: true, prompt_extend_mode: "agent" } })}
                seedream=""
                onControlsChange={() => {}}
            />,
        );
        expect(htmlOn).toContain("改写模式");
        expect(htmlOn).toContain("智能体");
        expect(htmlOn).toContain("直接");
        expect(htmlOn).toContain("改写思考");
    });

    test("renders mutual exclusion hint when both transparentBackground and consistent_edit are supported", () => {
        const html = renderToStaticMarkup(
            <ImageSettingsPanel
                config={makeConfig()}
                onConfigChange={() => {}}
                onImageControlsChange={() => {}}
                theme={canvasThemes.dark}
            />,
        );
        expect(html).toContain("透明背景");
        expect(html).toContain("持续一致编辑与透明背景互斥，开启一项会自动关闭另一项。");
    });
});
