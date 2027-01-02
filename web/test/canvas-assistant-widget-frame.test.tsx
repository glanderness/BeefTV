import { describe, expect, test } from "bun:test";
import { workspacePalette } from "../src/lib/workspace-palette";
import {
    buildInnerWidgetSrcDoc,
    buildSandboxedWidgetSrcDoc,
    readHostWidgetPalette,
    safeBridgePayload,
    sanitizeAuthorWidgetHtml,
    utf8ByteLength,
} from "../src/pages/canvas/canvas-assistant-widget-frame";

describe("CanvasAssistantWidgetFrame dual-layer sandbox & MessagePort contract", () => {
    test("wraps untrusted widget inside dual-layer srcdoc with outer frame-src none and no embedded secret token", () => {
        const maliciousHtml = `
            <meta http-equiv="Content-Security-Policy" content="default-src *">
            <meta http-equiv="refresh" content="0;url=https://evil.example/leak">
            <base href="https://evil.example/">
            <link rel="dns-prefetch" href="https://evil.example/">
            <div id="app">Calculator</div>
            <script>window.beeftvWidget.setState({ total: 42 }, "Budget 42 CNY");</script>
        `;
        const inner = buildInnerWidgetSrcDoc({
            html: maliciousHtml,
            initialState: { episodes: 6, unitCost: 7, tag: "</script><img src=x>" },
            isDark: false,
            locale: "zh-CN",
        });

        expect(inner).toContain("default-src 'none'");
        expect(inner).toContain("connect-src 'none'");
        expect(inner).toContain("frame-src 'none'");
        expect(inner).toContain("child-src 'none'");
        expect(inner).toContain("form-action 'none'");
        expect(inner).toContain("base-uri 'none'");
        expect(inner).toContain("manifest-src 'none'");
        expect(inner).toContain("RTCPeerConnection");
        expect(inner).toContain("document.currentScript");
        expect(inner).not.toContain("evil.example");
        expect(inner).not.toContain("</script><img src=x>");
        expect(inner).toContain("\\u003c/script\\u003e");
        // No exposed token embedded in inline script; communication uses transferred MessagePort.
        expect(inner).not.toContain("var TOKEN");

        const outer = buildSandboxedWidgetSrcDoc({
            html: maliciousHtml,
            initialState: { episodes: 6 },
            isDark: false,
            locale: "zh-CN",
        });
        expect(outer).toContain("frame-src 'none'; child-src 'none'");
        expect(outer).toContain("new MessageChannel()");
        expect(outer).toContain("beeftv-inner");
    });

    test("sanitizes meta/base/link and unwraps full HTML documents cleanly", () => {
        const cleaned = sanitizeAuthorWidgetHtml(
            '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://x.test"><base href="https://x.test"><link rel="preconnect" href="https://x.test"></head><body><p>ok</p></body></html>',
        );
        expect(cleaned).toBe("<p>ok</p>");
    });

    test("applies BeefTV monochrome workspace palette in both light and dark modes with zero off-theme accent hexes", () => {
        for (const isDark of [false, true]) {
            const expected = isDark ? workspacePalette.dark : workspacePalette.light;
            const palette = readHostWidgetPalette(isDark);
            expect(palette).toEqual({
                bg: expected.panel,
                surface: expected.control,
                surface2: expected.selected,
                hover: expected.hover,
                ink: expected.ink,
                inkMuted: expected.muted,
                border: expected.line,
                borderStrong: expected.edge,
                focus: expected.focus,
                accent: expected.ink,
                accentFg: expected.inverse,
            });
            for (const color of Object.values(palette)) {
                expect(color).toMatch(/^#([0-9a-f]{2})\1\1$/);
            }
        }

        const inner = buildInnerWidgetSrcDoc({
            html: "<div>Dark widget</div>",
            initialState: { mode: "pro" },
            isDark: true,
            locale: "en",
        });

        expect(inner).toContain('<html lang="en">');
        expect(inner).toContain("color-scheme: dark;");
        expect(inner).toContain(`--bg: ${workspacePalette.dark.panel};`);
        expect(inner).toContain(`--accent: ${workspacePalette.dark.ink};`);
        expect(inner).toContain(`--accent-fg: ${workspacePalette.dark.inverse};`);
        expect(inner).toContain(`--border-strong: ${workspacePalette.dark.edge};`);
        expect(inner).not.toMatch(/#(?:d97706|f59e0b|fef3c7|fbbf24)/i);
        expect(inner).toContain("securitypolicyviolation");
        expect(inner).toContain("beeftv-widget:init");
    });

    test("caps bridge payload by UTF-8 byte length so Chinese payloads never trigger HTTP 413", () => {
        const bigChinese = { summary: "预算".repeat(2500) }; // 5000 chars = 15,000 UTF-8 bytes > 10 KiB
        expect(utf8ByteLength(JSON.stringify(bigChinese))).toBeGreaterThan(10 * 1024);
        const safe = safeBridgePayload(bigChinese) as { _truncated?: boolean };
        expect(safe._truncated).toBe(true);
        expect(utf8ByteLength(JSON.stringify(safe))).toBeLessThan(2048);

        const smallChinese = { summary: "12 集 × 8 镜（480p 试样），预估 ¥76.8" };
        expect(safeBridgePayload(smallChinese)).toEqual(smallChinese);
    });
});
