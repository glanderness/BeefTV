import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { Skeleton } from "@/components/ui/base/skeleton";
import { formatBizExpiryDate } from "./account-workspace-space-card";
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
    isTeamSpace?: boolean;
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
    anyway: "国际银行卡",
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

function safeMoney(raw?: string | number): string {
    const num = Number(raw ?? 0);
    return Number.isFinite(num) ? Math.abs(num).toFixed(2) : "0.00";
}

export function formatActivityTimestamp(unixSeconds?: number): string {
    if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
    const d = new Date(unixSeconds * 1000);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${min}`;
}

export function formatUsageDelta(item: BeefTVActivityUsageItem, creditsMode: boolean): { text: string; tone: "debit" | "credit" | "muted" } {
    if (item.kind === "error") {
        return { text: "未扣费", tone: "muted" };
    }
    const rawValue = creditsMode ? Number(item.credits ?? 0) : Number(item.amount_cny ?? 0);
    const isCredit = item.kind === "topup" || item.kind === "refund" || (item.kind === "system" && rawValue > 0);
    const isDebit = item.kind === "consume" || (item.kind === "system" && rawValue < 0);
    const prefix = isCredit ? "+" : isDebit ? "-" : "";
    const tone = isCredit ? "credit" : isDebit ? "debit" : "muted";
    if (creditsMode) {
        const val = Number.isFinite(rawValue) ? Math.abs(Math.round(rawValue)) : 0;
        return { text: `${val === 0 ? "" : prefix}${val.toLocaleString("zh-CN")} 积分`, tone: val === 0 ? "muted" : tone };
    }
    const amt = safeMoney(rawValue);
    return { text: `${amt === "0.00" ? "" : prefix}¥ ${amt}`, tone: amt === "0.00" ? "muted" : tone };
}

export function formatTopUpAmount(item: BeefTVActivityTopUpItem, creditsMode: boolean): string {
    const prefix = item.status === "success" ? "+" : "";
    if (creditsMode) {
        const credits = Number(item.credits ?? 0);
        const val = Number.isFinite(credits) ? Math.max(0, Math.round(credits)) : 0;
        return `${val === 0 ? "" : prefix}${val.toLocaleString("zh-CN")} 积分`;
    }
    const creditValue = item.credit_cny || item.amount_cny;
    return `${prefix}¥ ${safeMoney(creditValue)}`;
}

export function formatTopUpPayLabel(item: BeefTVActivityTopUpItem): string {
    const methodLabel = PAYMENT_LABELS[item.payment_method] || "在线支付";
    if (item.payment_currency === "USD" && item.payment_amount) {
        return `${methodLabel} · $ ${safeMoney(item.payment_amount)}`;
    }
    return `${methodLabel} · ¥ ${safeMoney(item.payment_amount || item.amount_cny)}`;
}

export function formatLotSideText(lot: BeefTVActivityLotItem): string {
    if (lot.status === "expired" && lot.expired_credits > 0) {
        return `过期 ${lot.expired_credits.toLocaleString("zh-CN")} 积分`;
    }
    return `余 ${lot.remaining_credits.toLocaleString("zh-CN")} 积分`;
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
        const statusLabel = TOPUP_STATUS_LABELS[order.status] || order.status;
        const secondaryParts = [formatActivityTimestamp(order.completed_at || order.created_at), order.trade_no].filter(Boolean);
        return (
            <div className="account-activity-row">
                <div className="account-activity-row-main">
                    <span className="account-activity-row-title">{formatTopUpPayLabel(order)}</span>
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
    const expiryDate = formatBizExpiryDate(lot.expires_at);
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
                    {formatLotSideText(lot)}
                </span>
                <span className="account-activity-row-meta">{statusLabel}</span>
            </div>
        </div>
    );
}

export function AccountActivityView({ creditsMode, balanceText, isTeamSpace = false, onBack }: Props) {
    const baseId = useId();
    const tabs: BeefTVActivityTab[] = creditsMode ? ["usage", "topups", "lots"] : ["usage", "topups"];
    const [tab, setTab] = useState<BeefTVActivityTab>("usage");
    const [items, setItems] = useState<ActivityItem[]>([]);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState("");
    const [loadMoreError, setLoadMoreError] = useState("");
    const abortRef = useRef<AbortController | null>(null);
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

    useEffect(() => {
        if (!creditsMode && tab === "lots") {
            setItems([]);
            setHasMore(false);
            setPage(1);
            setLoading(true);
            setError("");
            setLoadMoreError("");
            setTab("usage");
        }
    }, [creditsMode, tab]);

    const load = useCallback(async (targetTab: BeefTVActivityTab, targetPage: number, append: boolean) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        if (append) {
            setLoadingMore(true);
            setLoadMoreError("");
        } else {
            setLoading(true);
            setError("");
            setLoadMoreError("");
        }
        try {
            const res = await getBeefTVAccountActivity<ActivityItem>(targetTab, targetPage, 20, controller.signal);
            if (controller.signal.aborted) return;
            const nextItems = res.items || [];
            setItems((prev) => {
                if (!append) return nextItems;
                const seen = new Set(prev.map((row) => row.id));
                return [...prev, ...nextItems.filter((row) => !seen.has(row.id))];
            });
            setPage(res.page || targetPage);
            setHasMore(Boolean(res.hasMore));
            setError("");
            setLoadMoreError("");
        } catch (err) {
            if (controller.signal.aborted) return;
            const msg = err instanceof Error ? err.message : "明细读取失败，请稍后重试";
            if (append) setLoadMoreError(msg);
            else setError(msg);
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
        setPage(1);
        setLoading(true);
        setError("");
        setLoadMoreError("");
        setTab(next);
    };

    const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        let nextIndex: number | null = null;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        const nextTab = tabs[nextIndex];
        handleTabChange(nextTab);
        tabRefs.current[nextIndex]?.focus();
    };

    const panelId = `${baseId}-panel`;

    return (
        <div className="account-activity-view">
            <div className="account-activity-header">
                <Button variant="text" onClick={onBack} icon={<ChevronLeft size={16} aria-hidden="true" />}>
                    返回账户
                </Button>
                <div className="account-activity-header-side">
                    {isTeamSpace ? <span className="account-activity-scope">个人明细</span> : null}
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
                {tabs.map((key, index) => (
                    <button
                        key={key}
                        ref={(el) => { tabRefs.current[index] = el; }}
                        id={`${baseId}-tab-${key}`}
                        type="button"
                        role="tab"
                        aria-selected={tab === key}
                        aria-controls={panelId}
                        tabIndex={tab === key ? 0 : -1}
                        className="account-activity-tab"
                        onClick={() => handleTabChange(key)}
                        onKeyDown={(event) => handleTabKeyDown(event, index)}
                    >
                        {TAB_LABELS[key]}
                    </button>
                ))}
            </div>

            <section
                id={panelId}
                className="account-activity-list"
                role="tabpanel"
                aria-labelledby={`${baseId}-tab-${tab}`}
            >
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
                        {items.map((item, idx) => (
                            <ActivityRow key={`${tab}-${item.id}-${idx}`} tab={tab} item={item} creditsMode={creditsMode} />
                        ))}
                        {hasMore ? (
                            <div className="account-activity-more">
                                {loadMoreError ? (
                                    <span className="account-activity-more-error" role="alert">{loadMoreError}</span>
                                ) : null}
                                <Button
                                    variant="text"
                                    disabled={loadingMore}
                                    onClick={() => void load(tab, page + 1, true)}
                                >
                                    {loadingMore ? "加载中…" : loadMoreError ? "重试加载更多" : "加载更多"}
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </section>
        </div>
    );
}
