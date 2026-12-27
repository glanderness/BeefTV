import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { Skeleton } from "@/components/ui/base/skeleton";
import {
    getBeefTVAccountActivity,
    type BeefTVActivityLotItem,
    type BeefTVActivityTab,
    type BeefTVActivityTopUpItem,
    type BeefTVActivityUsageItem,
} from "@/services/api/beeftv-connection";

type ActivityItem = BeefTVActivityUsageItem | BeefTVActivityTopUpItem | BeefTVActivityLotItem;

type Props = {
    creditsMode: boolean;
    balanceText: string;
    onBack: () => void;
};

const TAB_LABELS: Record<BeefTVActivityTab, string> = {
    usage: "消费明细",
    topups: "充值记录",
    lots: "积分有效期",
};

const EMPTY_LABELS: Record<BeefTVActivityTab, string> = {
    usage: "暂无消费记录",
    topups: "暂无充值订单",
    lots: "暂无积分批次",
};

const PAYMENT_LABELS: Record<string, string> = {
    wxpay: "微信支付",
    alipay: "支付宝",
    card: "银行卡",
    stripe: "银行卡",
};

const TOPUP_STATUS_LABELS: Record<string, string> = {
    success: "已完成",
    pending: "待支付",
    expired: "已过期",
    failed: "未完成",
};

const LOT_SOURCE_LABELS: Record<string, string> = {
    topup: "在线充值",
    bonus: "充值赠送",
    migration: "存量迁移",
    manual: "账户发放",
    admin: "账户调整",
    refund_grace: "退款缓冲",
};

const LOT_STATUS_LABELS: Record<string, string> = {
    active: "可用",
    depleted: "已用完",
    expired: "已到期",
};

export function formatActivityTimestamp(unixSeconds?: number): string {
    if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
    const d = new Date(unixSeconds * 1000);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${min}`;
}

export function formatActivityDate(unixSeconds?: number): string {
    if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
    const d = new Date(unixSeconds * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatUsageDelta(item: BeefTVActivityUsageItem, creditsMode: boolean): { text: string; tone: "debit" | "credit" | "muted" } {
    const isCredit = item.kind === "topup" || item.kind === "refund";
    const isDebit = item.kind === "consume";
    const prefix = isCredit ? "+" : isDebit ? "-" : "";
    const tone = isCredit ? "credit" : isDebit ? "debit" : "muted";
    if (creditsMode && typeof item.credits === "number") {
        return { text: `${prefix}${Math.abs(item.credits).toLocaleString("zh-CN")} 积分`, tone };
    }
    const amt = Math.abs(Number(item.amount_cny || 0));
    return { text: `${prefix}¥ ${amt.toFixed(2)}`, tone };
}

function formatTopUpAmount(item: BeefTVActivityTopUpItem, creditsMode: boolean): string {
    if (creditsMode && typeof item.credits === "number" && item.credits > 0) {
        return `+${item.credits.toLocaleString("zh-CN")} 积分`;
    }
    return `¥ ${Number(item.amount_cny || 0).toFixed(2)}`;
}

function ActivityRow({ tab, item, creditsMode }: { tab: BeefTVActivityTab; item: ActivityItem; creditsMode: boolean }) {
    if (tab === "usage") {
        const entry = item as BeefTVActivityUsageItem;
        const primary = entry.model_name?.trim() || entry.summary || "算力变动";
        const secondaryParts = [formatActivityTimestamp(entry.created_at), entry.model_name ? entry.summary : ""].filter(Boolean);
        const delta = formatUsageDelta(entry, creditsMode);
        return (
            <div className="account-activity-row">
                <div className="account-activity-row-main">
                    <span className="account-activity-row-title" title={primary}>{primary}</span>
                    <span className="account-activity-row-meta">{secondaryParts.join(" · ")}</span>
                </div>
                <div className="account-activity-row-side">
                    <span className={`account-activity-delta account-activity-delta-${delta.tone}`}>{delta.text}</span>
                </div>
            </div>
        );
    }

    if (tab === "topups") {
        const order = item as BeefTVActivityTopUpItem;
        const methodLabel = PAYMENT_LABELS[order.payment_method] || "在线支付";
        const statusLabel = TOPUP_STATUS_LABELS[order.status] || order.status;
        const secondaryParts = [formatActivityTimestamp(order.completed_at || order.created_at), order.trade_no].filter(Boolean);
        return (
            <div className="account-activity-row">
                <div className="account-activity-row-main">
                    <span className="account-activity-row-title">{methodLabel} · ¥ {Number(order.amount_cny || 0).toFixed(2)}</span>
                    <span className="account-activity-row-meta">{secondaryParts.join(" · ")}</span>
                </div>
                <div className="account-activity-row-side">
                    <span className={`account-activity-delta ${order.status === "success" ? "account-activity-delta-credit" : "account-activity-delta-muted"}`}>
                        {formatTopUpAmount(order, creditsMode)}
                    </span>
                    <span className="account-activity-row-meta">{statusLabel}</span>
                </div>
            </div>
        );
    }

    const lot = item as BeefTVActivityLotItem;
    const sourceLabel = LOT_SOURCE_LABELS[lot.source_type] || "积分批次";
    const statusLabel = LOT_STATUS_LABELS[lot.status] || lot.status;
    const expiryDate = formatActivityDate(lot.expires_at);
    const secondaryParts = [
        `发放 ${lot.total_credits.toLocaleString("zh-CN")} 积分`,
        expiryDate ? `${expiryDate} 23:59 到期` : "",
    ].filter(Boolean);
    return (
        <div className="account-activity-row">
            <div className="account-activity-row-main">
                <span className="account-activity-row-title">{sourceLabel}</span>
                <span className="account-activity-row-meta">{secondaryParts.join(" · ")}</span>
            </div>
            <div className="account-activity-row-side">
                <span className={`account-activity-delta ${lot.status === "active" ? "account-activity-delta-debit" : "account-activity-delta-muted"}`}>
                    余 {lot.remaining_credits.toLocaleString("zh-CN")} 积分
                </span>
                <span className="account-activity-row-meta">{statusLabel}</span>
            </div>
        </div>
    );
}

export function AccountActivityView({ creditsMode, balanceText, onBack }: Props) {
    const tabs: BeefTVActivityTab[] = creditsMode ? ["usage", "topups", "lots"] : ["usage", "topups"];
    const [tab, setTab] = useState<BeefTVActivityTab>("usage");
    const [items, setItems] = useState<ActivityItem[]>([]);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const abortRef = useRef<AbortController | null>(null);

    const load = useCallback(async (targetTab: BeefTVActivityTab, targetPage: number, append: boolean) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        if (append) setLoadingMore(true);
        else {
            setLoading(true);
            setError("");
        }
        try {
            const res = await getBeefTVAccountActivity<ActivityItem>(targetTab, targetPage, 20, controller.signal);
            if (controller.signal.aborted) return;
            setItems((prev) => (append ? [...prev, ...(res.items || [])] : (res.items || [])));
            setPage(res.page || targetPage);
            setHasMore(Boolean(res.hasMore));
            setError("");
        } catch (err) {
            if (controller.signal.aborted) return;
            setError(err instanceof Error ? err.message : "明细读取失败，请稍后重试");
        } finally {
            if (!controller.signal.aborted) {
                setLoading(false);
                setLoadingMore(false);
            }
        }
    }, []);

    useEffect(() => {
        void load(tab, 1, false);
        return () => abortRef.current?.abort();
    }, [tab, load]);

    const handleTabChange = (next: BeefTVActivityTab) => {
        if (next === tab) return;
        setItems([]);
        setHasMore(false);
        setTab(next);
    };

    return (
        <div className="account-activity-view">
            <div className="account-activity-header">
                <Button variant="text" onClick={onBack} icon={<ChevronLeft size={16} aria-hidden="true" />}>
                    返回账户
                </Button>
                <div className="account-activity-header-side">
                    <span className="account-activity-balance">{balanceText}</span>
                    <Button
                        variant="text"
                        aria-label="刷新明细"
                        disabled={loading || loadingMore}
                        icon={<RefreshCw size={14} className={loading ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden="true" />}
                        onClick={() => void load(tab, 1, false)}
                    />
                </div>
            </div>

            <div className="account-activity-tabs" role="tablist" aria-label="账单与用量分类">
                {tabs.map((key) => (
                    <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={tab === key}
                        className="account-activity-tab"
                        onClick={() => handleTabChange(key)}
                    >
                        {TAB_LABELS[key]}
                    </button>
                ))}
            </div>

            <section className="account-activity-list" role="tabpanel" aria-label={TAB_LABELS[tab]}>
                {loading ? (
                    <div className="account-activity-skeleton">
                        <Skeleton active paragraph={{ rows: 4 }} />
                    </div>
                ) : error ? (
                    <div className="account-activity-state" role="alert">
                        <span>{error}</span>
                        <Button size="sm" onClick={() => void load(tab, 1, false)}>重试</Button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="account-activity-state">{EMPTY_LABELS[tab]}</div>
                ) : (
                    <>
                        {items.map((item) => (
                            <ActivityRow key={`${tab}-${item.id}`} tab={tab} item={item} creditsMode={creditsMode} />
                        ))}
                        {hasMore ? (
                            <div className="account-activity-more">
                                <Button
                                    variant="text"
                                    disabled={loadingMore}
                                    onClick={() => void load(tab, page + 1, true)}
                                >
                                    {loadingMore ? "加载中…" : "加载更多"}
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </section>
        </div>
    );
}
