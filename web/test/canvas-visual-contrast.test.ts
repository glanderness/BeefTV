import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { workspacePalette } from "../src/lib/workspace-palette";
import { canvasThemes } from "../src/lib/canvas-theme";
import { CanvasNode } from "../src/components/canvas/canvas-node";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

describe("canvas visual contrast", () => {
    test("keeps the canvas substrate distinct from node surfaces in both themes", () => {
        for (const theme of Object.values(canvasThemes)) {
            expect(theme.canvas.background).not.toBe(theme.node.fill);
            expect(theme.node.panel).not.toBe(theme.canvas.background);
        }
    });

    test("retains canvas brightness and shadows with shared toolbar and node colors", () => {
        expect(canvasThemes.light.canvas.background).toBe("#f5f5f5");
        expect(canvasThemes.light.node.fill).toBe(workspacePalette.light.panel);
        expect(canvasThemes.light.node.edge).toBe("rgba(15,23,42,.12)");
        expect(canvasThemes.light.node.shadow).toBe("0 1px 3px rgba(15,23,42,.08), 0 8px 24px rgba(15,23,42,.06)");
        expect(canvasThemes.light.node.hoverShadow).toBe("0 2px 6px rgba(15,23,42,.11), 0 14px 32px rgba(15,23,42,.10)");
        expect(canvasThemes.light.toolbar.panel).toBe(workspacePalette.light.control);
        expect(canvasThemes.light.spatial.elevated).toBe(workspacePalette.light.control);

        expect(canvasThemes.dark.canvas.background).toBe("#141414");
        expect(canvasThemes.dark.node.fill).toBe(workspacePalette.dark.control);
        expect(canvasThemes.dark.node.edge).toBe("rgba(255,255,255,.18)");
        expect(canvasThemes.dark.node.shadow).toBe("0 2px 8px rgba(0,0,0,.30), 0 10px 26px rgba(0,0,0,.32)");
        expect(canvasThemes.dark.node.hoverShadow).toBe("0 4px 12px rgba(0,0,0,.40), 0 16px 36px rgba(0,0,0,.46)");
        expect(canvasThemes.dark.toolbar.panel).toBe(workspacePalette.dark.control);
        expect(canvasThemes.dark.toolbar.border).toBe(workspacePalette.dark.edge);
        expect(canvasThemes.dark.spatial.elevated).toBe(workspacePalette.dark.control);
    });

    test("pins intentional grid tokens while retaining canvas grid opacity", async () => {
        expect(canvasThemes.light.canvas.dot).toBe("rgba(15,23,42,.34)");
        expect(canvasThemes.light.canvas.line).toBe("rgba(15,23,42,.20)");
        expect(canvasThemes.dark.canvas.dot).toBe("rgba(175,175,175,.22)");
        expect(canvasThemes.dark.canvas.line).toBe("rgba(175,175,175,.20)");

        const source = await Bun.file(new URL("../src/components/canvas/infinite-canvas.tsx", import.meta.url)).text();
        expect(source).toContain('opacity: mode === "dots" ? 0.28 : 0.42');
    });

    test("keeps the original transparent edge for standard canvas nodes", () => {
        const node: CanvasNodeData = { id: "ordinary-video", type: CanvasNodeType.Video, title: "视频", position: { x: 0, y: 0 }, width: 300, height: 200, metadata: {} };
        const markup = renderToStaticMarkup(createElement(CanvasNode, {
            data: node, scale: 1, isSelected: false, isRelated: false, isFocusRelated: false,
            isConnectionTarget: false, showImageInfo: false,
            onMouseDown: () => {}, onHoverStart: () => {}, onHoverEnd: () => {},
            onConnectStart: () => {}, onResize: () => {}, onContentChange: () => {}, onContextMenu: () => {},
        }));
        const shell = markup.match(/class="canvas-node-shell[^\"]*"[^>]*style="([^"]*)"/)?.[1];
        expect(shell).toContain("border:1px solid transparent");
        expect(shell).toContain(`background:${canvasThemes.dark.node.fill}`);
    });
});
