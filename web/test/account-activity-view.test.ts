import { describe, expect, test } from "bun:test";
import {
    formatActivityTimestamp,
    formatLotSideText,
    formatTopUpAmount,
    formatTopUpPayLabel,
    formatUsageDelta,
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
});
