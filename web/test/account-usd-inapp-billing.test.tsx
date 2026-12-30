import { afterEach, describe, expect, it, mock } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let testLocale: "en" | "zh-CN" = "zh-CN";
mock.module("@/i18n", () => ({
    l: <T = string>(zh: T, en: T): T => (testLocale === "en" ? en : zh),
    useI18n: () => ({
        locale: testLocale,
        preference: testLocale,
        isEn: testLocale === "en",
        setPreference: (next: "en" | "zh-CN") => {
            testLocale = next;
        },
        t: (key: string) => key,
        l: <T = string>(zh: T, en: T): T => (testLocale === "en" ? en : zh),
    }),
}));

import { isSafeTopUpCheckoutUrl } from "@/components/account-settings/account-checkout-modal";
import { AccountCloudQuota } from "@/components/account-settings/account-balance-summary";
import { CloudSyncMembershipPlanForm } from "@/components/cloud-sync/CloudSyncMembershipPlanForm";
import { CloudSyncMembershipQRStage } from "@/components/cloud-sync/CloudSyncMembershipQRStage";
import {
    computeMembershipSubscribeMinor,
    estimateMembershipAddSeatsMinor,
    formatMembershipPrice,
    type BeefTVMembershipPlan,
} from "@/services/api/beeftv-membership";
import { isBeefTVUSDMode } from "@/services/api/beeftv-connection";

const HAN_RE = /[\u3400-\u9FFF]/;

const GLOBAL_PRO_PLAN: BeefTVMembershipPlan = {
    code: "pro",
    name: "Pro",
    description: "Personal cloud sync & higher quotas",
    scope: "personal",
    monthly_price_fen: 2900,
    yearly_price_fen: 29900,
    extra_seat_monthly_fen: 0,
    extra_seat_yearly_fen: 0,
    monthly_price_usd_cents: 900,
    yearly_price_usd_cents: 9000,
    extra_seat_monthly_usd_cents: 0,
    extra_seat_yearly_usd_cents: 0,
    storage_limit_bytes: 50 * 1024 ** 3,
    monthly_download_bytes: 100 * 1024 ** 3,
    version_history_days: 30,
    included_seats: 1,
    max_seats: 1,
};

const GLOBAL_STUDIO_PLAN: BeefTVMembershipPlan = {
    code: "studio",
    name: "Studio",
    description: "Shared team workspace",
    scope: "team",
    monthly_price_fen: 29900,
    yearly_price_fen: 298000,
    extra_seat_monthly_fen: 4900,
    extra_seat_yearly_fen: 49000,
    monthly_price_usd_cents: 4900,
    yearly_price_usd_cents: 49000,
    extra_seat_monthly_usd_cents: 1200,
    extra_seat_yearly_usd_cents: 12000,
    storage_limit_bytes: 200 * 1024 ** 3,
    monthly_download_bytes: 1024 ** 4,
    version_history_days: 90,
    included_seats: 5,
    max_seats: 200,
};

function setTestLocale(locale: "en" | "zh-CN") {
    testLocale = locale;
}

afterEach(() => {
    testLocale = "zh-CN";
});

describe("Global USD in-app billing & membership UI", () => {
    it("detects USD/global mode and formats USD cents prices accurately", () => {
        expect(isBeefTVUSDMode({ currency: "USD" })).toBe(true);
        expect(isBeefTVUSDMode({ market: "global" })).toBe(true);
        expect(isBeefTVUSDMode({ currency: "CNY", market: "enterprise" })).toBe(false);

        expect(formatMembershipPrice(900, "USD")).toBe("$9");
        expect(formatMembershipPrice(4950, "USD")).toBe("$49.50");
        expect(formatMembershipPrice(2900, "CNY")).toBe("¥29");

        expect(computeMembershipSubscribeMinor(GLOBAL_PRO_PLAN, "monthly", 0, "USD")).toBe(900);
        expect(computeMembershipSubscribeMinor(GLOBAL_STUDIO_PLAN, "monthly", 2, "USD")).toBe(4900 + 2 * 1200);
        const now = 1_800_000_000;
        expect(estimateMembershipAddSeatsMinor(GLOBAL_STUDIO_PLAN, "monthly", 2, now + 15 * 86400, "USD", now)).toBe(2 * 1200);
    });

    it("renders USD CloudQuota card in English without ¥ or Han chars", () => {
        setTestLocale("en");
        const html = renderToStaticMarkup(
            createElement(AccountCloudQuota, {
                isUSD: true,
                onOpenMembership: () => {},
                cloudQuota: {
                    usage_month: "2026-12",
                    plan_code: "pro",
                    plan_name: "Pro",
                    included_minutes_limit: 120,
                    included_minutes_used: 18.5,
                    included_minutes_remaining: 101.5,
                    overage_minutes_used: 0,
                },
            }),
        );
        expect(html).toContain("18.5 / 120 min used");
        expect(html).toContain("101.5 min remaining");
        expect(html).toContain("USD balance");
        expect(html).toContain("Upgrade");
        expect(html).not.toContain("¥");
        expect(html).not.toMatch(HAN_RE);
    });

    it("renders USD membership plan form with anyway_card and no Han/¥/external portal link", () => {
        setTestLocale("en");
        const html = renderToStaticMarkup(
            createElement(CloudSyncMembershipPlanForm, {
                currency: "USD",
                overview: {
                    currency: "USD",
                    plans: [GLOBAL_PRO_PLAN, GLOBAL_STUDIO_PLAN],
                    teams: [],
                    payment_methods: [{ type: "anyway_card", name: "Card" }],
                    membership_orders: [],
                },
                paidPlans: [GLOBAL_PRO_PLAN, GLOBAL_STUDIO_PLAN],
                selectedPlan: GLOBAL_PRO_PLAN,
                isStudioPlan: false,
                billingCycle: "monthly",
                onSelectBillingCycle: () => {},
                onSelectPlan: () => {},
                ownedTeams: [],
                selectedOwnedTeam: null,
                studioAction: "subscribe",
                teamMode: "new",
                teamName: "",
                onChangeStudioAction: () => {},
                onChangeTargetTeam: () => {},
                onChangeTeamName: () => {},
                canAddSeats: false,
                subscribeSeatsLocked: false,
                effectiveExtraSeats: 0,
                maxExtraSeats: 0,
                onChangeExtraSeats: () => {},
                effectiveAddSeats: 0,
                maxAddSeats: 0,
                onChangeAddSeats: () => {},
                paymentMethods: [{ type: "anyway_card", name: "Card" }],
                paymentMethod: "anyway_card",
                onSelectPaymentMethod: () => {},
                payableFen: 900,
                submitError: "",
                submitting: false,
                submitDisabled: false,
                onCancel: () => {},
                onSubmit: () => {},
            }),
        );
        expect(html).toContain("$9.00");
        expect(html).toContain("50 GB storage");
        expect(html).toContain("1 TB/mo download");
        expect(html).toContain("USD balance");
        expect(html).not.toContain("credits balance");
        expect(html).toContain("Continue to Checkout");
        expect(html).toContain("Card");
        expect(html).not.toContain("Billing Portal");
        expect(html).not.toContain("¥");
        expect(html).not.toMatch(HAN_RE);
    });

    it("renders anyway_card hosted checkout waiting stage in English without Han/¥", () => {
        setTestLocale("en");
        const html = renderToStaticMarkup(
            createElement(CloudSyncMembershipQRStage, {
                action: "subscribe",
                currency: "USD",
                result: {
                    tradeNo: "GLBMEM20261230001",
                    paymentMethod: "anyway_card",
                    currency: "USD",
                    amountFen: 0,
                    amountCny: "0.00",
                    amountUsdCents: 900,
                    amountUsd: "9.00",
                    description: "BeefTV Pro (Monthly)",
                    checkoutUrl: "https://app.anyway.sh/pay/PL_GLOBAL_CARD_LINK",
                    expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
                },
                onBack: () => {},
                onClose: () => {},
                onSettled: () => {},
            }),
        );
        expect(html).toContain("$9.00");
        expect(html).toContain("Open Checkout Page");
        expect(html).toContain("Check Payment Status");
        expect(html).toContain("USD balance");
        expect(html).not.toContain("credits balance");
        expect(html).toContain("GLBMEM20261230001");
        expect(html).not.toContain("¥");
        expect(html).not.toMatch(HAN_RE);
    });

    it("allows both hosted card URLs and domestic BeefTV topup-launch URLs in isSafeTopUpCheckoutUrl", () => {
        expect(isSafeTopUpCheckoutUrl("https://app.anyway.sh/pay/PL_TEST")).toBe(true);
        expect(isSafeTopUpCheckoutUrl("https://pay.anyway.sh/c/test")).toBe(true);
        expect(isSafeTopUpCheckoutUrl("https://checkout.stripe.com/c/pay/cs_123")).toBe(true);
        expect(isSafeTopUpCheckoutUrl("https://beeftv.cn/api/payments/enterprise/topup-launch?token=abc")).toBe(true);
        expect(isSafeTopUpCheckoutUrl("http://127.0.0.1:18300/api/payments/enterprise/topup-launch?token=abc")).toBe(true);
        expect(isSafeTopUpCheckoutUrl("https://evil.example.com/api/payments/enterprise/topup-launch?token=abc")).toBe(false);
        expect(isSafeTopUpCheckoutUrl("http://app.anyway.sh/pay/PL_TEST")).toBe(false);
    });
});
