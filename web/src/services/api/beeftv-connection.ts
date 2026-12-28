import { http } from "@/services/api/request";

let connectionEpoch = 0;
export function getBeefTVConnectionEpoch() {
    return connectionEpoch;
}

/** 请求期间 BeefTV 连接被重连或断开：丢弃旧连接的结果，不能当成新连接的数据。 */
export class BeefTVConnectionChangedError extends Error {
    constructor() {
        super("BeefTV 连接已变更，请重新读取");
        this.name = "BeefTVConnectionChangedError";
    }
}

export type BeefTVAccount = {
    id: string;
    username?: string;
    display_name?: string;
    email?: string;
};

export type BeefTVConnectionState = "disconnected" | "connecting" | "connection_error" | "pending" | "connected" | "expired" | "cancelled" | "rejected" | "store_error" | "catalog_failed" | "revoked";

export type BeefTVTeamSpaceSummary = {
    id: string;
    name: string;
    status: "active" | "disabled" | string;
    role: "owner" | "admin" | "member" | string;
    memberStatus: "active" | "frozen" | "removed" | string;
    poolHasBalance: boolean;
    balanceCny?: string;
    limitMode?: "unlimited" | "monthly" | "total" | string;
    hasLimit?: boolean;
    spendLimitCny?: string;
    remainingLimitCny?: string;
    monthUsedCny?: string;
    totalUsedCny?: string;
    usageMonth?: string;
    seatUsed?: number;
    seatLimit?: number;
    planCode?: string;
    membershipActive?: boolean;
};

export type BeefTVConnectionSummary = {
    state: BeefTVConnectionState | string;
    userCode?: string;
    verificationUri?: string;
    expiresAt?: string;
    account?: BeefTVAccount | null;
    keyName?: string;
    tokenId?: string;
    market?: string;
    walletUrl?: string;
    balance?: "unknown" | "zero" | "available" | string;
    balanceCny?: string;
    edition?: string;
    billingUnit?: "credits" | "cny" | string;
    creditsPerCny?: number;
    creditsBalance?: number;
    nextExpiringCredits?: number;
    nextExpiringAt?: number;
    expiringSoon?: boolean;
    creditsExpiryPolicy?: string;
    allowCustomChannels?: boolean;
    partnerName?: string;
    migratedCredits?: number;
    activeTeamId?: string;
    activeTeamName?: string;
    activeTeamInvalidReason?: string;
    teams?: BeefTVTeamSpaceSummary[];
    catalogFailed?: boolean;
    catalogConfigRevision?: number;
    catalogSyncing?: boolean;
    errorReason?: string;
    connectedAt?: string;
    credentialRef?: string;
    hasCredential?: boolean;
};

export type BeefTVTopUpMethod = {
    type: "wxpay" | "alipay" | string;
    name: string;
    minTopup?: number;
    inlineQr?: boolean;
};

export type BeefTVTopUpBonusTier = {
    threshold: number;
    bonus: number;
};

export type BeefTVTopUpCardInfo = {
    paymentCurrency: string;
    creditCurrency: string;
    minAmount: number;
    maxAmount: number;
    usdCnyRate: string;
};

export type BeefTVTopUpInfo = {
    currency: string;
    enableOnlineTopup: boolean;
    payMethods: BeefTVTopUpMethod[];
    minTopup: number;
    maxTopup: number;
    amountOptions: number[];
    bonusEnabled: boolean;
    bonusTiers?: BeefTVTopUpBonusTier[];
    enableCardTopup: boolean;
    card?: BeefTVTopUpCardInfo | null;
    balanceCny?: string;
    inAppWindowSupported?: boolean;
};

export type BeefTVTopUpCheckoutRequest = {
    paymentMethod: "wxpay" | "alipay" | "card";
    amount?: number;
    amountUsd?: string;
    tradeNo?: string;
    forceBrowser?: boolean;
};

export type BeefTVTopUpEmbedForm = {
    actionUrl: string;
    fields: Record<string, string>;
    width?: number;
};

export type BeefTVTopUpCheckoutResult = {
    tradeNo: string;
    paymentMethod: string;
    fxRate?: string;
    amount: { currency: string; value: string };
    credit: { currency: string; value: string };
    qrCodeUrl?: string;
    qrEmbed?: BeefTVTopUpEmbedForm;
    qrExpiresAt?: string;
    checkoutUrl?: string;
    checkoutMode?: "inline_qr" | "in_app_window" | "browser" | string;
    opened: boolean;
    openError?: string;
};

export type BeefTVTopUpStatusResult = {
    tradeNo: string;
    status: "pending" | "success" | "expired" | "failed" | string;
    settled: boolean;
    balanceCny?: string;
    windowError?: string;
    connection: BeefTVConnectionSummary;
};

export type BeefTVTopUpReconcileResult = {
    status: "pending" | "success" | "expired" | string;
    credited: boolean;
    settled?: boolean;
    retryAfter?: number;
    message?: string;
    balanceCny?: string;
    connection: BeefTVConnectionSummary;
};

export function getBeefTVConnection(signal?: AbortSignal, options?: { refresh?: boolean }) {
    const url = options?.refresh ? "/beeftv/connection?refresh=1" : "/beeftv/connection";
    return http.get<BeefTVConnectionSummary>(url, { signal });
}

export function syncBeefTVConnection(signal?: AbortSignal) {
    return http.post<BeefTVConnectionSummary>("/beeftv/connection/sync", {}, { signal });
}

export function getBeefTVTopUpInfo(signal?: AbortSignal) {
    return http.get<BeefTVTopUpInfo>("/beeftv/connection/topup/info", { signal });
}

export type BeefTVActivityTab = "usage" | "topups" | "lots";

export type BeefTVActivityUsageItem = {
    id: number;
    created_at: number;
    kind: "consume" | "topup" | "refund" | "system" | string;
    model_name?: string;
    summary: string;
    quota: number;
    amount_cny: string;
    credits?: number;
};

export type BeefTVActivityTopUpItem = {
    id: number;
    trade_no: string;
    payment_method: string;
    payment_currency?: string;
    payment_amount?: string;
    status: string;
    amount_cny: string;
    credit_cny: string;
    credits?: number;
    created_at: number;
    completed_at?: number;
};

export type BeefTVActivityLotItem = {
    id: number;
    source_type: string;
    total_credits: number;
    remaining_credits: number;
    expired_credits: number;
    expires_at: number;
    status: "active" | "depleted" | "expired" | string;
    created_at: number;
};

export type BeefTVAccountActivityResponse<T = BeefTVActivityUsageItem | BeefTVActivityTopUpItem | BeefTVActivityLotItem> = {
    tab: BeefTVActivityTab;
    page: number;
    pageSize: number;
    total: number;
    hasMore: boolean;
    items: T[];
    billingUnit?: "credits" | "cny" | string;
    creditsPerCny?: number;
    creditsBalance?: number;
    balanceCny?: string;
    edition?: string;
    creditsExpiryPolicy?: string;
};

export function getBeefTVAccountActivity<T = BeefTVActivityUsageItem | BeefTVActivityTopUpItem | BeefTVActivityLotItem>(
    tab: BeefTVActivityTab,
    page = 1,
    pageSize = 20,
    signal?: AbortSignal,
) {
    const query = new URLSearchParams({
        tab,
        page: String(page),
        pageSize: String(pageSize),
    });
    return http.get<BeefTVAccountActivityResponse<T>>(`/beeftv/connection/activity?${query.toString()}`, { signal, timeout: 15_000 });
}

export function startBeefTVTopUpCheckout(payload: BeefTVTopUpCheckoutRequest, signal?: AbortSignal) {
    return http.post<BeefTVTopUpCheckoutResult>("/beeftv/connection/topup/checkout", payload, { signal, timeout: 25_000 });
}

export function getBeefTVTopUpStatus(tradeNo: string, signal?: AbortSignal) {
    return http.get<BeefTVTopUpStatusResult>(`/beeftv/connection/topup/status?tradeNo=${encodeURIComponent(tradeNo)}`, { signal, timeout: 12_000 });
}

export function reconcileBeefTVTopUp(tradeNo: string, signal?: AbortSignal) {
    return http.post<BeefTVTopUpReconcileResult>("/beeftv/connection/topup/reconcile", { tradeNo }, { signal, timeout: 15_000 });
}

export function closeBeefTVTopUpWindow(tradeNo: string, signal?: AbortSignal) {
    return http.post<{ closed: boolean }>("/beeftv/connection/topup/close-window", { tradeNo }, { signal });
}

export type BeefTVPartnerTicketRequest = {
    partner: string;
    uid: string;
    ts: number;
    nonce: string;
    sig: string;
};

export function partnerLoginBeefTV(payload: BeefTVPartnerTicketRequest, signal?: AbortSignal) {
    connectionEpoch++;
    return http.post<BeefTVConnectionSummary>("/beeftv/connection/partner-login", payload, { signal, timeout: 20_000 });
}

const DEFAULT_BIZ_CREDITS_PER_CNY = 100;

export function isBeefTVCreditsMode(summary: BeefTVConnectionSummary | null | undefined): boolean {
    return summary?.billingUnit === "credits";
}

export function canManageCustomChannels(
    customChannelsEnabled: boolean,
    summary?: BeefTVConnectionSummary | null,
): boolean {
    return customChannelsEnabled && summary?.allowCustomChannels !== false;
}

export function isBizEdition(summary?: BeefTVConnectionSummary | null): boolean {
    return summary?.edition === "biz" || summary?.allowCustomChannels === false;
}

export function bizPartnerLabel(summary?: BeefTVConnectionSummary | null): string {
    return summary?.partnerName?.trim() || "合作软件";
}

function hasEdgeLatinOrDigit(ch: string | undefined): boolean {
    return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

export function formatInlinePartnerLabel(summary?: BeefTVConnectionSummary | null): string {
    const label = bizPartnerLabel(summary);
    const chars = Array.from(label);
    const lead = hasEdgeLatinOrDigit(chars[0]) ? " " : "";
    const tail = hasEdgeLatinOrDigit(chars[chars.length - 1]) ? " " : "";
    return `${lead}${label}${tail}`;
}

export function isInternalPartnerUsername(value?: string | null): boolean {
    return Boolean(value && /^(?:p|partner)_[0-9a-f]{12,}$/i.test(value.trim()));
}

export function safeAccountDisplayName(summary?: BeefTVConnectionSummary | null, fallback = "BeefTV 账户"): string {
    const account = summary?.account;
    const bizMode = isBizEdition(summary);
    const displayName = account?.display_name?.trim() || "";
    const rawUsername = account?.username?.trim() || "";
    const username = rawUsername && (!bizMode || !isInternalPartnerUsername(rawUsername)) ? rawUsername : "";
    const rawEmail = account?.email?.trim() || "";
    const email = rawEmail && (!bizMode || !isInternalPartnerUsername(rawEmail)) ? rawEmail : "";
    return displayName || username || email || fallback;
}

export function safeAccountIdentity(summary?: BeefTVConnectionSummary | null, fallback = "BeefTV 账户"): string {
    const account = summary?.account;
    const bizMode = isBizEdition(summary);
    const rawEmail = account?.email?.trim() || "";
    const email = rawEmail && (!bizMode || !isInternalPartnerUsername(rawEmail)) ? rawEmail : "";
    return email || safeAccountDisplayName(summary, fallback);
}

export function bizCreditsPerCny(summary: BeefTVConnectionSummary | null | undefined): number {
    const rate = summary?.creditsPerCny;
    return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_BIZ_CREDITS_PER_CNY;
}

export function formatBeefTVBudgetAmount(amountCny: number, summary?: BeefTVConnectionSummary | null): string {
    if (isBeefTVCreditsMode(summary)) {
        if (!Number.isFinite(amountCny) || amountCny <= 0) return "0 积分";
        const credits = Math.max(1, Math.round(amountCny * bizCreditsPerCny(summary)));
        return `${credits.toLocaleString("zh-CN")} 积分`;
    }
    if (!Number.isFinite(amountCny) || amountCny <= 0) return "¥0";
    if (Math.abs(amountCny - Math.round(amountCny)) < 0.005) {
        return `¥${Math.round(amountCny)}`;
    }
    return `¥${amountCny.toFixed(2)}`;
}

export function bizExpiryPolicyLabel(policy?: string): string {
    switch ((policy || "").trim()) {
        case "next_month_end":
        case "":
            return "次月月底清零";
        default:
            return "到期自动清零";
    }
}

export function isBizExpiringSoon(summary: BeefTVConnectionSummary | null | undefined, nowMs = Date.now()): boolean {
    if (!summary || !isBeefTVCreditsMode(summary)) return false;
    if (!summary.nextExpiringCredits || summary.nextExpiringCredits <= 0) return false;
    if (summary.expiringSoon) return true;
    if (summary.nextExpiringAt && summary.nextExpiringAt > 0) {
        return summary.nextExpiringAt * 1000 - nowMs <= 3 * 24 * 3600 * 1000;
    }
    return false;
}

export function startBeefTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    // Authorization may need a proxy handshake and one safe direct attempt.
    return http.post<BeefTVConnectionSummary>("/beeftv/connection/start", {}, { signal, timeout: 35_000 });
}

export function cancelBeefTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    return http.post<BeefTVConnectionSummary>("/beeftv/connection/cancel", {}, { signal });
}

export function disconnectBeefTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    return http.post<BeefTVConnectionSummary>("/beeftv/connection/disconnect", {}, { signal });
}

export function openBeefTVWallet(signal?: AbortSignal) {
    return http.post<{ opened: boolean }>("/beeftv/connection/open-wallet", {}, { signal });
}

export function setBeefTVActiveSpace(teamId: string, signal?: AbortSignal) {
    return http.put<BeefTVConnectionSummary>("/beeftv/connection/active-space", { teamId }, { signal });
}

export function hasBeefTVTeamSpaces(summary: BeefTVConnectionSummary | null | undefined): boolean {
    return Boolean(summary && ((summary.teams && summary.teams.length > 0) || summary.activeTeamId));
}

export function findActiveBeefTVTeam(summary: BeefTVConnectionSummary | null | undefined): BeefTVTeamSpaceSummary | null {
    const activeId = summary?.activeTeamId?.trim();
    if (!activeId || !summary?.teams?.length) return null;
    return summary.teams.find((item) => item.id === activeId) ?? null;
}

export function teamSpaceInvalidReasonLabel(reason?: string): string {
    switch ((reason || "").trim()) {
        case "frozen":
            return "你在该团队的成员权限已被冻结";
        case "disabled":
            return "该团队空间已停用";
        case "removed":
            return "你已不在该团队成员名单中";
        default:
            return reason ? "当前团队空间暂不可用" : "";
    }
}

export function isTeamBillingFailureMessage(text?: string | null): boolean {
    const raw = (text || "").trim();
    if (!raw) return false;
    return /团队共享余额|团队的消费限额|团队消费限额|个人团队消费限额|团队成员权限|团队空间已停用|团队已停用|团队空间不存在|绑定固定团队|不是该团队的有效成员|切回个人空间|team_quota_insufficient|team_member_limit_exceeded/.test(raw);
}

export function isBeefTVAuthenticated(summary: BeefTVConnectionSummary | null | undefined) {
    return Boolean(summary && (summary.state === "connected" || (summary.state === "catalog_failed" && summary.hasCredential)));
}

export function beefTVConnectionLabel(summary: BeefTVConnectionSummary | null | undefined) {
    const state = summary?.state || "disconnected";
    switch (state) {
        case "connecting":
            return summary?.errorReason || "正在连接 BeefTV";
        case "connection_error":
            return summary?.errorReason || "无法连接 BeefTV 服务，请检查网络后重试";
        case "pending":
            return summary?.errorReason || (summary?.userCode ? `请在浏览器中确认 ${summary.userCode}` : "请在浏览器中确认授权");
        case "connected":
            return connectedAccountLabel(summary);
        case "expired":
            return "授权已过期，请重新连接";
        case "cancelled":
            return "已取消本次连接";
        case "rejected":
            return "授权被拒绝";
        case "store_error":
            return "保存连接失败，请重试";
        case "catalog_failed":
            return "模型列表读取失败，请重试";
        case "revoked":
            return "连接已失效，请重新连接";
        default:
            return isBizEdition(summary) ? `请先在${formatInlinePartnerLabel(summary)}中登录` : "未连接";
    }
}

function connectedAccountLabel(summary: BeefTVConnectionSummary | null | undefined) {
    const account = summary?.account;
    const rawEmail = account?.email?.trim() || "";
    const usableEmail = rawEmail && (!isBizEdition(summary) || !isInternalPartnerUsername(rawEmail)) ? rawEmail : "";
    const rawUsername = account?.username?.trim() || "";
    const usableUsername = rawUsername && (!isBizEdition(summary) || !isInternalPartnerUsername(rawUsername)) ? rawUsername : "";
    const name = (usableEmail.includes("@") ? usableEmail : "") || account?.display_name || usableUsername || usableEmail;
    if (name && summary?.balance === "zero") return `已连接 ${name}，余额为 0`;
    if (name) return `已连接 ${name}`;
    if (summary?.balance === "zero") return "已连接，余额为 0";
    return "已连接";
}
