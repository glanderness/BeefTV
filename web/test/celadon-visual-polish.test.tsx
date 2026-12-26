import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Button } from "../src/components/ui/base/buttons";
import { CheckboxGroup } from "../src/components/ui/base/checkbox";
import { SearchInput } from "../src/components/ui/base/input";

describe("Celadon visual polish regressions", () => {
    test("Button preserves data-slot=\"button\" while keeping custom data-* and caller aria-busy/aria-disabled", () => {
        const buttonHtml = renderToStaticMarkup(
            createElement(
                Button,
                { "data-slot": "custom-override", "data-testid": "my-btn", "aria-busy": true } as Record<string, unknown>,
                "确定",
            ),
        );
        expect(buttonHtml).toContain('data-slot="button"');
        expect(buttonHtml).not.toContain('data-slot="custom-override"');
        expect(buttonHtml).toContain('data-testid="my-btn"');
        expect(buttonHtml).toContain('aria-busy="true"');

        const linkHtml = renderToStaticMarkup(
            createElement(
                Button,
                { href: "https://beeftv.cn", "data-slot": "custom-link", "aria-disabled": true, "aria-busy": true } as Record<string, unknown>,
                "跳转",
            ),
        );
        expect(linkHtml).toContain('data-slot="button"');
        expect(linkHtml).not.toContain('data-slot="custom-link"');
        expect(linkHtml).toContain('aria-disabled="true"');
        expect(linkHtml).toContain('aria-busy="true"');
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

    test("CheckboxGroup provides default spacing and allows clean layout override without stale classes", () => {
        const options = [
            { label: "剧本", value: "script" },
            { label: "图像", value: "image" },
        ];
        const defaultHtml = renderToStaticMarkup(createElement(CheckboxGroup, { options, value: ["script"] }));
        const defaultClass = defaultHtml.match(/data-slot="checkbox-group"[^>]*class="([^"]*)"/)?.[1] ?? "";
        expect(defaultClass).toContain("inline-flex");
        expect(defaultClass).toContain("flex-wrap");
        expect(defaultClass).toContain("items-center");
        expect(defaultClass).toContain("gap-x-3");
        expect(defaultClass).toContain("gap-y-1.5");

        const overrideHtml = renderToStaticMarkup(
            createElement(CheckboxGroup, { options, value: ["script"], className: "flex flex-col gap-2" }),
        );
        const overrideClass = overrideHtml.match(/data-slot="checkbox-group"[^>]*class="([^"]*)"/)?.[1] ?? "";
        expect(overrideClass).toContain("flex");
        expect(overrideClass).toContain("flex-col");
        expect(overrideClass).toContain("gap-2");
        expect(overrideClass).not.toContain("inline-flex");
        expect(overrideClass).not.toContain("flex-wrap");
        expect(overrideClass).not.toContain("items-center");
    });
});
