import { describe, expect, test } from "bun:test";
import { workspaceControlMetrics } from "../src/lib/workspace-control-metrics";
import { readStyleSheet } from "./helpers/app-styles";

describe("asset library header buttons", () => {
    test("user pages share control geometry without a light-only outline override", () => {
        const css = readStyleSheet("../src/styles/globals.css");
        expect(workspaceControlMetrics.height.normal).toBe(38);
        expect(workspaceControlMetrics.radius.normal).toBeGreaterThan(0);
        expect(css).not.toContain("html:not(.dark) .library-page .app-page-header .ant-btn");
        expect(css).not.toContain("html .assets-library-page .app-page-header .assets-header-action-buttons .ant-btn");
    });
});
