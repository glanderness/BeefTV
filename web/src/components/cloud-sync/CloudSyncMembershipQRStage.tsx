import { QRCode } from "@/components/ui/base/qr-code";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
    AlipayQREmbedFrame,
    isSafeHostedCardCheckoutUrl,
    isValidAlipayQREmbedForm,
    isValidWeChatQRCodeUrl,
} from "@/components/account-settings/account-checkout-modal";
import { useI18n } from "@/i18n";
import { getBeefTVConnectionEpoch } from "@/services/api/beeftv-connection";
import {
    getBeefTVMembershipOrderStatus,
    reconcileBeefTVMembershipOrder,
    type BeefTVMembershipCheckoutResult,
    type BeefTVMembershipOrder,
} from "@/services/api/beeftv-membership";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";

// 用途：桌面端与网页版云同步会员单笔订单扫码/托管卡支付、倒计时、宽限期轮询与手动查单阶段。
// 挂载约定：由父组件按 key={result.tradeNo} 挂载，卸载或切换订单时自动中止所有在途请求与定时器。

const STATUS_POLL_INTERVAL_MS = 3_000;
const STATUS_GRACE_WINDOW_MS = 30_000;
const AUTO_RECONCILE_INITIAL_DELAY_MS = 20_000;
const AUTO_RECONCILE_GRACE_WINDOW_MS = 15_000;
const AUTO_RECONCILE_DEFAULT_RETRY_SEC = 20;

export type MembershipQRStageProps = {
    action: "subscribe" | "add_seats";
    currency?: "USD" | "CNY";
    result: BeefTVMembershipCheckoutResult;
    fallbackTargetTeamId?: string;
    onBack: () => void;
    onClose: () => void;
    onSettled: (targetTeamId?: string) => void;
};

type ServerOrderStatus = "pending" | "success" | "expired" | "failed";

function formatCountdown(sec: number): string {
    const safe = Math.max(0, Math.floor(sec));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function resolveSettledMembershipTeamId(
    order: BeefTVMembershipOrder | null | undefined,
    fallbackTargetTeamId?: string,
): string | undefined {
    const createdTeam = order?.created_team_public_id?.trim();
    if (createdTeam) return createdTeam;
    const existingTeam = order?.team_public_id?.trim();
    if (existingTeam) return existingTeam;
    if (order?.plan_code === "pro") return "";
    return fallbackTargetTeamId;
}

export function CloudSyncMembershipQRStage({
    action,
    currency,
    result,
    fallbackTargetTeamId,
    onBack,
    onClose,
    onSettled,
}: MembershipQRStageProps) {
    const { l } = useI18n();
    const isUSD = String(currency || result.currency || "").toUpperCase() === "USD";
    const isCard = result.paymentMethod === "anyway_card";
    const isWeChat = result.paymentMethod === "wechat_native";
    const safeCheckoutUrl = isCard && isSafeHostedCardCheckoutUrl(result.checkoutUrl) ? result.checkoutUrl : "";
    const priceLabel = isUSD && result.amountUsd ? `$${result.amountUsd}` : `¥${result.amountCny}`;

    const [serverStatus, setServerStatus] = useState<ServerOrderStatus>("pending");
    const [countdownSec, setCountdownSec] = useState<number>(() => {
        const parsed = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
        const deadlineMs = Number.isFinite(parsed) ? parsed : Date.now() + (isCard ? 600_000 : 180_000);
        return Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
    });
    const [checkingOrder, setCheckingOrder] = useState(false);
    const [checkError, setCheckError] = useState("");
    const [popupBlocked, setPopupBlocked] = useState(false);

    const mountedRef = useRef(true);
    const autoOpenedRef = useRef(false);
    const epochRef = useRef(getBeefTVConnectionEpoch());
    const settledRef = useRef(false);
    const onSettledRef = useRef(onSettled);
    const fallbackTeamRef = useRef(fallbackTargetTeamId);
    const manualAbortRef = useRef<AbortController | null>(null);
    const reconcileBusyRef = useRef(false);

    useEffect(() => {
        if (!isCard || !safeCheckoutUrl || autoOpenedRef.current) return;
        autoOpenedRef.current = true;
        if (typeof window !== "undefined" && typeof window.open === "function") {
            const win = window.open(safeCheckoutUrl, "_blank", "noopener,noreferrer");
            if (!win) {
                setPopupBlocked(true);
            }
        }
    }, [isCard, safeCheckoutUrl]);

    useEffect(() => {
        onSettledRef.current = onSettled;
    }, [onSettled]);

    useEffect(() => {
        fallbackTeamRef.current = fallbackTargetTeamId;
    }, [fallbackTargetTeamId]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            manualAbortRef.current?.abort();
            manualAbortRef.current = null;
        };
    }, []);

    const markSettled = useCallback((order?: BeefTVMembershipOrder | null) => {
        if (!mountedRef.current) return;
        setServerStatus("success");
        setCheckError("");
        if (!settledRef.current) {
            settledRef.current = true;
            const resolvedTeamId = resolveSettledMembershipTeamId(order ?? result.order, fallbackTeamRef.current);
            onSettledRef.current(resolvedTeamId);
        }
    }, [result.order]);

    // Countdown tick updates visual QR expiry only; authoritative terminal status comes from server.
    useEffect(() => {
        if (serverStatus !== "pending") return;
        const parsed = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
        const deadlineMs = Number.isFinite(parsed) ? parsed : Date.now() + 180_000;
        const tick = () => {
            const left = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
            setCountdownSec(left);
        };
        tick();
        const timer = window.setInterval(tick, 1000);
        return () => window.clearInterval(timer);
    }, [result.expiresAt, serverStatus]);

    // Recursive status polling + delayed fallback reconcile (continues through +30s grace window
    // after local QR countdown hits 0 so late callbacks still settle automatically).
    useEffect(() => {
        if (serverStatus !== "pending") return;
        const parsed = result.expiresAt ? Date.parse(result.expiresAt) : NaN;
        const deadlineMs = Number.isFinite(parsed) ? parsed : Date.now() + 180_000;

        let cancelled = false;
        let statusTimer: number | null = null;
        let reconcileTimer: number | null = null;
        let statusInFlight = false;
        const pollAbort = new AbortController();

        const scheduleStatus = (delayMs: number) => {
            if (cancelled || settledRef.current) return;
            if (statusTimer !== null) window.clearTimeout(statusTimer);
            statusTimer = window.setTimeout(() => void runStatusPoll(), delayMs);
        };

        const runStatusPoll = async () => {
            if (cancelled || settledRef.current || statusInFlight) return;
            if (epochRef.current !== getBeefTVConnectionEpoch()) return;
            if (Date.now() > deadlineMs + STATUS_GRACE_WINDOW_MS) return;
            statusInFlight = true;
            try {
                const res = await getBeefTVMembershipOrderStatus(result.tradeNo, pollAbort.signal);
                if (cancelled || !mountedRef.current || epochRef.current !== getBeefTVConnectionEpoch()) return;
                if (res.settled || res.status === "success") {
                    markSettled(res.order);
                    return;
                }
                if (res.status === "expired" || res.status === "failed") {
                    setServerStatus(res.status);
                    return;
                }
            } catch {
                // Silent retry on transient network error during background polling.
            } finally {
                statusInFlight = false;
            }
            if (!cancelled && !settledRef.current && Date.now() <= deadlineMs + STATUS_GRACE_WINDOW_MS) {
                scheduleStatus(STATUS_POLL_INTERVAL_MS);
            }
        };

        const scheduleFallbackReconcile = (delayMs: number) => {
            if (cancelled || settledRef.current) return;
            if (reconcileTimer !== null) window.clearTimeout(reconcileTimer);
            reconcileTimer = window.setTimeout(() => void runFallbackReconcile(), delayMs);
        };

        const runFallbackReconcile = async () => {
            if (cancelled || settledRef.current) return;
            if (epochRef.current !== getBeefTVConnectionEpoch()) return;
            if (Date.now() > deadlineMs + AUTO_RECONCILE_GRACE_WINDOW_MS) return;
            if (reconcileBusyRef.current) {
                scheduleFallbackReconcile(AUTO_RECONCILE_DEFAULT_RETRY_SEC * 1000);
                return;
            }
            reconcileBusyRef.current = true;
            let nextDelayMs = AUTO_RECONCILE_DEFAULT_RETRY_SEC * 1000;
            try {
                const res = await reconcileBeefTVMembershipOrder(result.tradeNo, pollAbort.signal);
                if (cancelled || !mountedRef.current || epochRef.current !== getBeefTVConnectionEpoch()) return;
                if (res.settled || res.status === "success") {
                    markSettled(res.order);
                    return;
                }
                if (res.status === "expired" || res.status === "failed") {
                    setServerStatus(res.status);
                    return;
                }
                if (typeof res.retryAfter === "number" && res.retryAfter > 0) {
                    nextDelayMs = Math.max(AUTO_RECONCILE_DEFAULT_RETRY_SEC, res.retryAfter) * 1000;
                }
            } catch {
                nextDelayMs = AUTO_RECONCILE_DEFAULT_RETRY_SEC * 1000;
            } finally {
                reconcileBusyRef.current = false;
            }
            if (!cancelled && !settledRef.current && Date.now() <= deadlineMs + AUTO_RECONCILE_GRACE_WINDOW_MS) {
                scheduleFallbackReconcile(nextDelayMs);
            }
        };

        scheduleStatus(STATUS_POLL_INTERVAL_MS);
        scheduleFallbackReconcile(AUTO_RECONCILE_INITIAL_DELAY_MS);

        const triggerImmediatePoll = () => {
            if (document.visibilityState === "visible") {
                void runStatusPoll();
            }
        };
        window.addEventListener("focus", triggerImmediatePoll);
        document.addEventListener("visibilitychange", triggerImmediatePoll);

        return () => {
            cancelled = true;
            pollAbort.abort();
            if (statusTimer !== null) window.clearTimeout(statusTimer);
            if (reconcileTimer !== null) window.clearTimeout(reconcileTimer);
            window.removeEventListener("focus", triggerImmediatePoll);
            document.removeEventListener("visibilitychange", triggerImmediatePoll);
        };
    }, [result.tradeNo, result.expiresAt, serverStatus, markSettled]);

    const handleManualReconcile = useCallback(async () => {
        if (reconcileBusyRef.current || settledRef.current) return;
        reconcileBusyRef.current = true;
        manualAbortRef.current?.abort();
        const controller = new AbortController();
        manualAbortRef.current = controller;
        setCheckingOrder(true);
        setCheckError("");
        try {
            const res = await reconcileBeefTVMembershipOrder(result.tradeNo, controller.signal);
            if (!mountedRef.current || controller.signal.aborted || epochRef.current !== getBeefTVConnectionEpoch()) {
                return;
            }
            if (res.settled || res.status === "success") {
                markSettled(res.order);
            } else if (res.status === "expired" || res.status === "failed") {
                setServerStatus(res.status);
                setCheckError(
                    res.status === "failed"
                        ? l("订单支付失败，请返回重新发起支付。", "Payment failed. Please go back and try again.")
                        : l("该订单已过期且未查到已付记录，请返回重新发起支付。", "This order has expired with no payment recorded. Please start a new checkout."),
                );
            } else {
                setCheckError(res.message || l("暂未查询到支付完成结果，请确认支付后再试。", "Payment confirmation not received yet. Please complete checkout and try again."));
            }
        } catch (err) {
            if (controller.signal.aborted || !mountedRef.current) return;
            setCheckError(err instanceof Error ? err.message : l("查单失败，请稍后重试。", "Failed to check order status. Please try again."));
        } finally {
            if (manualAbortRef.current === controller) manualAbortRef.current = null;
            reconcileBusyRef.current = false;
            if (mountedRef.current) setCheckingOrder(false);
        }
    }, [result.tradeNo, markSettled, l]);

    const qrExpired = serverStatus === "expired" || serverStatus === "failed" || countdownSec <= 0;

    if (serverStatus === "success") {
        return (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
                <CheckCircle2 className="size-11" style={{ color: "var(--status-success)" }} aria-hidden="true" />
                <div className="text-base font-semibold" style={{ color: "var(--user-ink)" }}>
                    {action === "add_seats"
                        ? l("支付成功，团队席位已扩容", "Payment confirmed — team seats added")
                        : l("支付成功，云同步会员已生效", "Payment confirmed — your plan is now active")}
                </div>
                <div className="text-xs tabular-nums" style={{ color: "var(--user-ink-muted)" }}>
                    {result.description} · {l(`实付 ${priceLabel}`, `Paid ${priceLabel}`)}
                </div>
                <Button variant="primary" onClick={onClose} className="mt-2">
                    {l("完成并返回云同步", "Done")}
                </Button>
            </div>
        );
    }

    if (isCard) {
        return (
            <div className="flex flex-col items-center gap-3 py-3 text-center">
                <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                    {result.description}
                </div>
                <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--user-ink)" }}>
                    {priceLabel}
                </div>
                <div
                    className="flex w-full max-w-[380px] flex-col items-center gap-2.5 rounded-xl border p-4"
                    style={{ background: "var(--user-surface-muted)", borderColor: "var(--user-border)" }}
                >
                    <p className="text-sm font-medium" style={{ color: "var(--user-ink)" }}>
                        {qrExpired
                            ? serverStatus === "failed"
                                ? l("订单支付失败，请返回重新发起支付。", "Payment failed. Go back to start a new checkout.")
                                : l("本次支付已超时，请返回重新发起支付。", "This checkout session expired. Go back to start a new checkout.")
                            : popupBlocked
                                ? l("浏览器拦截了新标签页，请点击下方按钮打开收银台。", "Your browser blocked the checkout tab. Click below to open it.")
                                : l("已在新的浏览器标签页打开安全收银台。", "Secure checkout opened in a new browser tab.")}
                    </p>
                    {safeCheckoutUrl && !qrExpired ? (
                        <>
                            <span className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                                {l("未自动打开？", "Didn't open automatically?")}
                            </span>
                            <Button
                                variant="default"
                                icon={<ExternalLink size={14} aria-hidden="true" />}
                                onClick={() => window.open(safeCheckoutUrl, "_blank", "noopener,noreferrer")}
                            >
                                {l("打开收银台", "Open Checkout Page")}
                            </Button>
                        </>
                    ) : null}
                    {!qrExpired && countdownSec > 0 ? (
                        <span className="text-xs tabular-nums" style={{ color: "var(--user-ink-muted)" }}>
                            {l(`剩余 ${formatCountdown(countdownSec)}`, `Session expires in ${formatCountdown(countdownSec)}`)}
                        </span>
                    ) : null}
                </div>
                <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                    <div>{l(`订单号：${result.tradeNo}`, `Order ID: ${result.tradeNo}`)}</div>
                    <div>
                        {isUSD
                            ? l("支付成功后自动开通（通常 1 分钟内生效），与美元余额分开。", "Already paid? Status usually updates within a minute. Billed separately from your USD balance.")
                            : l("支付成功后自动开通，不扣减算力余额", "Activates automatically after payment — separate from your credits balance.")}
                    </div>
                </div>

                {checkError ? <Callout tone="error" title={checkError} className="w-full text-left" /> : null}

                <div className="mt-1 flex items-center gap-2.5">
                    <Button onClick={onBack}>
                        {qrExpired ? l("重新发起支付", "Start Over") : l("更换方案", "Change Plan")}
                    </Button>
                    <Button variant="primary" loading={checkingOrder} onClick={() => void handleManualReconcile()}>
                        {l("查询支付状态", "Check Payment Status")}
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col items-center gap-3 py-2 text-center">
            <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                {result.description}
            </div>
            <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--user-ink)" }}>
                {priceLabel}
            </div>

            <div
                className="flex min-h-[216px] min-w-[216px] items-center justify-center rounded-xl border p-3"
                style={{ background: "#ffffff", borderColor: "var(--user-border)" }}
            >
                {qrExpired ? (
                    <div className="max-w-[184px] text-xs" style={{ color: "var(--user-ink-muted)" }}>
                        {serverStatus === "failed"
                            ? l("订单支付失败，请返回重新生成付款码；如已扣款可点下方立即查单。", "Payment failed. Go back to generate a new QR code, or check status if you were charged.")
                            : l("二维码已过期，请返回重新生成付款码；如刚完成扫码可点下方立即查单。", "QR code expired. Go back to generate a new one, or check status if you just paid.")}
                    </div>
                ) : isWeChat && isValidWeChatQRCodeUrl(result.qrCodeUrl) ? (
                    <QRCode
                        type="svg"
                        bordered={false}
                        value={result.qrCodeUrl}
                        size={192}
                        bgColor="#ffffff"
                        color="#111111"
                        errorLevel="M"
                    />
                ) : !isWeChat && isValidAlipayQREmbedForm(result.qrEmbed) ? (
                    <AlipayQREmbedFrame
                        key={result.tradeNo}
                        form={result.qrEmbed}
                        tradeNo={result.tradeNo}
                    />
                ) : (
                    <div className="max-w-[184px] text-xs" style={{ color: "var(--status-danger)" }}>
                        {l("二维码信息异常，请返回重新生成付款码。", "Invalid QR code data. Go back to generate a new one.")}
                    </div>
                )}
            </div>

            <div className="text-sm font-medium tabular-nums" style={{ color: "var(--user-ink)" }}>
                {isWeChat ? l("请使用微信扫一扫完成支付", "Scan with WeChat to pay") : l("请使用支付宝扫一扫完成支付", "Scan with Alipay to pay")}
                {!qrExpired && countdownSec > 0 ? l(` · 剩余 ${formatCountdown(countdownSec)}`, ` · Expires in ${formatCountdown(countdownSec)}`) : ""}
            </div>
            <div className="text-xs" style={{ color: "var(--user-ink-muted)" }}>
                <div>{l(`订单号：${result.tradeNo}`, `Order ID: ${result.tradeNo}`)}</div>
                <div>{l("支付成功后自动开通，不扣减个人算力余额", "Activates automatically after payment — separate from your credits balance.")}</div>
            </div>

            {checkError ? <Callout tone="error" title={checkError} className="w-full text-left" /> : null}

            <div className="mt-1 flex items-center gap-2.5">
                <Button onClick={onBack}>
                    {qrExpired ? l("重新生成付款码", "Generate New QR Code") : l("更换支付方式", "Change Payment Method")}
                </Button>
                <Button variant="primary" loading={checkingOrder} onClick={() => void handleManualReconcile()}>
                    {l("我已付款，立即查单", "I've Completed Payment")}
                </Button>
            </div>
        </div>
    );
}
