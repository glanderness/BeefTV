import { Select } from "@/components/ui/base/select";
import { Check, ExternalLink } from "lucide-react";
import type React from "react";

import { AlipayIcon, BankCardIcon, WechatPayIcon } from "@/components/account-settings/account-checkout-modal";
import { BEEFTV_MEMBERSHIP_URL } from "@/components/cloud-sync/CloudSyncQuotaCard";
import { useI18n } from "@/i18n";
import {
    formatMembershipPrice,
    type BeefTVMembershipOverview,
    type BeefTVMembershipPaymentMethod,
    type BeefTVMembershipPlan,
    type BeefTVMembershipTeamItem,
    type MembershipBillingCycle,
    type MembershipPaymentMethodType,
} from "@/services/api/beeftv-membership";
import { formatCloudSyncBytes } from "@/services/api/cloud-sync";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";
import { Input, InputNumber } from "@/components/ui/base/input";

// 用途：桌面端与网页版云同步会员选方案、Studio 团队与席位配置及支付方式选择表单。

export type CloudSyncMembershipPlanFormProps = {
    currency?: "USD" | "CNY";
    overview: BeefTVMembershipOverview | null;
    paidPlans: BeefTVMembershipPlan[];
    selectedPlan: BeefTVMembershipPlan | null;
    isStudioPlan: boolean;
    billingCycle: MembershipBillingCycle;
    onSelectBillingCycle: (cycle: MembershipBillingCycle) => void;
    onSelectPlan: (planCode: string) => void;
    ownedTeams: BeefTVMembershipTeamItem[];
    selectedOwnedTeam: BeefTVMembershipTeamItem | null;
    studioAction: "subscribe" | "add_seats";
    teamMode: "new" | "existing";
    teamName: string;
    onChangeStudioAction: (action: "subscribe" | "add_seats", mode: "new" | "existing") => void;
    onChangeTargetTeam: (teamId: string) => void;
    onChangeTeamName: (name: string) => void;
    canAddSeats: boolean;
    subscribeSeatsLocked: boolean;
    effectiveExtraSeats: number;
    maxExtraSeats: number;
    onChangeExtraSeats: (seats: number) => void;
    effectiveAddSeats: number;
    maxAddSeats: number;
    onChangeAddSeats: (seats: number) => void;
    paymentMethods: BeefTVMembershipPaymentMethod[];
    paymentMethod: MembershipPaymentMethodType | "";
    onSelectPaymentMethod: (method: MembershipPaymentMethodType) => void;
    payableFen: number;
    submitError: string;
    submitting: boolean;
    submitDisabled: boolean;
    onCancel: () => void;
    onSubmit: () => void;
};

function openExternalMembershipConsole(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!window.runtime?.BrowserOpenURL) return;
    event.preventDefault();
    window.runtime.BrowserOpenURL(event.currentTarget.href);
}

function clampInt(value: number | null | undefined, minVal: number, maxVal: number): number {
    const safe = Math.floor(Number(value) || 0);
    return Math.max(minVal, Math.min(maxVal, safe));
}

export function CloudSyncMembershipPlanForm({
    currency = "CNY",
    overview,
    paidPlans,
    selectedPlan,
    isStudioPlan,
    billingCycle,
    onSelectBillingCycle,
    onSelectPlan,
    ownedTeams,
    selectedOwnedTeam,
    studioAction,
    teamMode,
    teamName,
    onChangeStudioAction,
    onChangeTargetTeam,
    onChangeTeamName,
    canAddSeats,
    subscribeSeatsLocked,
    effectiveExtraSeats,
    maxExtraSeats,
    onChangeExtraSeats,
    effectiveAddSeats,
    maxAddSeats,
    onChangeAddSeats,
    paymentMethods,
    paymentMethod,
    onSelectPaymentMethod,
    payableFen,
    submitError,
    submitting,
    submitDisabled,
    onCancel,
    onSubmit,
}: CloudSyncMembershipPlanFormProps) {
    const { l } = useI18n();
    const isUSD = currency === "USD";
    const webMode = isWebWorkspaceMode();
    const showBillingCycleToggle = !(isStudioPlan && studioAction === "add_seats");
    const submitLabel =
        paymentMethods.length === 0 || !paymentMethod
            ? l("暂无可用支付方式", "No payment method available")
            : paymentMethod === "anyway_card"
              ? l("前往银行卡支付", "Continue to Checkout")
              : paymentMethod === "alipay_direct"
                ? l("生成支付宝付款码", "Generate Alipay QR")
                : l("生成微信付款码", "Generate WeChat QR");

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                    {isUSD
                        ? l("国际银行卡独立结算，与美元余额分开、无自动续费", "Billed by card separately from your USD balance. No auto-renewal.")
                        : l("微信或支付宝独立扫码结算，与算力余额完全分开、无自动续费", "Billed via WeChat Pay or Alipay separately from credits. No auto-renewal.")}
                </span>
                {showBillingCycleToggle ? (
                    <div
                        role="group"
                        aria-label={l("计费周期", "Billing cycle")}
                        className="inline-flex rounded-lg p-0.5"
                        style={{
                            background: "var(--user-surface-muted)",
                            border: "1px solid var(--user-border)",
                        }}
                    >
                        {(["monthly", "yearly"] as const).map((cycle) => {
                            const active = billingCycle === cycle;
                            return (
                                <button
                                    key={cycle}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => onSelectBillingCycle(cycle)}
                                    className="rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
                                    style={{
                                        background: active ? "var(--user-surface)" : "transparent",
                                        color: active ? "var(--user-ink)" : "var(--user-ink-muted)",
                                    }}
                                >
                                    {cycle === "monthly" ? l("按月付", "Monthly") : l("按年付", "Yearly")}
                                </button>
                            );
                        })}
                    </div>
                ) : null}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {paidPlans.map((plan) => {
                    const selected = selectedPlan?.code === plan.code;
                    const unitPriceMinor = isUSD
                        ? (billingCycle === "yearly" ? plan.yearly_price_usd_cents : plan.monthly_price_usd_cents) || 0
                        : billingCycle === "yearly" ? plan.yearly_price_fen : plan.monthly_price_fen;
                    const isCurrentPersonal =
                        plan.scope === "personal" &&
                        overview?.personal_membership?.plan_code === plan.code &&
                        overview?.personal_membership?.status === "active";
                    return (
                        <button
                            key={plan.code}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => onSelectPlan(plan.code)}
                            className="flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-colors"
                            style={{
                                background: selected ? "var(--user-surface)" : "var(--user-surface-muted)",
                                borderColor: selected ? "var(--user-ink)" : "var(--user-border)",
                            }}
                        >
                            <div className="flex w-full items-center justify-between gap-2">
                                <span className="text-sm font-semibold" style={{ color: "var(--user-ink)" }}>
                                    {plan.name}
                                </span>
                                {isCurrentPersonal ? (
                                    <span
                                        className="rounded px-1.5 py-0.5 text-xs font-medium"
                                        style={{
                                            background: "var(--user-surface-muted)",
                                            color: "var(--status-success)",
                                        }}
                                    >
                                        {l("当前方案", "Current")}
                                    </span>
                                ) : selected ? (
                                    <Check className="size-4" style={{ color: "var(--user-ink)" }} />
                                ) : null}
                            </div>
                            <div className="text-lg font-semibold tabular-nums" style={{ color: "var(--user-ink)" }}>
                                {formatMembershipPrice(unitPriceMinor, currency)}
                                <span
                                    className="ml-1 text-xs font-normal"
                                    style={{ color: "var(--user-ink-muted)" }}
                                >
                                    / {billingCycle === "yearly" ? l("年", "yr") : l("月", "mo")}
                                </span>
                            </div>
                            <div
                                className="flex flex-col gap-0.5 text-xs tabular-nums"
                                style={{ color: "var(--user-ink-muted)" }}
                            >
                                <span>
                                    {l(
                                        `云空间 ${formatCloudSyncBytes(plan.storage_limit_bytes)} · 月下载 ${formatCloudSyncBytes(plan.monthly_download_bytes)}`,
                                        `${formatCloudSyncBytes(plan.storage_limit_bytes)} storage · ${formatCloudSyncBytes(plan.monthly_download_bytes).replace(/\.0 TB$/, " TB")}/mo download`,
                                    )}
                                </span>
                                <span>
                                    {l(`版本保留 ${plan.version_history_days} 天`, `${plan.version_history_days}-day version history`)}
                                    {plan.scope === "team"
                                        ? l(` · 含 ${plan.included_seats || 5} 个可分配云同步席位`, ` · Includes ${plan.included_seats || 5} team seats`)
                                        : l(" · 个人云空间", " · Personal workspace")}
                                </span>
                            </div>
                        </button>
                    );
                })}
            </div>

            {isStudioPlan ? (
                <div
                    className="flex flex-col gap-3 rounded-xl border p-3.5"
                    style={{
                        background: "var(--user-surface-muted)",
                        borderColor: "var(--user-border)",
                    }}
                >
                    <div className="flex flex-wrap items-center gap-2">
                        {ownedTeams.length > 0 ? (
                            <>
                                <Button
                                    size="sm"
                                    variant={studioAction === "subscribe" && teamMode === "existing" ? "primary" : "default"}
                                    onClick={() => onChangeStudioAction("subscribe", "existing")}
                                >
                                    {l("为已有团队开通 / 续费", "Upgrade / Renew Team")}
                                </Button>
                                {canAddSeats ? (
                                    <Button
                                        size="sm"
                                        variant={studioAction === "add_seats" ? "primary" : "default"}
                                        onClick={() => onChangeStudioAction("add_seats", "existing")}
                                    >
                                        {l("增购席位", "Add Seats")}
                                    </Button>
                                ) : null}
                            </>
                        ) : null}
                        <Button
                            size="sm"
                            variant={studioAction === "subscribe" && teamMode === "new" ? "primary" : "default"}
                            onClick={() => onChangeStudioAction("subscribe", "new")}
                        >
                            {l("新建团队空间", "New Team Space")}
                        </Button>
                    </div>

                    {teamMode === "existing" && ownedTeams.length > 0 ? (
                        <div className="flex flex-col gap-2">
                            <label className="text-xs font-medium" style={{ color: "var(--user-ink)" }}>
                                {l("目标团队", "Target team")}
                            </label>
                            <Select
                                value={selectedOwnedTeam?.team.id}
                                onChange={onChangeTargetTeam}
                                options={ownedTeams.map((t) => {
                                    const isFreeTeam = !t.membership || t.membership.status === "none";
                                    return {
                                        value: t.team.id,
                                        label: isFreeTeam
                                            ? l(`${t.team.name}（未开通云空间）`, `${t.team.name} (No active plan)`)
                                            : l(
                                                  `${t.team.name}（已分配 ${t.team.seat_used || 0}/${t.membership?.seat_limit || selectedPlan?.included_seats || 5} 云同步席位）`,
                                                  `${t.team.name} (${t.team.seat_used || 0}/${t.membership?.seat_limit || selectedPlan?.included_seats || 5} seats used)`,
                                              ),
                                    };
                                })}
                            />
                        </div>
                    ) : (
                        <div className="flex flex-col gap-1.5">
                            <label className="text-xs font-medium" style={{ color: "var(--user-ink)" }}>
                                {l("新团队名称", "Team name")}
                            </label>
                            <Input
                                value={teamName}
                                maxLength={40}
                                placeholder={l("例如：短剧一组 / 导演分镜组", "e.g., Production Unit A")}
                                onChange={(e) => onChangeTeamName(e.target.value)}
                            />
                        </div>
                    )}

                    {studioAction === "add_seats" && canAddSeats ? (
                        <div className="flex items-center justify-between gap-3">
                            <div className="text-xs" style={{ color: "var(--user-ink)" }}>
                                {l(`本次增购席位数（最多还可增购 ${maxAddSeats} 席）`, `Seats to add (up to ${maxAddSeats} more)`)}
                            </div>
                            <InputNumber
                                min={1}
                                max={maxAddSeats}
                                step={1}
                                precision={0}
                                value={effectiveAddSeats}
                                onChange={(val) => onChangeAddSeats(clampInt(val, 1, maxAddSeats))}
                            />
                        </div>
                    ) : subscribeSeatsLocked ? (
                        <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                            {l(
                                `当前团队仍在有效期内，续费将按现有 ${effectiveExtraSeats} 个额外席位顺延周期${canAddSeats ? "；如需加席请切换到上方「增购席位」" : "（当前已达席位上限）"}。`,
                                `This team plan is active. Renewing extends the term with ${effectiveExtraSeats} extra seat${effectiveExtraSeats === 1 ? "" : "s"}${canAddSeats ? "; switch to Add Seats above to increase capacity." : " (seat limit reached)."}`,
                            )}
                        </div>
                    ) : (
                        <div className="flex items-center justify-between gap-3">
                            <div className="text-xs" style={{ color: "var(--user-ink)" }}>
                                {l(
                                    `额外增购席位（已含 ${selectedPlan?.included_seats || 5} 席，最多额外 ${maxExtraSeats} 席）`,
                                    `Extra seats (${selectedPlan?.included_seats || 5} included, up to ${maxExtraSeats} extra)`,
                                )}
                            </div>
                            <InputNumber
                                min={0}
                                max={maxExtraSeats}
                                step={1}
                                precision={0}
                                value={effectiveExtraSeats}
                                onChange={(val) => onChangeExtraSeats(clampInt(val, 0, maxExtraSeats))}
                            />
                        </div>
                    )}
                </div>
            ) : null}

            <div className="flex flex-col gap-2">
                <span className="text-xs font-medium" style={{ color: "var(--user-ink)" }}>
                    {l("支付方式", "Payment method")}
                </span>
                {paymentMethods.length === 0 ? (
                    <Callout
                        tone="warning"
                        title={
                            isUSD
                                ? l("当前站点暂未开通银行卡支付，请稍后重试。", "Card payments are currently unavailable. Please try again later.")
                                : l("当前站点暂未开通微信或支付宝直连支付，请前往官网会员中心查看。", "WeChat Pay and Alipay are currently unavailable. Please check the web billing portal.")
                        }
                    />
                ) : (
                    <div className="flex flex-wrap gap-2">
                        {paymentMethods.map((m) => {
                            const active = paymentMethod === m.type;
                            const isWeChat = m.type === "wechat_native";
                            const isCard = m.type === "anyway_card";
                            const fallbackLabel = isCard
                                ? l("国际银行卡", "Card")
                                : isWeChat
                                  ? l("微信支付", "WeChat Pay")
                                  : l("支付宝", "Alipay");
                            return (
                                <button
                                    key={m.type}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => onSelectPaymentMethod(m.type as MembershipPaymentMethodType)}
                                    className="inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors"
                                    style={{
                                        background: active ? "var(--user-surface)" : "var(--user-surface-muted)",
                                        borderColor: active ? "var(--user-ink)" : "var(--user-border)",
                                        color: "var(--user-ink)",
                                    }}
                                >
                                    {isCard ? (
                                        <BankCardIcon className="size-4" />
                                    ) : isWeChat ? (
                                        <WechatPayIcon className="size-4" style={{ color: "#07C160" }} />
                                    ) : (
                                        <AlipayIcon className="size-4" style={{ color: "#1677FF" }} />
                                    )}
                                    <span>{isCard ? fallbackLabel : (m.name || fallbackLabel)}</span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            {submitError ? <Callout tone="error" title={submitError} /> : null}

            <div
                className="flex flex-wrap items-center justify-between gap-3 border-t pt-3"
                style={{ borderColor: "var(--user-border)" }}
            >
                <div className="flex flex-col">
                    <span className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                        {isUSD
                            ? l("应付金额（独立结算，不扣美元余额）", "Amount due (billed separately from USD balance)")
                            : l("应付金额（独立结算，不扣算力余额）", "Amount due (billed separately from credits)")}
                    </span>
                    <span className="text-xl font-semibold tabular-nums" style={{ color: "var(--user-ink)" }}>
                        {isUSD
                            ? `$${(Math.max(0, Number(payableFen) || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : formatMembershipPrice(payableFen, currency)}
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    <Button onClick={onCancel}>{l("取消", "Cancel")}</Button>
                    <Button variant="primary" loading={submitting} disabled={submitDisabled} onClick={onSubmit}>
                        {submitLabel}
                    </Button>
                </div>
            </div>

            {!webMode && !isUSD ? (
                <div className="flex items-center justify-between text-xs" style={{ color: "var(--user-ink-muted)" }}>
                    <span>{l("管理团队成员、查看全部历史订单可前往官网会员中心", "Manage team members and view all invoices in the web portal")}</span>
                    <a
                        href={BEEFTV_MEMBERSHIP_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={openExternalMembershipConsole}
                        className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
                        style={{ color: "var(--user-ink)" }}
                    >
                        <span>{l("官网会员中心", "Billing Portal")}</span>
                        <ExternalLink className="size-3" aria-hidden="true" />
                    </a>
                </div>
            ) : null}
        </>
    );
}
