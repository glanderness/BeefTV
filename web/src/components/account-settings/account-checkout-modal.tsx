import { QRCode } from "@/components/ui/base/qr-code";
import { Spin } from "@/components/ui/base/spin";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType, type SVGProps } from "react";

import "./account-settings.css";
import "./account-checkout-modal.css";
import { AppModal } from "@/components/ui/product/app-modal";
import { useI18n } from "@/i18n";
import type { BeefTVTopUpCheckoutResult, BeefTVTopUpEmbedForm } from "@/services/api/beeftv-connection";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { Button } from "@/components/ui/base/buttons";

export type PaymentMethodKey = "wxpay" | "alipay" | "card";
export type PaymentMethodIcon = ComponentType<SVGProps<SVGSVGElement>>;
export type PaymentOption = { key: PaymentMethodKey; label: string; icon: PaymentMethodIcon };

export function WechatPayIcon(props: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" {...props}>
            <path d="M9.5 4C5.36 4 2 6.86 2 10.4c0 2.02 1.1 3.82 2.82 4.99l-.7 2.13 2.47-1.24c.92.26 1.9.4 2.91.4.34 0 .68-.02 1.01-.06a5.4 5.4 0 0 1-.26-1.67c0-3.2 2.96-5.78 6.62-5.78.22 0 .44.01.66.03C16.82 6.18 13.5 4 9.5 4Zm-2.6 5.2a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm5.2 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
            <path d="M16.87 10.35c-3.1 0-5.62 2.12-5.62 4.73s2.52 4.73 5.62 4.73c.72 0 1.41-.11 2.04-.32l1.86.94-.53-1.62c1.37-.9 2.26-2.24 2.26-3.73 0-2.61-2.52-4.73-5.63-4.73Zm-1.95 4.02a.82.82 0 1 1 0-1.64.82.82 0 0 1 0 1.64Zm3.9 0a.82.82 0 1 1 0-1.64.82.82 0 0 1 0 1.64Z" />
        </svg>
    );
}

export function AlipayIcon(props: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" {...props}>
            <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm5.95 14.37c-1.45-.58-3.03-1.24-4.24-1.8a11.3 11.3 0 0 1-5.16 3.07 2.86 2.86 0 0 1-3.36-2.46c-.18-1.46.97-2.79 2.83-3.04 1.38-.18 2.9.08 4.48.69a12.4 12.4 0 0 0 .93-2.2H7.7V9.4h3.58V8.12H6.9V6.88h4.38V5.5h1.5v1.38h4.35v1.24h-4.35V9.4h3.53c-.28 1.35-.73 2.6-1.35 3.68 1.18.5 2.58 1.01 4.1 1.46a8.42 8.42 0 0 1-1.11 1.83ZM8.42 13.3c-1.08.13-1.7.72-1.62 1.42.08.7.83 1.15 1.8 1.02 1.15-.15 2.26-.88 3.16-1.92-1.18-.44-2.34-.64-3.34-.52Z" />
        </svg>
    );
}

export function BankCardIcon(props: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...props}>
            <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
            <line x1="2.5" y1="10" x2="21.5" y2="10" />
            <line x1="6.5" y1="15" x2="10.5" y2="15" />
        </svg>
    );
}

const WECHAT_QR_PREFIX = "weixin://wxpay/";
const ALIPAY_ALLOWED_HOSTS = new Set([
    "openapi.alipay.com",
    "openapi.alipaydev.com",
    "openapi-sandbox.dl.alipaydev.com",
]);
const ALIPAY_FIELD_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;
const HOSTED_CARD_CHECKOUT_HOSTS = new Set([
    "app.anyway.sh",
    "pay.anyway.sh",
    "checkout.anyway.sh",
    "checkout.stripe.com",
]);

export function isSafeHostedCardCheckoutUrl(value?: string): value is string {
    if (typeof value !== "string" || !value.trim()) return false;
    let parsed: URL;
    try {
        parsed = new URL(value.trim());
    } catch {
        return false;
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) return false;
    const host = parsed.hostname.toLowerCase();
    return HOSTED_CARD_CHECKOUT_HOSTS.has(host) && (!parsed.port || parsed.port === "443");
}

/**
 * Allows hosted card checkout pages (Anyway / Stripe) and domestic BeefTV
 * same-origin / enterprise top-up launch URLs.
 */
export function isSafeTopUpCheckoutUrl(value?: string): value is string {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (isSafeHostedCardCheckoutUrl(trimmed)) return true;
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }
    if (parsed.username || parsed.password || parsed.hash) return false;
    if (parsed.pathname !== "/api/payments/enterprise/topup-launch") return false;
    const host = parsed.hostname.toLowerCase();
    const isSameOrigin = typeof window !== "undefined" && window.location?.origin
        ? parsed.origin === window.location.origin
        : false;
    if (parsed.protocol === "https:") {
        return isSameOrigin || host === "beeftv.cn" || host.endsWith(".beeftv.cn") || host === "beeftv.ai" || host.endsWith(".beeftv.ai") || isSafeLocalPreviewHost(host);
    }
    return parsed.protocol === "http:" && isSafeLocalPreviewHost(host);
}

function isSafeLocalPreviewHost(host: string): boolean {
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host === "enterprise.localhost";
}

export function isValidWeChatQRCodeUrl(value?: string): value is string {
    return typeof value === "string" && value.startsWith(WECHAT_QR_PREFIX) && value.length > WECHAT_QR_PREFIX.length && value.length <= 512 && !/[\s\uFEFF]/.test(value);
}

export function isValidAlipayQREmbedForm(raw?: BeefTVTopUpEmbedForm | null): raw is BeefTVTopUpEmbedForm {
    if (!raw || typeof raw !== "object" || typeof raw.actionUrl !== "string" || !raw.fields || typeof raw.fields !== "object" || Array.isArray(raw.fields)) {
        return false;
    }
    let parsed: URL;
    try {
        parsed = new URL(raw.actionUrl.trim());
    } catch {
        return false;
    }
    if (parsed.username || parsed.password || parsed.hash) return false;
    const host = parsed.hostname.toLowerCase();
    const port = parsed.port;
    const isOfficial = parsed.protocol === "https:" && (!port || port === "443") && parsed.pathname === "/gateway.do" && parsed.searchParams.get("charset")?.toLowerCase() === "utf-8" && ALIPAY_ALLOWED_HOSTS.has(host);
    const isLocalPreview = (parsed.protocol === "http:" || parsed.protocol === "https:") && isSafeLocalPreviewHost(host) && parsed.pathname === "/api/preview/checkout";
    if (!isOfficial && !isLocalPreview) return false;

    const entries = Object.entries(raw.fields);
    if (entries.length === 0 || entries.length > 32) return false;
    for (const [key, value] of entries) {
        if (!ALIPAY_FIELD_KEY_RE.test(key) || typeof value !== "string" || value.length > 8192 || value.includes("\0")) {
            return false;
        }
    }
    if (raw.fields.method !== "alipay.trade.page.pay" ||
        raw.fields.sign_type !== "RSA2" ||
        !raw.fields.app_id?.trim() ||
        !raw.fields.sign?.trim() ||
        !raw.fields.biz_content?.trim()) {
        return false;
    }
    try {
        const biz = JSON.parse(raw.fields.biz_content) as Record<string, unknown>;
        if (!biz || typeof biz !== "object" || Array.isArray(biz)) return false;
        if (typeof biz.qr_pay_mode !== "string" || biz.qr_pay_mode.trim() !== "4") return false;
        const width = typeof biz.qrcode_width === "number" ? biz.qrcode_width : Number.parseInt(String(biz.qrcode_width ?? "").trim(), 10);
        if (!Number.isInteger(width) || width < 120 || width > 400) return false;
    } catch {
        return false;
    }
    return true;
}

function formatMoney(value: number, currency = "CNY") {
    return value.toLocaleString(currency === "USD" ? "en-US" : "zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function AlipayQREmbedFrame({ form, tradeNo }: { form: BeefTVTopUpEmbedForm; tradeNo: string }) {
    const { l } = useI18n();
    const formRef = useRef<HTMLFormElement | null>(null);
    const submittedRef = useRef(false);
    const [loaded, setLoaded] = useState(false);
    const frameName = `beeftv-desktop-alipay-qr-${tradeNo.replace(/[^A-Za-z0-9_-]/g, "")}`;
    const frameSize = typeof form.width === "number" && form.width >= 120 && form.width <= 400 ? form.width : 184;

    useEffect(() => {
        submittedRef.current = true;
        setLoaded(false);
        if (formRef.current) {
            const nativeSubmit = window.HTMLFormElement?.prototype?.submit;
            if (typeof nativeSubmit === "function") {
                nativeSubmit.call(formRef.current);
            } else {
                formRef.current.submit();
            }
        }
    }, [form, tradeNo]);

    const handleFrameLoad = (event: React.SyntheticEvent<HTMLIFrameElement>) => {
        if (!submittedRef.current) return;
        try {
            if (event.currentTarget.contentWindow?.location?.href === "about:blank") {
                return;
            }
        } catch {
            // Cross-origin Alipay document throws SecurityError on location access, meaning load succeeded.
        }
        setLoaded(true);
    };

    return (
        <div className="account-checkout-qr-embed-wrap">
            {!loaded ? <span className="account-checkout-qr-loading" aria-live="polite">{l("正在加载二维码…", "Loading QR code…")}</span> : null}
            <iframe
                name={frameName}
                title={l("支付宝支付二维码", "Alipay QR code")}
                className="account-checkout-qr-iframe"
                style={{ width: frameSize, height: frameSize, flexShrink: 0, transform: "scale(" + Math.min(1, 184 / frameSize) + ")" }}
                sandbox="allow-scripts allow-forms allow-same-origin"
                referrerPolicy="no-referrer"
                scrolling="no"
                onLoad={handleFrameLoad}
            />
            <form
                ref={formRef}
                method="POST"
                action={form.actionUrl}
                target={frameName}
                acceptCharset="utf-8"
                className="account-checkout-qr-form"
            >
                {Object.entries(form.fields).map(([key, value]) => (
                    <input key={key} type="hidden" name={key} value={value} />
                ))}
            </form>
        </div>
    );
}

export function PaymentMethodPicker({ options, value, onChange, disabled }: { disabled?: boolean; options: readonly PaymentOption[]; value: PaymentMethodKey; onChange: (value: PaymentMethodKey) => void }) {
    const { l } = useI18n();
    return <div className="account-payment-methods" role="group" aria-label={l("支付方式", "Payment method")}>
        {options.map(({ key, label, icon: Icon }) => (
            <button type="button" key={key} disabled={disabled} aria-pressed={value === key} onClick={() => onChange(key)}>
                <Icon aria-hidden="true" /><span>{label}</span>
            </button>
        ))}
    </div>;
}

type AccountCheckoutModalProps = {
    open: boolean;
    pendingOrder: BeefTVTopUpCheckoutResult | null;
    accountName: string;
    availableMethods: readonly PaymentOption[];
    method: PaymentMethodKey;
    onMethodChange: (value: PaymentMethodKey) => void;
    selectedMethodInlineQR: boolean;
    inAppWindowSupported: boolean;
    isCard: boolean;
    isDirectUSD?: boolean;
    currencySymbol: string;
    selectedAmount: number | null;
    validAmount: boolean;
    estimatedCardCNY: number;
    matchedBonus: number;
    rechargeReady: boolean;
    submitting: boolean;
    checkingOrder: boolean;
    orderHint: string;
    currentMethodLabel: string;
    onDismiss: () => void;
    onPay: (resumeTradeNo?: string, replaceExpired?: boolean, forceBrowser?: boolean) => void;
    onReconcile: (tradeNo: string) => void;
};

type InlinePaymentProps = {
    order: BeefTVTopUpCheckoutResult | null;
    method: PaymentMethodKey;
    amount: number;
    expired: boolean;
    hint: string;
    busy: boolean;
    onClose: () => void;
    onRegenerate: () => void;
};

function remainingQRSeconds(expiresAt: number) {
    return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

function QRCountdown({ expiresAt }: { expiresAt: number }) {
    const { l } = useI18n();
    const [remaining, setRemaining] = useState(() => remainingQRSeconds(expiresAt));

    useEffect(() => {
        const timer = window.setInterval(() => setRemaining(remainingQRSeconds(expiresAt)), 1000);
        return () => window.clearInterval(timer);
    }, [expiresAt]);

    const minutes = String(Math.floor(remaining / 60)).padStart(2, "0");
    const seconds = String(remaining % 60).padStart(2, "0");
    return <p role="timer" className="account-checkout-countdown">{l(`剩余 ${minutes}:${seconds}`, `Expires in ${minutes}:${seconds}`)}</p>;
}

export function InlinePaymentQR({
    order, method, amount, expired, hint, busy,
    onClose, onRegenerate,
}: InlinePaymentProps) {
    const { l } = useI18n();
    const panel = useRef<HTMLDivElement>(null);
    const channel = order?.paymentMethod ?? method;
    const name = channel === "alipay" ? l("支付宝", "Alipay") : l("微信", "WeChat Pay");
    const expiresAt = order?.qrExpiresAt ? Date.parse(order.qrExpiresAt) : Number.NaN;
    const status = !order
        ? l("正在获取付款码…", "Loading QR code…")
        : expired
            ? l(`${name}付款码已过期`, `${name} QR code expired`)
            : hint;

    useEffect(() => {
        const element = panel.current;
        element?.querySelector("button")?.focus({ preventScroll: true });
        element?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }, []);

    return (
        <div
            ref={panel}
            className="account-inline-payment account-checkout-content"
            role="region"
            aria-label={l(`${name}扫码支付`, `Scan to pay with ${name}`)}
            onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                onClose();
            }}
        >
            <div className="account-payment-code">
                <button type="button" aria-label={l("关闭二维码", "Close QR code")} className="account-payment-close" onClick={onClose}>
                    <X size={15} aria-hidden />
                </button>
                {!order ? (
                    <div className="account-checkout-qr-placeholder"><Spin /></div>
                ) : expired ? (
                    <div className="account-checkout-qr-placeholder">
                        <Button loading={busy} onClick={onRegenerate}>{l("重新生成二维码", "Generate New QR Code")}</Button>
                    </div>
                ) : (
                    <div key={order.tradeNo} className="account-checkout-qr-box">
                        {channel === "wxpay" && isValidWeChatQRCodeUrl(order.qrCodeUrl) ? (
                            <div role="img" aria-label={l("微信支付二维码", "WeChat Pay QR code")}>
                                <QRCode type="svg" bordered={false} value={order.qrCodeUrl} size={184} bgColor="#ffffff" color="#111111" errorLevel="M" style={{ padding: 0, border: 0 }} />
                            </div>
                        ) : channel === "alipay" && isValidAlipayQREmbedForm(order.qrEmbed) ? (
                            <AlipayQREmbedFrame form={order.qrEmbed} tradeNo={order.tradeNo} />
                        ) : null}
                    </div>
                )}
            </div>
            <div className="account-checkout-receipt">
                <span>{l(`${name}扫码支付`, `Pay with ${name}`)}</span>
                <strong>¥ {formatMoney(order ? Number(order.amount.value) : amount)}</strong>
                {!expired && Number.isFinite(expiresAt) && (
                    <QRCountdown key={expiresAt} expiresAt={expiresAt} />
                )}
                {status && <p role="status">{status}</p>}
                {expired && hint && <p role="status">{hint}</p>}
            </div>
        </div>
    );
}

export function AccountCheckoutModal(props: AccountCheckoutModalProps) {
    const {
        open, pendingOrder, accountName, availableMethods, method, onMethodChange,
        selectedMethodInlineQR, inAppWindowSupported, isCard, isDirectUSD = false, currencySymbol, selectedAmount, validAmount,
        estimatedCardCNY, matchedBonus, rechargeReady, submitting, checkingOrder,
        orderHint, currentMethodLabel, onDismiss, onPay, onReconcile,
    } = props;

    const { l } = useI18n();
    const webMode = isWebWorkspaceMode();
    const showingWaitingOrder = pendingOrder !== null;
    const showingInAppWindow = showingWaitingOrder && pendingOrder.checkoutMode === "in_app_window";
    const modalTitle = showingWaitingOrder ? l("等待支付确认", "Waiting for Payment") : l("确认充值", "Confirm Top-Up");

    const confirmHint = !validAmount
        ? l("请返回修改充值金额", "Go back to adjust the amount")
        : selectedMethodInlineQR
            ? (method === "alipay" ? l("下一步使用支付宝扫码", "Scan with Alipay in the next step") : l("下一步使用微信扫码", "Scan with WeChat Pay in the next step"))
            : inAppWindowSupported
                ? l("将在应用内打开收银台", "Checkout opens in an in-app window")
                : webMode
                    ? l("将在新窗口打开收银台", "Checkout opens in a new tab")
                    : l("将在系统浏览器打开收银台", "Checkout opens in your browser");
    const waitingDefaultHint = !pendingOrder?.opened
        ? pendingOrder?.openError || l("收银台未打开，请重新打开支付页", "Checkout didn't open. Please click Open Checkout Page.")
        : l("等待付款，到账后自动更新余额", "Waiting for payment. Your balance updates automatically once confirmed.");
    const estimate = isDirectUSD ? (selectedAmount ?? 0) : isCard ? estimatedCardCNY : selectedAmount ?? 0;
    const pendingCurrency = pendingOrder?.amount.currency === "USD" ? "USD" : "CNY";
    const pendingCreditCurrency = pendingOrder?.credit.currency === "USD" ? "USD" : "CNY";
    const payment = showingWaitingOrder
        ? (pendingCurrency === "USD" ? (isDirectUSD ? "$" : "$ ") : "¥ ") + formatMoney(Number(pendingOrder.amount.value), pendingCurrency)
        : (currencySymbol === "$" ? (isDirectUSD ? "$" : "$ ") : "¥ ") + (validAmount ? formatMoney(selectedAmount!, isDirectUSD ? "USD" : "CNY") : "—");
    const safePendingCheckoutUrl = pendingOrder && isSafeTopUpCheckoutUrl(pendingOrder.checkoutUrl) ? pendingOrder.checkoutUrl : "";

    return (
        <AppModal
            open={open}
            title={modalTitle}
            variant="confirm"
            width={420}
            closable={!submitting}
            className="account-checkout-modal"
            onCancel={onDismiss}
            footer={showingWaitingOrder ? (
                <div className="account-checkout-actions">
                    <Button variant="text" disabled={submitting} onClick={onDismiss}>{l("稍后查看", "Check Later")}</Button>
                    <Button variant="primary" loading={checkingOrder} disabled={submitting} onClick={() => onReconcile(pendingOrder.tradeNo)}>{l("我已完成支付", "I've Completed Payment")}</Button>
                </div>
            ) : (
                <div className="account-checkout-actions">
                    <Button variant="text" disabled={submitting} onClick={onDismiss}>{l("返回修改", "Back")}</Button>
                    <Button variant="primary" loading={submitting} disabled={!rechargeReady || !validAmount} onClick={() => onPay()}>{l("立即支付", "Continue to Checkout")}</Button>
                </div>
            )}
        >
            <div className="account-checkout-content">
                <div className="account-checkout-amount">
                    <span>{l("支付金额", "Amount due")}</span>
                    <strong>{payment}</strong>
                </div>
                <dl>
                    <div><dt>{l("充值账户", "Account")}</dt><dd>{accountName}</dd></div>
                    {showingWaitingOrder ? (
                        <>
                            <div><dt>{l("支付方式", "Payment method")}</dt><dd>{currentMethodLabel}</dd></div>
                            <div>
                                <dt>{l("到账额度", "Credits added")}</dt>
                                <dd>
                                    {pendingCreditCurrency === "USD"
                                        ? `$${formatMoney(Number(pendingOrder.credit.value), "USD")}`
                                        : `¥ ${formatMoney(Number(pendingOrder.credit.value), "CNY")}`}
                                </dd>
                            </div>
                            <div><dt>{l("充值单号", "Order ID")}</dt><dd>{pendingOrder.tradeNo}</dd></div>
                        </>
                    ) : validAmount && estimate > 0 ? (
                        <div>
                            <dt>{l("预计到账", "Estimated credit")}</dt>
                            <dd>
                                {!isDirectUSD && matchedBonus > 0 && <small>{l(`含赠 ¥${formatMoney(matchedBonus)}`, `Incl. ¥${formatMoney(matchedBonus)} bonus`)}</small>}
                                {isDirectUSD
                                    ? `$${formatMoney(estimate, "USD")}`
                                    : `¥ ${formatMoney(estimate + matchedBonus, "CNY")}`}
                            </dd>
                        </div>
                    ) : null}
                </dl>
                {!showingWaitingOrder && (
                    <PaymentMethodPicker options={availableMethods} value={method} onChange={onMethodChange} disabled={submitting} />
                )}
                <p role="status">{orderHint || (showingWaitingOrder ? waitingDefaultHint : confirmHint)}</p>
                {showingWaitingOrder && (
                    <div className="account-checkout-reopen">
                        {showingInAppWindow ? (
                            <>
                                <Button variant="text" loading={submitting} onClick={() => onPay(pendingOrder.tradeNo)}>
                                    {l("重新打开支付窗口", "Reopen Checkout Window")}
                                </Button>
                                <Button variant="text" loading={submitting} onClick={() => onPay(pendingOrder.tradeNo, false, true)}>
                                    {l("在系统浏览器中打开", "Open in Browser")}
                                </Button>
                            </>
                        ) : pendingOrder.checkoutMode === "inline_qr" ? (
                            <Button variant="text" loading={submitting} onClick={() => onPay(pendingOrder.tradeNo, false, true)}>
                                {webMode ? l("在新窗口打开支付页", "Open Checkout Page") : l("在系统浏览器中打开", "Open in Browser")}
                            </Button>
                        ) : webMode && safePendingCheckoutUrl ? (
                            <Button variant="text" onClick={() => window.open(safePendingCheckoutUrl, "_blank", "noopener,noreferrer")}>
                                {l("打开支付页", "Open Checkout Page")}
                            </Button>
                        ) : (
                            <Button variant="text" loading={submitting} onClick={() => onPay(pendingOrder.tradeNo)}>
                                {l("重新打开支付页", "Reopen Checkout Page")}
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </AppModal>
    );
}
