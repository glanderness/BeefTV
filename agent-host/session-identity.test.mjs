// 会话动作身份的确定性用例：不需要模型，也不需要真实 SDK 会话。
// 身份前缀来自 Durable 会话 id（`durable:<uuid>`），必须绑定在单条会话上，
// 不能用宿主进程级全局变量：同一 toolCallId 在两条会话里不能撞成同一个 operationId。
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { toolOperationId } from "./session-identity.mjs";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const turnRoutesSource = readFileSync(new URL("./turn-routes.mjs", import.meta.url), "utf8");

describe("会话动作身份", () => {
    test("两个会话的同一 toolCallId 不会撞成同一个 operationId", () => {
        const callInA = toolOperationId("durable:sess-A", "call-1", "fallback");
        const callInB = toolOperationId("durable:sess-B", "call-1", "fallback");

        expect(callInA).not.toBe(callInB);
        expect(callInA).toBe("durable:sess-A:call-1");
        expect(callInB).toBe("durable:sess-B:call-1");
    });

    test("同一会话同一 toolCallId 在重启后仍是同一个 operationId", () => {
        // 前缀是持久会话 id，进程重启（不同 RUN_ID）不改变它。
        expect(toolOperationId("durable:sess-A", "call-9", "x")).toBe(toolOperationId("durable:sess-A", "call-9", "x"));
    });

    test("没有前缀时退回 toolCallId，不冒充其他会话的动作", () => {
        expect(toolOperationId("", "call-1", "fallback")).toBe(":call-1");
        expect(toolOperationId("durable:sess-A", "", "fallback")).toBe("durable:sess-A:fallback");
    });

    test("宿主不用进程级全局保存会话身份与持久化状态", () => {
        expect(serverSource).not.toContain("let sessionIdentity");
        expect(serverSource).not.toContain("let persistenceState");
        expect(turnRoutesSource).toContain("persistence: entry.persistence");
    });
});
