import { describe, expect, test } from "bun:test";

import {
    formatBizExpiryDate,
    formatPersonalBalanceMeta,
    workspaceBalance,
} from "../src/components/account-settings/account-workspace-space-card";
import {
    beefTVConnectionLabel,
    bizCreditsPerCny,
    bizExpiryPolicyLabel,
    bizPartnerLabel,
    canManageCustomChannels,
    formatBeefTVBudgetAmount,
    isBeefTVCreditsMode,
    isBizEdition,
    isBizExpiringSoon,
    isInternalPartnerUsername,
} from "../src/services/api/beeftv-connection";
import { describeAssistantApproval, formatMandateCny } from "../src/pages/canvas/canvas-assistant-approval-card";
import { parseCustomBudgetCny } from "../src/pages/canvas/canvas-assistant-execution-menu";
import { summarizeApprovalsBatch } from "../src/components/layout/workspace-approval-triage";
import { isManagedGatewayEndpoint, BEEFTV_OFFICIAL_HOSTS } from "../src/lib/channel-url";

describe("BeefTV Biz credits balance formatting and host recognition", () => {
    test("recognizes biz.beeftv.cn and api.beeftv.ai as official BeefTV hosts", () => {
        expect(BEEFTV_OFFICIAL_HOSTS).toContain("biz.beeftv.cn");
        expect(BEEFTV_OFFICIAL_HOSTS).toContain("api.beeftv.ai");
        expect(isManagedGatewayEndpoint("https://biz.beeftv.cn/v1")).toBe(true);
        expect(isManagedGatewayEndpoint("https://api.beeftv.ai")).toBe(true);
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

    test("formats assistant budget tiers and approval summaries in credits for Biz mode while keeping CNY for standard mode", () => {
        const creditsSummary = {
            state: "connected",
            billingUnit: "credits",
            creditsPerCny: 100,
        };
        const customRateSummary = {
            state: "connected",
            billingUnit: "credits",
            creditsPerCny: 50,
        };
        const standardSummary = {
            state: "connected",
            balance: "available",
            balanceCny: "100.00",
        };

        expect(bizCreditsPerCny(creditsSummary)).toBe(100);
        expect(bizCreditsPerCny(customRateSummary)).toBe(50);
        expect(bizCreditsPerCny({ state: "connected", billingUnit: "credits" })).toBe(100);

        expect(formatBeefTVBudgetAmount(0, creditsSummary)).toBe("0 积分");
        expect(formatBeefTVBudgetAmount(0.3, creditsSummary)).toBe("30 积分");
        expect(formatBeefTVBudgetAmount(20, creditsSummary)).toBe("2,000 积分");
        expect(formatBeefTVBudgetAmount(50, creditsSummary)).toBe("5,000 积分");
        expect(formatBeefTVBudgetAmount(100, creditsSummary)).toBe("10,000 积分");
        expect(formatBeefTVBudgetAmount(200, creditsSummary)).toBe("20,000 积分");
        expect(formatMandateCny(100, customRateSummary)).toBe("5,000 积分");

        expect(formatBeefTVBudgetAmount(0, standardSummary)).toBe("¥0");
        expect(formatBeefTVBudgetAmount(0.3, standardSummary)).toBe("¥0.30");
        expect(formatBeefTVBudgetAmount(100, standardSummary)).toBe("¥100");
        expect(formatMandateCny(50)).toBe("¥50");

        const approval = {
            proposalId: "p-1",
            toolName: "canvas_generation_submit",
            estimatedCny: 3.5,
            suggestedCapCny: 50,
            kinds: ["image"],
        };
        expect(describeAssistantApproval(approval, creditsSummary).badgeText).toBe("约 350 积分");
        expect(describeAssistantApproval(approval, standardSummary).badgeText).toBe("约 ¥3.50");
        expect(summarizeApprovalsBatch([approval], creditsSummary).costSummary).toBe("约 350 积分");
        expect(summarizeApprovalsBatch([approval], standardSummary).costSummary).toBe("约 ¥3.50");
    });

    test("disables custom channel management when either feature flag or Biz connection disallows it", () => {
        expect(canManageCustomChannels(true, { state: "connected" })).toBe(true);
        expect(canManageCustomChannels(true, { state: "connected", allowCustomChannels: true })).toBe(true);
        expect(canManageCustomChannels(true, { state: "connected", allowCustomChannels: false })).toBe(false);
        expect(canManageCustomChannels(false, { state: "connected", allowCustomChannels: true })).toBe(false);
        expect(canManageCustomChannels(false, null)).toBe(false);
    });

    test("round-trips custom credits budget inputs accurately across custom creditsPerCny rates", () => {
        const rate100 = { state: "connected", billingUnit: "credits", creditsPerCny: 100 };
        const rate200 = { state: "connected", billingUnit: "credits", creditsPerCny: 200 };
        const rate300 = { state: "connected", billingUnit: "credits", creditsPerCny: 300 };
        const rate1000 = { state: "connected", billingUnit: "credits", creditsPerCny: 1000 };
        const standard = { state: "connected", balance: "available", balanceCny: "100.00" };

        const r1 = parseCustomBudgetCny("500", rate100);
        expect(r1.ok).toBe(true);
        if (r1.ok) expect(formatMandateCny(r1.amountCny, rate100)).toBe("500 积分");

        const r2 = parseCustomBudgetCny("201", rate200);
        expect(r2.ok).toBe(true);
        if (r2.ok) expect(formatMandateCny(r2.amountCny, rate200)).toBe("201 积分");

        const r3 = parseCustomBudgetCny("350", rate300);
        expect(r3.ok).toBe(true);
        if (r3.ok) expect(formatMandateCny(r3.amountCny, rate300)).toBe("350 积分");

        const r4 = parseCustomBudgetCny("1505", rate1000);
        expect(r4.ok).toBe(true);
        if (r4.ok) expect(formatMandateCny(r4.amountCny, rate1000)).toBe("1,505 积分");

        expect(parseCustomBudgetCny("150.5", rate100).ok).toBe(false);
        expect(parseCustomBudgetCny("50", rate100).ok).toBe(false);

        const std = parseCustomBudgetCny("50.5", standard);
        expect(std).toEqual({ ok: true, amountCny: 50.5 });
    });

    test("handles disconnected biz edition labels and hides internal partner usernames", () => {
        const disconnectedBiz = {
            state: "disconnected",
            edition: "biz",
            billingUnit: "credits",
            creditsPerCny: 100,
            allowCustomChannels: false,
            partnerName: "超频三 CPS",
        };
        expect(isBizEdition(disconnectedBiz)).toBe(true);
        expect(bizPartnerLabel(disconnectedBiz)).toBe("超频三 CPS");
        expect(beefTVConnectionLabel(disconnectedBiz)).toBe("请先在超频三 CPS 中登录");
        expect(isInternalPartnerUsername("p_3ba0675da5de56f6")).toBe(true);
        expect(isInternalPartnerUsername("user@example.com")).toBe(false);
        expect(beefTVConnectionLabel({
            ...disconnectedBiz,
            state: "connected",
            account: { id: "1", email: "p_3ba0675da5de56f6", display_name: "pccooler:cps_demo" },
        })).toBe("已连接 pccooler:cps_demo");
    });
});
