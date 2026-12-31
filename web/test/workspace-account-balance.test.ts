import { describe, expect, test } from "bun:test";
import { formatCompactBalancePill } from "../src/components/layout/workspace-account-balance-popover";
import type { BeefTVConnectionSummary } from "../src/services/api/beeftv-connection";

function baseConnection(overrides: Partial<BeefTVConnectionSummary> = {}): BeefTVConnectionSummary {
    return {
        state: "connected",
        account: { id: "u1", display_name: "Sunny", email: "sunny@beeftv.cn" },
        market: "cn",
        currency: "CNY",
        balance: "available",
        balanceCny: "128.40",
        ...overrides,
    };
}

describe("formatCompactBalancePill", () => {
    test("returns null when disconnected or missing", () => {
        expect(formatCompactBalancePill(null)).toBeNull();
        expect(formatCompactBalancePill(undefined)).toBeNull();
        expect(formatCompactBalancePill(baseConnection({ state: "disconnected" }))).toBeNull();
    });

    test("formats normal and low CNY balances", () => {
        expect(formatCompactBalancePill(baseConnection({ balanceCny: "128.40" }))).toEqual({
            text: "¥128.40",
            label: "可用余额",
            isLow: false,
            isTeamLimit: false,
            isTeamSpace: false,
        });
        expect(formatCompactBalancePill(baseConnection({ balanceCny: "3.20" }))).toEqual({
            text: "¥3.20",
            label: "可用余额",
            isLow: true,
            isTeamLimit: false,
            isTeamSpace: false,
        });
        expect(formatCompactBalancePill(baseConnection({ balance: "zero", balanceCny: "0.00" }))).toEqual({
            text: "¥0.00",
            label: "可用余额",
            isLow: true,
            isTeamLimit: false,
            isTeamSpace: false,
        });
    });

    test("formats USD balances and low threshold (< $1)", () => {
        expect(formatCompactBalancePill(baseConnection({ market: "global", currency: "USD", balanceUsd: "12.50" }))).toEqual({
            text: "$12.50",
            label: "Available Balance",
            isLow: false,
            isTeamLimit: false,
            isTeamSpace: false,
        });
        expect(formatCompactBalancePill(baseConnection({ market: "global", currency: "USD", balanceUsd: "0.45" }))).toEqual({
            text: "$0.45",
            label: "Available Balance",
            isLow: true,
            isTeamLimit: false,
            isTeamSpace: false,
        });
    });

    test("formats credits mode balances and low threshold (< 100)", () => {
        expect(formatCompactBalancePill(baseConnection({ billingUnit: "credits", creditsBalance: 1200 }))).toEqual({
            text: "1,200 积分",
            label: "可用积分",
            isLow: false,
            isTeamLimit: false,
            isTeamSpace: false,
        });
        expect(formatCompactBalancePill(baseConnection({ billingUnit: "credits", creditsBalance: 50 }))).toEqual({
            text: "50 积分",
            label: "可用积分",
            isLow: true,
            isTeamLimit: false,
            isTeamSpace: false,
        });
    });

    test("does not mark funded team pool as low when personal balance is zero", () => {
        const ownerConn = baseConnection({
            balance: "zero",
            balanceCny: "0.00",
            activeTeamId: "team-1",
            teams: [{ id: "team-1", name: "Studio", status: "active", role: "owner", memberStatus: "active", poolHasBalance: true, balanceCny: "1520.00" }],
        });
        expect(formatCompactBalancePill(ownerConn)).toEqual({
            text: "¥1,520.00",
            label: "团队池余额",
            isLow: false,
            isTeamLimit: false,
            isTeamSpace: true,
        });
    });

    test("marks team member low spend limit as isTeamLimit and hides pill when no numeric limit", () => {
        const memberLimitConn = baseConnection({
            activeTeamId: "team-1",
            teams: [{ id: "team-1", name: "Studio", status: "active", role: "member", memberStatus: "active", poolHasBalance: true, hasLimit: true, limitMode: "monthly", remainingLimitCny: "3.50" }],
        });
        expect(formatCompactBalancePill(memberLimitConn)).toEqual({
            text: "¥3.50",
            label: "本月剩余限额",
            isLow: true,
            isTeamLimit: true,
            isTeamSpace: true,
        });

        const memberUnlimitedConn = baseConnection({
            activeTeamId: "team-1",
            teams: [{ id: "team-1", name: "Studio", status: "active", role: "member", memberStatus: "active", poolHasBalance: true }],
        });
        expect(formatCompactBalancePill(memberUnlimitedConn)).toBeNull();
    });

    test("returns null for unavailable or frozen teams and missing numeric balances", () => {
        expect(formatCompactBalancePill(baseConnection({
            activeTeamId: "team-1",
            activeTeamInvalidReason: "disabled",
            teams: [{ id: "team-1", name: "Studio", status: "disabled", role: "owner", memberStatus: "active", poolHasBalance: true, balanceCny: "100.00" }],
        }))).toBeNull();
        expect(formatCompactBalancePill(baseConnection({ balanceCny: undefined, balance: "available" }))).toBeNull();
    });
});
