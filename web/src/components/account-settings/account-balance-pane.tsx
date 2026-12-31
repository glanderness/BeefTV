import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { CloudSyncMembershipModal } from "@/components/cloud-sync/CloudSyncMembershipModal";
import { useI18n } from "@/i18n";
import { officialTopupUrl } from "@/lib/official-site-urls";
import {
    AccountCheckoutModal,
    AlipayIcon,
    BankCardIcon,
    InlinePaymentQR,
    PaymentMethodPicker,
    WechatPayIcon,
    isSafeTopUpCheckoutUrl,
    isValidAlipayQREmbedForm,
    isValidWeChatQRCodeUrl,
    type PaymentMethodKey,
    type PaymentOption,
} from "@/components/account-settings/account-checkout-modal";
import {
    closeBeefTVTopUpWindow,
    getBeefTVConnectionEpoch,
    getBeefTVTopUpInfo,
    getBeefTVTopUpStatus,
    isBeefTVAuthenticated,
    isBeefTVCreditsMode,
    isBeefTVUSDMode,
    bizExpiryPolicyLabel,
    reconcileBeefTVTopUp,
    safeAccountDisplayName,
    safeAccountIdentity,
    startBeefTVTopUpCheckout,
    type BeefTVConnectionSummary,
    type BeefTVTopUpCheckoutResult,
    type BeefTVTopUpInfo,
} from "@/services/api/beeftv-connection";
import { ApiError } from "@/services/api/request";
import { getWebMediaQuota, type CloudMediaQuota } from "@/services/api/web-edition";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

import { AccountBalanceSummary, AccountCloudQuota, AccountLogin } from "./account-balance-summary";
import { AccountActivityView } from "./account-activity-view";
import "./account-balance-pane.css";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

type TopUpLoadState = "idle" | "loading" | "ready" | "error";

const DEFAULT_CNY_PRESETS = [50, 100, 200, 500];
const DEFAULT_USD_PRESETS = [5, 10, 20, 50];
const DEFAULT_GLOBAL_USD_PRESETS = [10, 29, 79, 249];
const STATUS_POLL_INTERVAL_MS = 3_000;
const FALLBACK_RECONCILE_INTERVAL_MS = 20_000;

const formatMoney = (value: number, currency = "CNY") =>
    value.toLocaleString(currency === "USD" ? "en-US" : "zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function pendingTopUpStorageKey(accountId?: string) {
    return accountId ? `beeftv:pending-topup:${accountId}` : "";
}

function readStoredPendingOrder(accountId?: string): BeefTVTopUpCheckoutResult | null {
    const key = pendingTopUpStorageKey(accountId);
    if (!key || typeof window === "undefined") return null;
    try {
        const raw = window.sessionStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<BeefTVTopUpCheckoutResult>;
        if (typeof parsed?.tradeNo !== "string" || !parsed.tradeNo.trim() || !parsed.amount?.value || !parsed.credit?.value) {
            return null;
        }
        return {
            tradeNo: parsed.tradeNo.trim(),
            paymentMethod: String(parsed.paymentMethod || "wxpay"),
            fxRate: parsed.fxRate,
            amount: { currency: String(parsed.amount.currency || "CNY"), value: String(parsed.amount.value) },
            credit: { currency: String(parsed.credit.currency || "CNY"), value: String(parsed.credit.value) },
            qrCodeUrl: isValidWeChatQRCodeUrl(parsed.qrCodeUrl) ? parsed.qrCodeUrl : undefined,
            qrEmbed: isValidAlipayQREmbedForm(parsed.qrEmbed) ? parsed.qrEmbed : undefined,
            qrExpiresAt: typeof parsed.qrExpiresAt === "string" && parsed.qrExpiresAt.trim() ? parsed.qrExpiresAt.trim() : undefined,
            checkoutUrl: isSafeTopUpCheckoutUrl(parsed.checkoutUrl) ? parsed.checkoutUrl : undefined,
            checkoutMode: typeof parsed.checkoutMode === "string" && parsed.checkoutMode.trim() ? parsed.checkoutMode.trim() : undefined,
            opened: Boolean(parsed.opened),
            openError: parsed.openError,
        };
    } catch {
        return null;
    }
}

function writeStoredPendingOrder(accountId: string | undefined, order: BeefTVTopUpCheckoutResult | null) {
    const key = pendingTopUpStorageKey(accountId);
    if (!key || typeof window === "undefined") return;
    try {
        if (!order) window.sessionStorage.removeItem(key);
        else window.sessionStorage.setItem(key, JSON.stringify(order));
    } catch { /* ignore storage quota or privacy mode */ }
}

export function AccountBalancePane() {
    const { locale, l } = useI18n();
    const isEn = locale === "en";
    const paymentOptions = useMemo<readonly PaymentOption[]>(() => [
        { key: "wxpay", label: l("微信支付", "WeChat Pay"), icon: WechatPayIcon },
        { key: "alipay", label: l("支付宝", "Alipay"), icon: AlipayIcon },
        { key: "card", label: l("国际银行卡", "Card"), icon: BankCardIcon },
    ], [l]);
    const webMode = isWebWorkspaceMode();
    const { message, modal } = useFeedback();
    const [cloudQuota, setCloudQuota] = useState<CloudMediaQuota | null>(null);
    const [cloudQuotaSeq, setCloudQuotaSeq] = useState(0);
    const account = useBeefTVConnection();
    const { connection, busy, balanceRefreshFailed } = account;
    const connected = isBeefTVAuthenticated(connection);
    const accountId = connection?.account?.id;
    const name = safeAccountDisplayName(connection, l("BeefTV 账户", "BeefTV Account"));

    const accountRef = useRef(account);
    accountRef.current = account;
    const messageRef = useRef(message);
    messageRef.current = message;
    const accountIdRef = useRef(accountId);
    accountIdRef.current = accountId;

    const [topUpInfo, setTopUpInfo] = useState<BeefTVTopUpInfo | null>(null);
    const [topUpState, setTopUpState] = useState<TopUpLoadState>("idle");
    const [reloadSeq, setReloadSeq] = useState(0);
    const [method, setMethod] = useState<PaymentMethodKey>("wxpay");
    const [cnySelection, setCnySelection] = useState<number | "custom">(100);
    const [cnyCustom, setCnyCustom] = useState("");
    const [usdSelection, setUsdSelection] = useState<number | "custom">(10);
    const [usdCustom, setUsdCustom] = useState("");
    const [checkoutOpen, setCheckoutOpen] = useState(false);
    const [membershipOpen, setMembershipOpen] = useState(false);
    const [activityOpen, setActivityOpen] = useState(false);
    useEffect(() => {
        setActivityOpen(false);
        setMembershipOpen(false);
    }, [accountId, connected]);
    const rechargeButton = useRef<HTMLButtonElement>(null);
    const [submitting, setSubmitting] = useState(false);
    const [checkingOrder, setCheckingOrder] = useState(false);
    const [accountActionBusy, setAccountActionBusy] = useState(false);
    const [pendingOrder, setPendingOrder] = useState<BeefTVTopUpCheckoutResult | null>(null);
    const [orderHint, setOrderHint] = useState("");
    const reconcileBusy = useRef(false);
    const activeTradeNoRef = useRef<string | null>(null);
    const autoReconcileAbortRef = useRef<AbortController | null>(null);
    const manualReconcileAbortRef = useRef<AbortController | null>(null);

    const abortAllReconciles = useCallback(() => {
        autoReconcileAbortRef.current?.abort();
        autoReconcileAbortRef.current = null;
        manualReconcileAbortRef.current?.abort();
        manualReconcileAbortRef.current = null;
    }, []);

    const updatePendingOrder = useCallback((next: BeefTVTopUpCheckoutResult | null) => {
        activeTradeNoRef.current = next?.tradeNo ?? null;
        setPendingOrder(next);
        writeStoredPendingOrder(accountIdRef.current, next);
    }, []);

    useEffect(() => {
        if (!connected) {
            abortAllReconciles();
            activeTradeNoRef.current = null;
            setTopUpInfo(null);
            setTopUpState("idle");
            setPendingOrder(null);
            setCheckoutOpen(false);
            setOrderHint("");
            return;
        }
        setCheckoutOpen(false);
        setOrderHint("");
        const restored = readStoredPendingOrder(accountId);
        activeTradeNoRef.current = restored?.tradeNo ?? null;
        setPendingOrder(restored);
        if (restored?.amount.currency === "CNY" && (restored.paymentMethod === "wxpay" || restored.paymentMethod === "alipay")) {
            const amount = Number(restored.amount.value);
            if (Number.isSafeInteger(amount) && amount > 0) {
                setMethod(restored.paymentMethod);
                setCnySelection(DEFAULT_CNY_PRESETS.includes(amount) ? amount : "custom");
                setCnyCustom(String(amount));
            }
        }
    }, [connected, accountId, abortAllReconciles]);

    useEffect(() => {
        if (!connected) return;
        const controller = new AbortController();
        const epoch = getBeefTVConnectionEpoch();
        const seq = accountRef.current.getMutationSeq();
        setTopUpState("loading");
        void accountRef.current.refreshBalance();
        void getBeefTVTopUpInfo(controller.signal)
            .then((info) => {
                if (controller.signal.aborted || epoch !== getBeefTVConnectionEpoch()) return;
                setTopUpInfo(info);
                setTopUpState("ready");
                if (info.currency !== "USD" && info.balanceCny) {
                    accountRef.current.applyBalanceCnyIfCurrent(seq, info.balanceCny);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted && epoch === getBeefTVConnectionEpoch()) {
                    setTopUpInfo(null);
                    setTopUpState("error");
                }
            });
        return () => controller.abort();
    }, [connected, accountId, reloadSeq]);

    const availableMethods = useMemo<PaymentOption[]>(() => {
        if (!connected) return [];
        if (topUpState !== "ready" || !topUpInfo) return [];
        const enabled = new Set<PaymentMethodKey>();
        if (topUpInfo.enableOnlineTopup) {
            for (const item of topUpInfo.payMethods || []) {
                if (item.type === "wxpay" || item.type === "alipay") enabled.add(item.type);
            }
        }
        if (topUpInfo.enableCardTopup) enabled.add("card");
        return paymentOptions.filter((opt) => enabled.has(opt.key));
    }, [connected, topUpState, topUpInfo, paymentOptions]);

    useEffect(() => {
        if (availableMethods.length > 0 && !availableMethods.some((item) => item.key === method)) {
            setMethod(availableMethods[0].key);
        }
    }, [availableMethods, method]);

    const isUSD = isBeefTVUSDMode(topUpInfo) || isBeefTVUSDMode(connection);
    const isCard = method === "card";
    const isDirectUSD = isCard && (isUSD || String(topUpInfo?.card?.creditCurrency || "").toUpperCase() === "USD");
    const cnyMin = Math.max(1, topUpInfo?.minTopup || 20);
    const cnyMax = Math.max(cnyMin, topUpInfo?.maxTopup || 100000);
    const usdMin = Math.max(1, topUpInfo?.card?.minAmount || 5);
    const usdMax = Math.max(usdMin, topUpInfo?.card?.maxAmount || 10000);
    const usdRate = isDirectUSD ? 0 : Number(topUpInfo?.card?.usdCnyRate || 0);
    const estimateCardCredit = (amountUsd: number) =>
        Number.isFinite(usdRate) && usdRate > 0 ? Number((amountUsd * usdRate).toFixed(2)) : 0;

    const cnyPresets = useMemo(() => {
        const raw = topUpInfo?.amountOptions?.length ? topUpInfo.amountOptions : DEFAULT_CNY_PRESETS;
        const filtered = raw.filter((v) => Number.isInteger(v) && v >= cnyMin && v <= cnyMax).slice(0, 4);
        return filtered.length ? filtered : DEFAULT_CNY_PRESETS.filter((v) => v >= cnyMin);
    }, [topUpInfo, cnyMin, cnyMax]);

    const usdPresets = useMemo(() => {
        const defaults = isUSD ? DEFAULT_GLOBAL_USD_PRESETS : DEFAULT_USD_PRESETS;
        const raw = isUSD && topUpInfo?.amountOptions?.length ? topUpInfo.amountOptions : defaults;
        const filtered = raw.filter((v) => Number.isFinite(v) && v >= usdMin && v <= usdMax).slice(0, 4);
        return filtered.length ? filtered : defaults.filter((v) => v >= usdMin && v <= usdMax);
    }, [isUSD, topUpInfo, usdMin, usdMax]);

    const bonusTiers = useMemo(() => {
        if (isDirectUSD || !topUpInfo?.bonusEnabled || !Array.isArray(topUpInfo.bonusTiers)) return [];
        return [...topUpInfo.bonusTiers].filter((t) => t.threshold > 0 && t.bonus > 0).sort((a, b) => a.threshold - b.threshold);
    }, [isDirectUSD, topUpInfo]);

    const computeBonus = (cnyValue: number) => {
        if (isDirectUSD) return 0;
        let matched = 0;
        for (const tier of bonusTiers) {
            if (cnyValue >= tier.threshold) matched = tier.bonus;
        }
        return matched;
    };

    const selection = isCard ? usdSelection : cnySelection;
    const customAmount = isCard ? usdCustom : cnyCustom;
    const customAmountPattern = isCard ? /^\d+(?:\.\d{0,2})?$/ : /^\d+$/;
    const parsedCustomAmount = customAmountPattern.test(customAmount.trim()) ? Number(customAmount) : null;
    const selectedAmount = selection === "custom" ? parsedCustomAmount : selection;
    const validAmount = typeof selectedAmount === "number" && Number.isFinite(selectedAmount) && (
        isCard
            ? selectedAmount >= usdMin && selectedAmount <= usdMax && Math.round(selectedAmount * 100) === Number((selectedAmount * 100).toFixed(4))
            : Number.isInteger(selectedAmount) && selectedAmount >= cnyMin && selectedAmount <= cnyMax
    );
    const estimatedCardCNY = isCard && !isDirectUSD && validAmount ? estimateCardCredit(selectedAmount) : 0;
    const matchedBonus = !isDirectUSD && validAmount ? computeBonus(isCard ? estimatedCardCNY : selectedAmount) : 0;
    const isCreditsMode = isBeefTVCreditsMode(connection);
    const creditsPerCny = connection?.creditsPerCny && connection.creditsPerCny > 0 ? connection.creditsPerCny : 0;
    const expiryPolicyText = bizExpiryPolicyLabel(connection?.creditsExpiryPolicy);
    const currencySymbol = isCard ? "$" : "¥";
    const serviceClosed = connected && topUpState === "ready" && availableMethods.length === 0;
    const rechargeReady = connected && topUpState === "ready" && availableMethods.length > 0;
    const showingInlineQR = pendingOrder !== null && (
        (pendingOrder.paymentMethod === "wxpay" && isValidWeChatQRCodeUrl(pendingOrder.qrCodeUrl)) ||
        (pendingOrder.paymentMethod === "alipay" && isValidAlipayQREmbedForm(pendingOrder.qrEmbed))
    );
    const selectedMethodInlineQR = (method === "wxpay" || method === "alipay") && Boolean(topUpInfo?.payMethods?.some((item) => item.type === method && item.inlineQr));
    const canResumeQR = showingInlineQR && pendingOrder.paymentMethod === method
        && pendingOrder.amount.currency === "CNY" && Number(pendingOrder.amount.value) === selectedAmount;
    const pendingExternal = pendingOrder !== null && !showingInlineQR;
    const inlineOpen = checkoutOpen && (showingInlineQR || (!pendingOrder && selectedMethodInlineQR && submitting));
    const closeQR = () => {
        setCheckoutOpen(false);
        requestAnimationFrame(() => rechargeButton.current?.focus({ preventScroll: true }));
    };
    const qrExpiresAtMs = showingInlineQR && pendingOrder.qrExpiresAt ? Date.parse(pendingOrder.qrExpiresAt) : Number.NaN;
    const [qrExpired, setQrExpired] = useState(false);

    useEffect(() => {
        if (!showingInlineQR || !Number.isFinite(qrExpiresAtMs)) {
            setQrExpired(false);
            return;
        }
        const remainingMs = qrExpiresAtMs - Date.now();
        if (remainingMs <= 0) {
            setQrExpired(true);
            return;
        }
        setQrExpired(false);
        const timer = setTimeout(() => setQrExpired(true), Math.min(remainingMs, 2_147_483_647));
        return () => clearTimeout(timer);
    }, [showingInlineQR, qrExpiresAtMs, pendingOrder?.tradeNo]);

    const applyOrderOutcome = useCallback((result: {
        status: string;
        settled?: boolean;
        credited?: boolean;
        message?: string;
        windowError?: string;
        connection?: BeefTVConnectionSummary;
    }, manual: boolean) => {
        if (result.connection) accountRef.current.applySummary(result.connection);
        if (result.settled || result.credited) {
            updatePendingOrder(null);
            setCheckoutOpen(false);
            setOrderHint("");
            messageRef.current.success(l("充值已到账，账户余额已更新", "Top-up confirmed — your balance has been updated."));
            return true;
        }
        if (result.status === "success") {
            setOrderHint(result.message || l("订单已完成支付，正在同步入账额度，请稍候…", "Payment received. Syncing your balance…"));
            return false;
        }
        if (result.status === "expired" || result.status === "failed") {
            updatePendingOrder(null);
            setCheckoutOpen(false);
            setOrderHint("");
            messageRef.current.info(l("订单已关闭，请重新发起支付。", "Order closed. Please start a new payment."));
            return true;
        }
        if (result.windowError) {
            setOrderHint(result.windowError);
            return false;
        }
        if (manual) {
            setOrderHint(result.message || l("暂未收到支付成功通知，如已完成付款请稍候，系统会自动同步余额。", "Payment confirmation not received yet. Your balance will update automatically once confirmed."));
        }
        return false;
    }, [updatePendingOrder, l]);

    const runReconcile = useCallback(async (tradeNo: string, manual: boolean) => {
        if (!tradeNo || activeTradeNoRef.current !== tradeNo) return;
        if (manual) {
            autoReconcileAbortRef.current?.abort();
            autoReconcileAbortRef.current = null;
            if (manualReconcileAbortRef.current) return;
            setCheckingOrder(true);
        } else if (reconcileBusy.current || manualReconcileAbortRef.current) {
            return;
        }
        reconcileBusy.current = true;
        const controller = new AbortController();
        if (manual) manualReconcileAbortRef.current = controller;
        else autoReconcileAbortRef.current = controller;
        const epoch = getBeefTVConnectionEpoch();
        try {
            const result = await reconcileBeefTVTopUp(tradeNo, controller.signal);
            if (controller.signal.aborted || epoch !== getBeefTVConnectionEpoch() || activeTradeNoRef.current !== tradeNo) {
                return;
            }
            applyOrderOutcome(result, manual);
        } catch (error) {
            if (!controller.signal.aborted && manual) {
                messageRef.current.error(error instanceof Error ? error.message : l("查询支付结果失败，请稍后重试", "Failed to check payment status. Please try again."));
            }
        } finally {
            if (manual && manualReconcileAbortRef.current === controller) {
                manualReconcileAbortRef.current = null;
            }
            if (!manual && autoReconcileAbortRef.current === controller) {
                autoReconcileAbortRef.current = null;
            }
            reconcileBusy.current = Boolean(manualReconcileAbortRef.current || autoReconcileAbortRef.current);
            if (manual) setCheckingOrder(false);
        }
    }, [applyOrderOutcome, l]);

    const runStatusCheck = useCallback(async (tradeNo: string): Promise<"ok" | "fallback" | "needs-reconcile"> => {
        if (!tradeNo || activeTradeNoRef.current !== tradeNo) return "ok";
        if (reconcileBusy.current || manualReconcileAbortRef.current) return "ok";
        reconcileBusy.current = true;
        const controller = new AbortController();
        autoReconcileAbortRef.current = controller;
        const epoch = getBeefTVConnectionEpoch();
        try {
            const result = await getBeefTVTopUpStatus(tradeNo, controller.signal);
            if (controller.signal.aborted || epoch !== getBeefTVConnectionEpoch() || activeTradeNoRef.current !== tradeNo) {
                return "ok";
            }
            applyOrderOutcome(result, false);
            if (result.status === "success" && !result.settled) {
                return "needs-reconcile";
            }
            return "ok";
        } catch (error) {
            if (controller.signal.aborted) return "ok";
            if (error instanceof ApiError && (error.status === 404 || error.reason === "not_found" || error.reason === "topup_status_invalid")) {
                return "fallback";
            }
            return "ok";
        } finally {
            if (autoReconcileAbortRef.current === controller) {
                autoReconcileAbortRef.current = null;
            }
            reconcileBusy.current = Boolean(manualReconcileAbortRef.current || autoReconcileAbortRef.current);
        }
    }, [applyOrderOutcome]);

    useEffect(() => {
        if (!connected || !pendingOrder?.tradeNo) return;
        const tradeNo = pendingOrder.tradeNo;
        const expiresAtMs = pendingOrder.qrExpiresAt ? Date.parse(pendingOrder.qrExpiresAt) : Number.NaN;
        const pollDeadlineMs = Number.isFinite(expiresAtMs) ? expiresAtMs + 30_000 : Number.NaN;
        let stopped = false;
        let attempts = 0;
        let preferReconcile = false;
        let lastAutoReconcileAtMs = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const runAutoReconcileIfDue = async (): Promise<boolean> => {
            if (reconcileBusy.current || manualReconcileAbortRef.current) return false;
            const now = Date.now();
            if (lastAutoReconcileAtMs > 0 && now - lastAutoReconcileAtMs < FALLBACK_RECONCILE_INTERVAL_MS) {
                return false;
            }
            lastAutoReconcileAtMs = now;
            await runReconcile(tradeNo, false);
            return true;
        };
        const pollOnce = async (): Promise<boolean> => {
            if (stopped || activeTradeNoRef.current !== tradeNo) return false;
            if (preferReconcile) {
                return await runAutoReconcileIfDue();
            }
            const outcome = await runStatusCheck(tradeNo);
            if (stopped || activeTradeNoRef.current !== tradeNo) return false;
            if (outcome === "fallback") {
                preferReconcile = true;
                return await runAutoReconcileIfDue();
            } else if (outcome === "needs-reconcile") {
                return await runAutoReconcileIfDue();
            }
            return true;
        };
        const canContinuePolling = () => {
            if (stopped || activeTradeNoRef.current !== tradeNo) return false;
            if (Number.isFinite(pollDeadlineMs)) {
                return Date.now() <= pollDeadlineMs;
            }
            return attempts < (preferReconcile ? 15 : 100);
        };
        const tick = async () => {
            if (!canContinuePolling()) return;
            if (document.visibilityState !== "hidden") {
                const executed = await pollOnce();
                if (executed) attempts += 1;
            }
            let intervalMs = preferReconcile ? FALLBACK_RECONCILE_INTERVAL_MS : STATUS_POLL_INTERVAL_MS;
            if (preferReconcile && lastAutoReconcileAtMs > 0) {
                const remainingMs = FALLBACK_RECONCILE_INTERVAL_MS - (Date.now() - lastAutoReconcileAtMs);
                if (remainingMs > 0) {
                    intervalMs = Math.max(1_000, remainingMs);
                }
            }
            if (canContinuePolling()) {
                timer = setTimeout(() => void tick(), intervalMs);
            }
        };
        if (canContinuePolling()) {
            timer = setTimeout(() => void tick(), STATUS_POLL_INTERVAL_MS);
        }
        const onVisible = () => {
            if (document.visibilityState === "visible" && activeTradeNoRef.current === tradeNo) {
                void pollOnce();
            }
        };
        window.addEventListener("focus", onVisible);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            stopped = true;
            clearTimeout(timer);
            autoReconcileAbortRef.current?.abort();
            autoReconcileAbortRef.current = null;
            window.removeEventListener("focus", onVisible);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [connected, pendingOrder?.tradeNo, pendingOrder?.qrExpiresAt, runReconcile, runStatusCheck]);

    const handlePay = async (resumeTradeNo?: string, replaceExpired = false, forceBrowser = false) => {
        if (submitting) return;
        const epoch = getBeefTVConnectionEpoch();
        const replacementAmount = replaceExpired && pendingOrder ? Number.parseFloat(pendingOrder.amount.value) : Number.NaN;
        const effectiveMethod = replaceExpired && pendingOrder ? ((pendingOrder.paymentMethod as PaymentMethodKey) || method) : method;
        const effectiveAmount = replaceExpired && Number.isFinite(replacementAmount) && replacementAmount > 0 ? replacementAmount : selectedAmount;
        if (!resumeTradeNo && (!rechargeReady || !effectiveAmount || (!replaceExpired && (!validAmount || pendingExternal || canResumeQR)))) return;
        setSubmitting(true);
        setOrderHint("");
        abortAllReconciles();
        try {
            const basePayload = resumeTradeNo
                ? {
                    paymentMethod: (pendingOrder?.paymentMethod as PaymentMethodKey) || method,
                    tradeNo: resumeTradeNo,
                    ...(pendingOrder?.paymentMethod === "card" && pendingOrder?.amount?.currency === "USD" && pendingOrder?.credit?.currency === "USD" && pendingOrder.amount.value
                        ? { amountUsd: pendingOrder.amount.value }
                        : {}),
                }
                : effectiveMethod === "card"
                    ? { paymentMethod: "card" as const, amountUsd: effectiveAmount!.toFixed(2) }
                    : { paymentMethod: effectiveMethod, amount: effectiveAmount! };
            const payload = forceBrowser ? { ...basePayload, forceBrowser: true } : basePayload;
            const created = await startBeefTVTopUpCheckout(payload);
            if (epoch !== getBeefTVConnectionEpoch() || accountIdRef.current !== accountId) return;
            setQrExpired(false);
            updatePendingOrder(created);
            if ((created.paymentMethod === "wxpay" && isValidWeChatQRCodeUrl(created.qrCodeUrl)) || (created.paymentMethod === "alipay" && isValidAlipayQREmbedForm(created.qrEmbed))) {
                setOrderHint("");
            } else if (created.checkoutMode === "inline_qr") {
                setOrderHint(l("付款码加载失败，请在浏览器中继续支付。", "Could not load QR code. Please continue in a browser tab."));
            } else if (webMode && isSafeTopUpCheckoutUrl(created.checkoutUrl) && !created.opened) {
                const openedWin = window.open(created.checkoutUrl, "_blank", "noopener,noreferrer");
                if (openedWin) {
                    setOrderHint(l("已打开新窗口，到账后自动更新余额。", "Checkout opened in a new tab. Your balance updates automatically once confirmed."));
                } else {
                    setOrderHint(l("收银台未打开，请点击「打开支付页」。", "Checkout popup was blocked. Click Open Checkout Page to continue."));
                }
            } else if (!created.opened) {
                const errHint = created.openError || l("无法自动打开支付窗口，请点击“重新打开支付页”继续付款。", "Could not open checkout automatically. Click Reopen Checkout Page to continue.");
                setOrderHint(errHint);
                messageRef.current.warning(errHint);
            } else if (!webMode && created.checkoutMode === "in_app_window") {
                setOrderHint(l("已打开应用内收银台，付款后自动关闭并更新余额。", "Checkout opened in an in-app window. It closes automatically after payment."));
            } else {
                setOrderHint(webMode
                    ? l("已打开新窗口，到账后自动更新余额。", "Checkout opened in a new tab. Your balance updates automatically once confirmed.")
                    : l("已打开系统浏览器，到账后自动更新余额。", "Checkout opened in your browser. Your balance updates automatically once confirmed."));
            }
        } catch (error) {
            if (epoch !== getBeefTVConnectionEpoch() || accountIdRef.current !== accountId) return;
            const reason = error instanceof Error ? error.message : l("拉起支付失败，请稍后重试", "Failed to start checkout. Please try again.");
            if (replaceExpired && showingInlineQR) {
                setOrderHint(reason);
            } else if (!pendingExternal && selectedMethodInlineQR) {
                setCheckoutOpen(false);
                setOrderHint(reason);
            } else {
                messageRef.current.error(reason);
            }
        } finally {
            setSubmitting(false);
        }
    };

    const dismissModal = () => {
        if (submitting) return;
        setCheckoutOpen(false);
        if (!pendingOrder) {
            setOrderHint("");
        }
    };

    const abandonPendingOrder = () => {
        setCheckoutOpen(false);
        const tradeNo = pendingOrder?.tradeNo;
        abortAllReconciles();
        if (tradeNo && pendingExternal && !webMode) {
            void closeBeefTVTopUpWindow(tradeNo).catch(() => {});
        }
        updatePendingOrder(null);
        setOrderHint("");
    };

    const activeMethodKey = pendingOrder?.paymentMethod ?? method;
    const currentMethodLabel = paymentOptions.find((item) => item.key === activeMethodKey)?.label || l("在线支付", "Online payment");
    const actionBusy = busy || accountActionBusy;

    useEffect(() => {
        if (!webMode || !connected) {
            setCloudQuota(null);
            return;
        }
        const controller = new AbortController();
        void getWebMediaQuota(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted) {
                    setCloudQuota(res.quota);
                }
            })
            .catch(() => {
                /* keep last known quota */
            });
        return () => controller.abort();
    }, [webMode, connected, connection?.activeTeamId, cloudQuotaSeq]);

    const handleSwitchAccount = async () => {
        if (actionBusy) return;
        setAccountActionBusy(true);
        try {
            await account.disconnect();
            if (!webMode) {
                await account.connect();
            }
        } finally {
            setAccountActionBusy(false);
        }
    };

    const handleLogout = () => {
        if (actionBusy) return;
        const identity = safeAccountIdentity(connection, name);
        modal.confirm({
            title: l("退出登录？", "Sign out?"),
            icon: null,
            width: 368,
            focusable: { autoFocusButton: "cancel" },
            content: (
                <div className="account-logout-message">
                    <strong>{identity}</strong>
                    <span>{webMode
                        ? l("当前会话将结束，云端画布与素材会保留。", "Your session will end. Cloud canvases and assets will be kept.")
                        : l("将断开官方算力连接，本地画布与素材会保留。", "Your BeefTV connection will end. Local canvases and assets will be kept.")}</span>
                </div>
            ),
            okText: l("退出登录", "Sign Out"),
            cancelText: l("取消", "Cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                setAccountActionBusy(true);
                try {
                    await account.disconnect();
                } finally {
                    setAccountActionBusy(false);
                }
            },
        });
    };

    if (!connected) return <AccountLogin />;

    if (activityOpen) {
        const rawCredits = connection?.creditsBalance;
        const safeCredits = typeof rawCredits === "number" && Number.isFinite(rawCredits) ? Math.max(0, Math.round(rawCredits)) : null;
        return (
            <div className="account-balance-pane">
                <AccountActivityView
                    key={accountId || "default"}
                    creditsMode={isCreditsMode}
                    creditsPerCny={creditsPerCny || 100}
                    currency={isUSD ? "USD" : "CNY"}
                    isTeamSpace={Boolean(connection?.activeTeamId)}
                    balanceText={isCreditsMode && safeCredits !== null
                        ? l(`${safeCredits.toLocaleString("zh-CN")} 积分`, `${safeCredits.toLocaleString("en-US")} credits`)
                        : isUSD && connection?.balanceUsd
                            ? `$${connection.balanceUsd}`
                            : connection?.balanceCny ? `¥ ${connection.balanceCny}` : ""}
                    onRefreshBalance={() => void accountRef.current.refreshBalance()}
                    onBack={() => setActivityOpen(false)}
                />
            </div>
        );
    }

    return <div className="account-balance-pane">
        <AccountBalanceSummary
            name={name}
            webMode={webMode}
            plan={webMode ? cloudQuota?.plan_name : undefined}
            busy={actionBusy}
            syncFailed={balanceRefreshFailed && topUpState !== "ready"}
            onOpenActivity={() => setActivityOpen(true)}
            onOpenMembership={() => setMembershipOpen(true)}
            onSwitch={() => void handleSwitchAccount()}
            onLogout={handleLogout}
        />
        {webMode && cloudQuota ? (
            <AccountCloudQuota
                cloudQuota={cloudQuota}
                isUSD={isUSD}
                onOpenMembership={() => setMembershipOpen(true)}
            />
        ) : null}
        {webMode && serviceClosed ? (
            <section className="account-recharge account-recharge-web-card" aria-labelledby="account-recharge-title">
                <div>
                    <h3 id="account-recharge-title">{l("算力充值", "Top Up Credits")}</h3>
                    <p>{isUSD
                        ? l("在线充值暂未开放，请稍后重试。", "Card top-up is temporarily unavailable. Please try again later.")
                        : l("官网支持微信和支付宝，充值后各端同步。", "Top up on the official website — your balance syncs across Web and Desktop.")}</p>
                </div>
                {!isUSD ? (
                    <Button
                        variant="primary"
                        onClick={() => window.open(officialTopupUrl(connection?.walletUrl), "_blank", "noopener,noreferrer")}
                    >
                        {l("前往官网充值", "Go to Top Up")}
                    </Button>
                ) : null}
            </section>
        ) : (
            <section className={`account-recharge${serviceClosed ? " account-recharge-disabled" : ""}`} aria-labelledby="account-recharge-title" aria-disabled={serviceClosed || undefined}>
                <div className="account-recharge-heading">
                    <h3 id="account-recharge-title">{l("账户充值", "Top Up Account")}</h3>
                    {topUpState === "loading" ? <span>{l("正在读取充值配置…", "Loading payment options…")}</span> : serviceClosed ? <span>{l("充值维护中", "Top-up maintenance")}</span> : null}
                </div>
                {serviceClosed ? (
                    <div className="account-topup-status" role="status">
                        <span>{l("在线充值维护中，暂不可发起支付，如需充值请联系管理员或稍后再试", "Online top-up is temporarily under maintenance. Please try again later.")}</span>
                    </div>
                ) : null}
                {topUpState === "error" ? (
                    <div className="account-topup-status" role="alert">
                        <span>{l("充值配置读取失败，请重试后再发起支付", "Failed to load payment options. Please retry.")}</span>
                        <Button size="sm" onClick={() => setReloadSeq((seq) => seq + 1)}>{l("重试", "Retry")}</Button>
                    </div>
                ) : null}
                {pendingExternal && !checkoutOpen ? (
                    <div className="account-pending-order" role="status">
                        <div>
                            <strong>{currentMethodLabel} · {pendingOrder.amount.currency === "USD" ? "$" : "¥ "}{formatMoney(Number(pendingOrder.amount.value), pendingOrder.amount.currency)}</strong>
                            <span>{l(`待确认订单 ${pendingOrder.tradeNo}`, `Pending order ${pendingOrder.tradeNo}`)}</span>
                        </div>
                        <div className="account-pending-order-actions">
                            <Button variant="text" size="sm" onClick={abandonPendingOrder}>{l("放弃跟踪", "Dismiss")}</Button>
                            <Button size="sm" variant="primary" onClick={() => setCheckoutOpen(true)}>{l("继续查看", "View Order")}</Button>
                        </div>
                    </div>
                ) : null}
                {availableMethods.length > 0 ? (
                    <PaymentMethodPicker options={availableMethods} value={method} disabled={submitting || serviceClosed} onChange={(next) => {
                        if (method !== next) setCheckoutOpen(false);
                        setMethod(next);
                    }} />
                ) : null}
                <div className="account-recharge-options" role="group" aria-label={l("充值金额", "Top-up amount")}>
                    {(isCard ? usdPresets : cnyPresets).map((value) => {
                        const bonus = computeBonus(isCard ? estimateCardCredit(value) : value);
                        return (
                            <button
                                type="button"
                                key={`${currencySymbol}-${value}`}
                                disabled={submitting || serviceClosed}
                                aria-pressed={!serviceClosed && selection === value}
                                onClick={() => {
                                    if (selectedAmount !== value) setCheckoutOpen(false);
                                    if (isCard) setUsdSelection(value); else setCnySelection(value);
                                }}
                            >
                                <span>{isUSD && currencySymbol === "$" ? `$${value}` : `${currencySymbol} ${value}`}</span>
                                {isCreditsMode && creditsPerCny > 0
                                    ? (() => {
                                        const cnyVal = isCard ? estimateCardCredit(value) : value;
                                        return cnyVal > 0
                                            ? <small>{Math.round(cnyVal * creditsPerCny).toLocaleString(isEn ? "en-US" : "zh-CN")} {l("积分", "credits")}{bonus > 0 ? ` +${Math.round(bonus * creditsPerCny).toLocaleString(isEn ? "en-US" : "zh-CN")}` : ""}</small>
                                            : null;
                                    })()
                                    : bonus > 0 ? <small>{l(`+赠 ¥${bonus}`, `+¥${bonus} bonus`)}</small> : null}
                            </button>
                        );
                    })}
                    {selection === "custom" ? (
                        <label className="account-custom-amount">
                            <span aria-hidden="true">{currencySymbol}</span>
                            <input
                                type="text"
                                autoFocus
                                inputMode={isCard ? "decimal" : "numeric"}
                                aria-label={l("自定义充值金额", "Custom top-up amount")}
                                aria-invalid={Boolean(customAmount.trim()) && !validAmount}
                                title={isCard ? l(`$${usdMin}–$${usdMax}，最多两位小数`, `$${usdMin}–$${usdMax}, up to 2 decimal places`) : l(`¥${cnyMin}–¥${cnyMax}，整数`, `¥${cnyMin}–¥${cnyMax}, whole number`)}
                                value={customAmount}
                                placeholder={l(`最低 ${isCard ? usdMin : cnyMin}`, `Min ${isCard ? usdMin : cnyMin}`)}
                                disabled={submitting || serviceClosed}
                                onChange={(event) => {
                                    setCheckoutOpen(false);
                                    if (isCard) setUsdCustom(event.target.value); else setCnyCustom(event.target.value);
                                }}
                            />
                        </label>
                    ) : (
                        <button
                            type="button"
                            aria-pressed={false}
                            disabled={submitting || serviceClosed}
                            onClick={() => {
                                setCheckoutOpen(false);
                                if (isCard) setUsdSelection("custom"); else setCnySelection("custom");
                            }}
                        >
                            {l("自定义", "Custom")}
                        </button>
                    )}
                </div>
                {!pendingOrder && !checkoutOpen && orderHint && (
                    <div role="alert" className="account-topup-status">{orderHint}</div>
                )}
                {inlineOpen ? (
                    <InlinePaymentQR
                        order={pendingOrder}
                        method={method}
                        amount={selectedAmount ?? 0}
                        expired={qrExpired}
                        hint={orderHint}
                        busy={submitting}
                        onClose={closeQR}
                        onRegenerate={() => void handlePay(undefined, true)}
                    />
                ) : (
                    <div className="account-recharge-total">
                        <div>
                            {serviceClosed ? (
                                <span className="account-recharge-hint">{l("在线充值恢复后可在此选择金额", "Select an amount once top-up is back online")}</span>
                            ) : (
                                <>
                                    <span>{l("支付金额", "Amount due")}</span>
                                    <strong>{isDirectUSD && currencySymbol === "$" ? "$" : `${currencySymbol} `}{validAmount ? formatMoney(selectedAmount!, isCard ? "USD" : "CNY") : "—"}</strong>
                                    {canResumeQR ? (
                                        <span className="account-recharge-hint">
                                            {isCreditsMode && creditsPerCny > 0
                                                ? l(
                                                    `预计到账 ${Math.round(Number(pendingOrder.credit.value) * creditsPerCny).toLocaleString("zh-CN")} 积分 · ${expiryPolicyText}`,
                                                    `Estimated ${Math.round(Number(pendingOrder.credit.value) * creditsPerCny).toLocaleString("en-US")} credits`,
                                                )
                                                : l(
                                                    `预计到账 ¥ ${formatMoney(Number(pendingOrder.credit.value))}`,
                                                    `Estimated credit ¥ ${formatMoney(Number(pendingOrder.credit.value))}`,
                                                )}
                                        </span>
                                    ) : isCreditsMode && creditsPerCny > 0 && validAmount && (!isCard || estimatedCardCNY > 0) ? (
                                        <span className="account-recharge-hint">
                                            {l(
                                                `预计到账 ${Math.round((((isCard ? estimatedCardCNY : selectedAmount!) + matchedBonus) * creditsPerCny)).toLocaleString("zh-CN")} 积分 · ${expiryPolicyText}`,
                                                `Estimated ${Math.round((((isCard ? estimatedCardCNY : selectedAmount!) + matchedBonus) * creditsPerCny)).toLocaleString("en-US")} credits`,
                                            )}
                                        </span>
                                    ) : isDirectUSD && validAmount ? (
                                        <span className="account-recharge-hint">
                                            {l(`到账 $${formatMoney(selectedAmount!, "USD")}（1:1 美元余额）`, `$${formatMoney(selectedAmount!, "USD")} credited to your USD balance`)}
                                        </span>
                                    ) : isCard && estimatedCardCNY > 0 ? (
                                        <span className="account-recharge-hint">
                                            {l(`预计到账 ¥ ${formatMoney(estimatedCardCNY + matchedBonus)}`, `Estimated credit ¥ ${formatMoney(estimatedCardCNY + matchedBonus)}`)}
                                            {matchedBonus > 0 ? l(`（含赠 ¥${formatMoney(matchedBonus)}）`, ` (incl. ¥${formatMoney(matchedBonus)} bonus)`) : null}
                                        </span>
                                    ) : matchedBonus > 0 ? (
                                        <span className="account-recharge-hint">{l(`含赠送 ¥ ${formatMoney(matchedBonus)}`, `Includes ¥ ${formatMoney(matchedBonus)} bonus`)}</span>
                                    ) : null}
                                </>
                            )}
                        </div>
                        <Button
                            variant="primary"
                            ref={rechargeButton}
                            disabled={submitting || serviceClosed || pendingExternal || (!canResumeQR && (!rechargeReady || !validAmount))}
                            onClick={() => {
                                // Keep tracking a closed code until the user explicitly starts a different checkout.
                                if (showingInlineQR && !canResumeQR) abandonPendingOrder();
                                setCheckoutOpen(true);
                                if (canResumeQR) return;
                                setOrderHint("");
                                if (selectedMethodInlineQR) void handlePay();
                            }}
                        >
                            {canResumeQR ? l("继续支付", "Continue Payment") : l("充值", "Top Up")}
                        </Button>
                    </div>
                )}
            </section>
        )}
        <AccountCheckoutModal
            open={checkoutOpen && !inlineOpen}
            pendingOrder={pendingOrder}
            accountName={name}
            availableMethods={availableMethods}
            method={method}
            onMethodChange={setMethod}
            selectedMethodInlineQR={selectedMethodInlineQR}
            inAppWindowSupported={!webMode && Boolean(topUpInfo?.inAppWindowSupported)}
            isCard={isCard}
            isDirectUSD={isDirectUSD}
            currencySymbol={currencySymbol}
            selectedAmount={selectedAmount}
            validAmount={validAmount}
            estimatedCardCNY={estimatedCardCNY}
            matchedBonus={matchedBonus}
            rechargeReady={rechargeReady}
            submitting={submitting}
            checkingOrder={checkingOrder}
            orderHint={orderHint}
            currentMethodLabel={currentMethodLabel}
            onDismiss={dismissModal}
            onPay={(resumeTradeNo, replaceExpired, forceBrowser) => void handlePay(resumeTradeNo, replaceExpired, forceBrowser)}
            onReconcile={(tradeNo) => void runReconcile(tradeNo, true)}
        />
        <CloudSyncMembershipModal
            open={membershipOpen}
            onClose={() => setMembershipOpen(false)}
            onSettled={() => {
                void accountRef.current.refreshBalance();
                setCloudQuotaSeq((seq) => seq + 1);
            }}
        />
    </div>;
}
