import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Button } from "../src/components/ui/base/buttons";
import { CheckboxGroup } from "../src/components/ui/base/checkbox";
import { SearchInput } from "../src/components/ui/base/input";

describe("Celadon visual polish regressions", () => {
    test("Button preserves data-slot=\"button\" even when caller passes data-slot", () => {
        const buttonHtml = renderToStaticMarkup(
            createElement(Button, { "data-slot": "custom-override" } as Record<string, unknown>, "确定"),
        );
        expect(buttonHtml).toContain('data-slot="button"');
        expect(buttonHtml).not.toContain('data-slot="custom-override"');

        const linkHtml = renderToStaticMarkup(
            createElement(Button, { href: "https://beeftv.cn", "data-slot": "custom-link" } as Record<string, unknown>, "跳转"),
        );
        expect(linkHtml).toContain('data-slot="button"');
        expect(linkHtml).not.toContain('data-slot="custom-link"');
    });

    test("SearchInput enterButton keeps Button styling slot and marks data-search-input-btn", () => {
        const html = renderToStaticMarkup(
            createElement(SearchInput, { readOnly: true, value: "https://beeftv.cn", enterButton: "复制链接" }),
        );
        expect(html).toContain('data-slot="search-input-group"');
        expect(html).toContain('data-slot="button"');
        expect(html).toContain('data-variant="primary"');
        expect(html).toContain('data-search-input-btn="true"');
        expect(html).not.toContain('data-slot="search-input-btn"');
    });

    test("CheckboxGroup provides default spacing and allows caller layout override", () => {
        const options = [
            { label: "剧本", value: "script" },
            { label: "图像", value: "image" },
        ];
        const defaultHtml = renderToStaticMarkup(createElement(CheckboxGroup, { options, value: ["script"] }));
        expect(defaultHtml).toContain("inline-flex");
        expect(defaultHtml).toContain("flex-wrap");
        expect(defaultHtml).toContain("gap-x-3");
        expect(defaultHtml).toContain("gap-y-1.5");

        const overrideHtml = renderToStaticMarkup(
            createElement(CheckboxGroup, { options, value: ["script"], className: "flex flex-col gap-2" }),
        );
        const groupClass = overrideHtml.match(/data-slot="checkbox-group"[^>]*class="([^"]*)"/)?.[1] ?? "";
        expect(groupClass).toContain("flex-col");
        expect(groupClass).toContain("gap-2");
        expect(groupClass).not.toContain("inline-flex");
    });
});
