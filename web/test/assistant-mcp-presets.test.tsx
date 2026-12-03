import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { AssistantMcpPresetGuide, AssistantMcpPresetPicker } from "@/pages/agents/assistant-mcp-preset-picker";
import {
    ASSISTANT_MCP_PRESETS,
    approvalPolicyShortLabel,
    findMcpPreset,
    parseMcpJsonSnippet,
} from "@/pages/agents/assistant-mcp-presets";

describe("Assistant MCP Presets & Guided Setup", () => {
    test("包含飞书官方/HTTP、Blender 与 DaVinci Resolve 四个专业预设及安全默认确认策略", () => {
        expect(ASSISTANT_MCP_PRESETS.map((p) => p.id)).toEqual([
            "feishu-review",
            "feishu-http",
            "blender",
            "davinci-resolve",
        ]);

        const feishu = findMcpPreset("feishu-review")!;
        expect(feishu.transport).toBe("stdio");
        expect(feishu.command).toBe("npx");
        expect(feishu.args).toEqual(["-y", "@larksuiteoapi/lark-mcp", "mcp"]);
        expect(feishu.approvalPolicy).toBe("ask_writes");
        expect(feishu.timeoutSec).toBe(45);
        expect(feishu.guidedFields.map((f) => f.key)).toEqual(["APP_ID", "APP_SECRET", "LARK_DOMAIN"]);
        expect(feishu.guidedFields.find((f) => f.key === "APP_SECRET")?.secret).toBe(true);
        expect(feishu.prerequisites.length).toBeGreaterThanOrEqual(3);

        const feishuHttp = findMcpPreset("feishu-http")!;
        expect(feishuHttp.transport).toBe("http");
        expect(feishuHttp.approvalPolicy).toBe("ask_writes");
        expect(feishuHttp.guidedFields[0]).toMatchObject({ target: "header", key: "Authorization", secret: true });

        const blender = findMcpPreset("blender")!;
        expect(blender.transport).toBe("stdio");
        expect(blender.command).toBe("uvx");
        expect(blender.args).toEqual(["blender-mcp"]);
        expect(blender.approvalPolicy).toBe("ask_all");

        const resolve = findMcpPreset("davinci-resolve")!;
        expect(resolve.transport).toBe("stdio");
        expect(resolve.command).toBe("npx");
        expect(resolve.args).toEqual(["-y", "davinci-resolve-mcp"]);
        expect(resolve.approvalPolicy).toBe("ask_writes");
        expect(resolve.guidedFields.map((f) => f.key)).toEqual(["RESOLVE_SCRIPT_API", "RESOLVE_SCRIPT_LIB"]);
    });

    test("parseMcpJsonSnippet 保留 description 与 approvalPolicy 字段", () => {
        const items = parseMcpJsonSnippet(JSON.stringify({
            mcpServers: {
                "team-review": {
                    description: "团队审片服务",
                    approvalPolicy: "ask_all",
                    url: "https://mcp.example.com/review",
                    headers: { Authorization: "Bearer demo" },
                    timeoutSec: 45,
                },
            },
        }));
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            name: "team-review",
            description: "团队审片服务",
            approvalPolicy: "ask_all",
            transport: "http",
            url: "https://mcp.example.com/review",
            timeoutSec: 45,
        });
    });

    test("AssistantMcpPresetPicker 与 AssistantMcpPresetGuide 正确渲染预设、准备清单与加密输入项", () => {
        const pickerHtml = renderToStaticMarkup(<AssistantMcpPresetPicker onSelect={() => {}} />);
        expect(pickerHtml).toContain("飞书文档 / 多维表格审片");
        expect(pickerHtml).toContain("Blender 3D 预演与场景桥接");
        expect(pickerHtml).toContain("DaVinci Resolve 剪辑与调色交接");
        expect(pickerHtml).toContain(approvalPolicyShortLabel("ask_writes"));
        expect(pickerHtml).toContain(approvalPolicyShortLabel("ask_all"));

        const feishu = findMcpPreset("feishu-review")!;
        const guideHtml = renderToStaticMarkup(
            <AssistantMcpPresetGuide
                preset={feishu}
                values={{ APP_ID: "cli_demo" }}
                onChangeValue={() => {}}
            />,
        );
        expect(guideHtml).toContain("准备清单");
        expect(guideHtml).toContain("App ID");
        expect(guideHtml).toContain("App Secret");
        expect(guideHtml).toContain("Lark 域名（可选）");
        expect(guideHtml).toContain("cli_demo");
    });
});
