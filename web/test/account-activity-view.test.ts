import { describe, expect, test } from "bun:test";
import {
    formatActivityTimestamp,
    formatLotSideText,
    formatTopUpAmount,
    formatTopUpPayLabel,
    formatUsageDelta,
    groupUsageActivityItems,
    resolveUsageEntryDisplay,
    usagePurposeTag,
} from "@/components/account-settings/account-activity-view";

describe("account-activity-view formatting", () => {
    test("formats valid unix timestamps and rejects empty or invalid values", () => {
        expect(formatActivityTimestamp(undefined)).toBe("");
        expect(formatActivityTimestamp(0)).toBe("");
        expect(formatActivityTimestamp(1735300000)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    });

    test("formats usage deltas across credits and CNY modes without losing signs or zero values", () => {
        expect(formatUsageDelta({ id: 1, created_at: 1, kind: "consume", summary: "模型调用", quota: 125000, amount_cny: "0.25", credits: 25 }, true)).toEqual({ text: "-25 积分", tone: "debit" });
        expect(formatUsageDelta({ id: 2, created_at: 1, kind: "consume", summary: "模型调用", quota: 0, amount_cny: "0.00", credits: 0 }, true)).toEqual({ text: "0 积分", tone: "muted" });
        expect(formatUsageDelta({ id: 21, created_at: 1, kind: "consume", summary: "模型调用", quota: 1200, amount_cny: "0.00", credits: 0 }, true, 100)).toEqual({ text: "-0.24 积分", tone: "muted" });
        expect(formatUsageDelta({ id: 22, created_at: 1, kind: "consume", summary: "模型调用", quota: 20, amount_cny: "0.00", credits: 0 }, true, 100)).toEqual({ text: "-<0.01 积分", tone: "muted" });
        expect(formatUsageDelta({ id: 3, created_at: 1, kind: "refund", summary: "失败退回", quota: 10000, amount_cny: "0.02", credits: 2 }, true)).toEqual({ text: "+2 积分", tone: "credit" });
        expect(formatUsageDelta({ id: 4, created_at: 1, kind: "error", summary: "未通过审核", quota: 0, amount_cny: "0.00", credits: 0 }, true)).toEqual({ text: "未扣费", tone: "muted" });
        expect(formatUsageDelta({ id: 5, created_at: 1, kind: "system", summary: "账户调整", quota: -50000, amount_cny: "-0.10", credits: -10 }, true)).toEqual({ text: "-10 积分", tone: "debit" });
        expect(formatUsageDelta({ id: 6, created_at: 1, kind: "consume", summary: "模型调用", quota: 125000, amount_cny: "0.25" }, false)).toEqual({ text: "-¥ 0.25", tone: "debit" });
    });

    test("formats top-up orders using credit_cny, USD card label, and success-only plus sign", () => {
        expect(formatTopUpAmount({ id: 1, trade_no: "WXT1", payment_method: "wxpay", status: "success", amount_cny: "100.00", credit_cny: "110.00", credits: 11000, created_at: 1 }, false)).toBe("+¥ 110.00");
        expect(formatTopUpAmount({ id: 2, trade_no: "WXT2", payment_method: "wxpay", status: "pending", amount_cny: "50.00", credit_cny: "50.00", credits: 5000, created_at: 1 }, true)).toBe("5,000 积分");
        expect(formatTopUpPayLabel({ id: 3, trade_no: "CRD1", payment_method: "anyway", payment_currency: "USD", payment_amount: "10.00", status: "success", amount_cny: "72.00", credit_cny: "72.00", credits: 7200, created_at: 1 })).toBe("国际银行卡 · $ 10.00");
    });

    test("formats expired lot side text with expired credits count", () => {
        expect(formatLotSideText({ id: 1, source_type: "migration", total_credits: 500, remaining_credits: 0, expired_credits: 120, expires_at: 1, status: "expired", created_at: 1 })).toBe("过期 120 积分");
        expect(formatLotSideText({ id: 2, source_type: "migration", total_credits: 500, remaining_credits: 470, expired_credits: 0, expires_at: 1, status: "active", created_at: 1 })).toBe("余 470 积分");
    });

    test("maps model ids to human-readable usage purpose tags", () => {
        expect(usagePurposeTag("dola-seedream-5-0-flash-260915")).toBe("图片生成");
        expect(usagePurposeTag("minimax-h3-beeftv")).toBe("视频生成");
        expect(usagePurposeTag("deepseek-v4.1-flash")).toBe("助手对话");
        expect(usagePurposeTag("qwen3-tts-beeftv")).toBe("音频生成");
        expect(usagePurposeTag("hy-3d-3.6-flash")).toBe("3D 生成");
        expect(usagePurposeTag("beeftv-web-search")).toBe("联网检索");
        expect(usagePurposeTag("unknown-model")).toBe("");
    });

    test("resolves friendly usage titles and strips redundant 模型调用 metadata", () => {
        expect(resolveUsageEntryDisplay({
            id: 1,
            created_at: 1735300000,
            kind: "consume",
            model_name: "dola-seedream-5-0-flash-260915",
            summary: "模型调用",
            quota: 61033,
            amount_cny: "0.12",
            credits: 12,
        })).toEqual({
            primary: "Seedream 5.0 Flash",
            secondaryParts: [formatActivityTimestamp(1735300000), "图片生成"],
        });

        expect(resolveUsageEntryDisplay({
            id: 2,
            created_at: 1735300000,
            kind: "consume",
            model_name: "deepseek-v4.1-flash",
            summary: "模型调用",
            quota: 5000,
            amount_cny: "0.01",
            credits: 1,
        })).toEqual({
            primary: "DeepSeek V4.1 Flash",
            secondaryParts: [formatActivityTimestamp(1735300000), "助手对话"],
        });

        expect(resolveUsageEntryDisplay({
            id: 3,
            created_at: 1735300000,
            kind: "error",
            model_name: "deepseek-v4.1-flash",
            summary: "请求未成功",
            quota: 0,
            amount_cny: "0.00",
            credits: 0,
        })).toEqual({
            primary: "DeepSeek V4.1 Flash",
            secondaryParts: [formatActivityTimestamp(1735300000), "助手对话", "请求未成功"],
        });
    });

    test("groups consecutive same-model chat usage within 180s and max 300s span while rejecting negatives and gaps", () => {
        const grouped = groupUsageActivityItems([
            { id: 1, created_at: 1735300200, kind: "consume", model_name: "deepseek-v4.1-flash", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 2, created_at: 1735300160, kind: "consume", model_name: "deepseek-v4.1-flash", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 3, created_at: 1735300150, kind: "consume", model_name: "dola-seedream-5-0-flash-260915", summary: "模型调用", quota: 61033, amount_cny: "0.12", credits: 12 },
            { id: 4, created_at: 1735300140, kind: "consume", model_name: "deepseek-v4.1-flash", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 5, created_at: 1735299800, kind: "consume", model_name: "deepseek-v4.1-flash", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 6, created_at: 1735299790, kind: "consume", model_name: "glm-5", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            // Chain of 150s gaps exceeds 300s max span on the 4th item
            { id: 7, created_at: 1735299400, kind: "consume", model_name: "glm-5", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 8, created_at: 1735299250, kind: "consume", model_name: "glm-5", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 9, created_at: 1735299100, kind: "consume", model_name: "glm-5", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            { id: 10, created_at: 1735298950, kind: "consume", model_name: "glm-5", summary: "模型调用", quota: 5000, amount_cny: "0.01", credits: 1 },
            // Negative adjustment must stay standalone
            { id: 11, created_at: 1735298940, kind: "consume", model_name: "glm-5", summary: "调整", quota: -5000, amount_cny: "-0.01", credits: -1 },
        ]);
        expect(grouped).toHaveLength(8);
        expect(grouped[0].kind).toBe("group");
        if (grouped[0].kind === "group") {
            expect(grouped[0].items).toHaveLength(2);
            expect(grouped[0].totalCredits).toBe(2);
            expect(grouped[0].totalQuota).toBe(10000);
            expect(grouped[0].totalAmountCny).toBeCloseTo(0.02, 6);
        }
        expect(grouped[1].kind).toBe("single");
        expect(grouped[2].kind).toBe("single");
        expect(grouped[3].kind).toBe("single");
        expect(grouped[4].kind).toBe("single");
        expect(grouped[5].kind).toBe("group");
        if (grouped[5].kind === "group") {
            expect(grouped[5].items.map((row) => row.id)).toEqual([7, 8, 9]);
        }
        expect(grouped[6].kind).toBe("single");
        expect(grouped[7].kind).toBe("single");
    });

    test("formats USD global billing items cleanly in English without CNY symbols or Han text", () => {
        expect(formatUsageDelta({ id: 1, created_at: 1, kind: "consume", summary: "Model call", quota: 125000, amount_cny: "0.00", amount_usd: "0.25" }, false, 100, "USD", true)).toEqual({ text: "-$0.25", tone: "debit" });
        expect(formatUsageDelta({ id: 2, created_at: 1, kind: "refund", summary: "Refund", quota: 50000, amount_cny: "0.00", amount_usd: "0.10" }, false, 100, "USD", true)).toEqual({ text: "+$0.10", tone: "credit" });
        expect(formatUsageDelta({ id: 3, created_at: 1, kind: "error", summary: "Request failed", quota: 0, amount_cny: "0.00", amount_usd: "0.00" }, false, 100, "USD", true)).toEqual({ text: "No charge", tone: "muted" });
        expect(formatTopUpAmount({ id: 4, trade_no: "GLB1", payment_method: "anyway", payment_currency: "USD", payment_amount: "29.00", status: "success", amount_cny: "0.00", credit_cny: "0.00", amount_usd: "29.00", credit_usd: "29.00", created_at: 1 }, false, "USD", true)).toBe("+$29.00");
        expect(formatTopUpPayLabel({ id: 5, trade_no: "GLB1", payment_method: "anyway", payment_currency: "USD", payment_amount: "29.00", status: "success", amount_cny: "0.00", credit_cny: "0.00", amount_usd: "29.00", credit_usd: "29.00", created_at: 1 }, true)).toBe("Card · $29.00");
        expect(usagePurposeTag("seedance-2.5", true)).toBe("Video");
        expect(usagePurposeTag("dola-seedream-5-0-flash-260915", true)).toBe("Image");
        expect(resolveUsageEntryDisplay({
            id: 6,
            created_at: 1735300000,
            kind: "consume",
            model_name: "seedance-2.5",
            summary: "模型调用",
            quota: 500000,
            amount_cny: "0.00",
            amount_usd: "1.00",
        }, undefined, true)).toEqual({
            primary: "Seedance 2.5",
            secondaryParts: [formatActivityTimestamp(1735300000), "Video"],
        });
    });
});
