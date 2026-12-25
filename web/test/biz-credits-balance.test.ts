import { describe, expect, test } from "bun:test";

import {
    formatBizExpiryDate,
    formatPersonalBalanceMeta,
    workspaceBalance,
} from "../src/components/account-settings/account-workspace-space-card";
import { bizExpiryPolicyLabel, isBeefTVCreditsMode, isBizExpiringSoon } from "../src/services/api/beeftv-connection";
import { isManagedGatewayEndpoint, BEEFTV_OFFICIAL_HOSTS } from "../src/lib/channel-url";

describe("BeefTV Biz credits balance formatting and host recognition", () => {
    test("recognizes biz.beeftv.cn as an official BeefTV host", () => {
        expect(BEEFTV_OFFICIAL_HOSTS).toContain("biz.beeftv.cn");
        expect(isManagedGatewayEndpoint("https://biz.beeftv.cn/v1")).toBe(true);
    });

    test("renders integer credits, Shanghai expiry date, and 3-day client derivation", () => {
        const nowMs = Date.UTC(2027, 0, 29, 12, 0, 0); // ~52h before 2027-01-31 23:59:59 CST
        const summary = {
            state: "connected",
            balance: "available",
            balanceCny: "15.50",
            billingUnit: "credits",
            creditsPerCny: 100,
            creditsBalance: 1550,
            nextExpiringCredits: 1550,
            nextExpiringAt: Date.UTC(2027, 0, 31, 15, 59, 59) / 1000,
            expiringSoon: false,
            creditsExpiryPolicy: "next_month_end",
        };
        expect(isBeefTVCreditsMode(summary)).toBe(true);
        expect(bizExpiryPolicyLabel(summary.creditsExpiryPolicy)).toBe("次月月底清零");
        expect(isBizExpiringSoon(summary, nowMs)).toBe(true);
        expect(isBizExpiringSoon(summary, Date.UTC(2027, 0, 10, 0, 0, 0))).toBe(false);
        const bal = workspaceBalance(summary);
        expect(bal.label).toBe("可用积分");
        expect(bal.value).toBe("1,550 积分");
        expect(bal.amount).toBe(true);
        expect(formatPersonalBalanceMeta(summary.balanceCny, summary)).toBe("个人积分 1,550");
        expect(formatBizExpiryDate(summary.nextExpiringAt)).toBe("2027-01-31");
    });

    test("preserves CNY formatting for standard users", () => {
        const summary = {
            state: "connected",
            balance: "available",
            balanceCny: "15.50",
        };
        expect(isBeefTVCreditsMode(summary)).toBe(false);
        expect(isBizExpiringSoon(summary)).toBe(false);
        const bal = workspaceBalance(summary);
        expect(bal.label).toBe("可用余额");
        expect(bal.value).toBe("15.50");
        expect(bal.amount).toBe(true);
        expect(formatPersonalBalanceMeta(summary.balanceCny, summary)).toBe("个人余额 ¥15.50");
    });
});
