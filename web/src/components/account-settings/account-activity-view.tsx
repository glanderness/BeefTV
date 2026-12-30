import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { Skeleton } from "@/components/ui/base/skeleton";
import { useI18n } from "@/i18n";
import { formatBizExpiryDate } from "./account-workspace-space-card";
import { resolveModelDisplayNameById, useConfigStore, type AiConfig } from "@/stores/use-config-store";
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
    creditsPerCny?: number;
    currency?: "USD" | "CNY";
    balanceText: string;
    isTeamSpace?: boolean;
    onRefreshBalance?: () => void;
    onBack: () => void;
};

const TAB_LABELS: Record<BeefTVActivityTab, [string, string]> = {
    usage: ["消费明细", "Usage"],
    topups: ["充值记录", "Top-Ups"],
    lots: ["积分有效期", "Credit Expiry"],
};

const EMPTY_LABELS: Record<BeefTVActivityTab, [string, string]> = {
    usage: ["暂无消费记录", "No usage history yet"],
    topups: ["暂无充值订单", "No top-up orders yet"],
    lots: ["暂无积分批次", "No credit batches yet"],
};

const PAYMENT_LABELS: Record<string, [string, string]> = {
    wxpay: ["微信支付", "WeChat Pay"],
    alipay: ["支付宝", "Alipay"],
    card: ["银行卡", "Card"],
    stripe: ["银行卡", "Card"],
    anyway: ["国际银行卡", "Card"],
};

const TOPUP_STATUS_LABELS: Record<string, [string, string]> = {
    success: ["已完成", "Completed"],
    pending: ["待支付", "Pending"],
    expired: ["已过期", "Expired"],
    failed: ["未完成", "Failed"],
};

const LOT_SOURCE_LABELS: Record<string, [string, string]> = {
    topup: ["在线充值", "Top-up"],
    bonus: ["充值赠送", "Bonus"],
    migration: ["老账号积分转入", "Migrated"],
    manual: ["账户发放", "Grant"],
    admin: ["账户调整", "Adjustment"],
    refund_grace: ["退款缓冲", "Refund grace"],
};

function labelPair(pair: [string, string], isEn: boolean): string {
    return isEn ? pair[1] : pair[0];
}

export function usagePurposeTag(modelName?: string, isEn = false): string {
    const id = (modelName || "").trim().toLowerCase();
    if (!id) return "";
    if (id.includes("web-search") || id.includes("web-fetch")) return isEn ? "Web search" : "联网检索";
    if (id.includes("3d")) return isEn ? "3D generation" : "3D 生成";
    if (id.includes("tts") || id.includes("speech") || id.includes("music") || id.includes("audio") || id.includes("asr")) return isEn ? "Audio" : "音频生成";
    if (id.includes("seedream") || id.includes("gpt-image") || id.includes("hy-image") || id.includes("kling-image") || id.includes("kling-long-image") || id.includes("midjourney") || id.includes("nano-banana") || id.includes("birefnet") || id.includes("seedvr2") || id.includes("image")) return isEn ? "Image" : "图片生成";
    if (id.includes("seedance") || id.includes("happywan") || id.includes("wan3") || id.includes("kling-") || id.includes("minimax-h3") || id.includes("pixverse") || id.includes("magi-2") || id.includes("flashvsr") || id.includes("video-") || id.includes("tencent-video") || id.includes("previs")) return isEn ? "Video" : "视频生成";
    if (id.includes("deepseek") || id.includes("glm-") || id.includes("kimi-") || id.includes("minimax-m") || id.includes("qwen3.8") || id.includes("claude") || id.includes("gpt-") || id.includes("gemini") || id.includes("wand-vega-vl")) return isEn ? "Assistant" : "助手对话";
    return "";
}

const LOT_STATUS_LABELS: Record<string, [string, string]> = {
    active: ["可用", "Active"],
    depleted: ["已用完", "Depleted"],
    expired: ["已到期", "Expired"],
};

function safeMoney(raw?: string | number): string {
    const num = Number(raw ?? 0);
    return Number.isFinite(num) ? Math.abs(num).toFixed(2) : "0.00";
}

function hasHanChars(text: string): boolean {
    return /[\u3400-\u9FFF]/.test(text);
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

export function formatUsageDelta(
    item: BeefTVActivityUsageItem,
    creditsMode: boolean,
    creditsPerCny = 100,
    currency: "USD" | "CNY" = "CNY",
    isEn = false,
): { text: string; tone: "debit" | "credit" | "muted" } {
    if (item.kind === "error") {
        return { text: isEn ? "No charge" : "未扣费", tone: "muted" };
    }
    const isUSD = currency === "USD";
    const rawValue = creditsMode
        ? Number(item.credits ?? 0)
        : isUSD
            ? Number(item.amount_usd ?? item.amount_cny ?? 0)
            : Number(item.amount_cny ?? 0);
    const isCredit = item.kind === "topup" || item.kind === "refund" || (item.kind === "system" && rawValue > 0);
    const isDebit = item.kind === "consume" || (item.kind === "system" && rawValue < 0);
    const prefix = isCredit ? "+" : isDebit ? "-" : "";
    const tone = isCredit ? "credit" : isDebit ? "debit" : "muted";
    if (creditsMode) {
        const val = Number.isFinite(rawValue) ? Math.abs(Math.round(rawValue)) : 0;
        const unit = isEn ? " credits" : " 积分";
        if (val === 0 && isDebit && item.quota > 0) {
            const safeRate = Number.isFinite(creditsPerCny) && creditsPerCny > 0 ? creditsPerCny : 100;
            const exact = (Math.abs(item.quota) * safeRate) / 500_000;
            return {
                text: exact >= 0.01 ? `-${exact.toFixed(2)}${unit}` : `-<0.01${unit}`,
                tone: "muted",
            };
        }
        return { text: `${val === 0 ? "" : prefix}${val.toLocaleString(isEn ? "en-US" : "zh-CN")}${unit}`, tone: val === 0 ? "muted" : tone };
    }
    const amt = safeMoney(rawValue);
    const symbol = isUSD ? "$" : "¥ ";
    return { text: `${amt === "0.00" ? "" : prefix}${symbol}${amt}`, tone: amt === "0.00" ? "muted" : tone };
}

export function formatTopUpAmount(
    item: BeefTVActivityTopUpItem,
    creditsMode: boolean,
    currency: "USD" | "CNY" = "CNY",
    isEn = false,
): string {
    const prefix = item.status === "success" ? "+" : "";
    if (creditsMode) {
        const credits = Number(item.credits ?? 0);
        const val = Number.isFinite(credits) ? Math.max(0, Math.round(credits)) : 0;
        return `${val === 0 ? "" : prefix}${val.toLocaleString(isEn ? "en-US" : "zh-CN")}${isEn ? " credits" : " 积分"}`;
    }
    const isUSD = currency === "USD" || item.payment_currency === "USD" || Boolean(item.credit_usd);
    if (isUSD) {
        const creditValue = item.credit_usd || item.amount_usd || item.credit_cny || item.amount_cny;
        return `${prefix}$${safeMoney(creditValue)}`;
    }
    const creditValue = item.credit_cny || item.amount_cny;
    return `${prefix}¥ ${safeMoney(creditValue)}`;
}

export function formatTopUpPayLabel(item: BeefTVActivityTopUpItem, isEn = false): string {
    const pair = PAYMENT_LABELS[item.payment_method];
    const methodLabel = pair ? labelPair(pair, isEn) : (isEn ? "Online payment" : "在线支付");
    if (item.payment_currency === "USD" && (item.payment_amount || item.amount_usd)) {
        return `${methodLabel} · ${isEn ? "$" : "$ "}${safeMoney(item.payment_amount || item.amount_usd)}`;
    }
    return `${methodLabel} · ¥ ${safeMoney(item.payment_amount || item.amount_cny)}`;
}

export function formatLotSideText(lot: BeefTVActivityLotItem, isEn = false): string {
    const loc = isEn ? "en-US" : "zh-CN";
    if (lot.status === "expired" && lot.expired_credits > 0) {
        return isEn ? `Expired ${lot.expired_credits.toLocaleString(loc)} credits` : `过期 ${lot.expired_credits.toLocaleString(loc)} 积分`;
    }
    return isEn ? `${lot.remaining_credits.toLocaleString(loc)} credits left` : `余 ${lot.remaining_credits.toLocaleString(loc)} 积分`;
}

export function resolveUsageEntryDisplay(entry: BeefTVActivityUsageItem, config?: AiConfig | null, isEn = false): {
    primary: string;
    secondaryParts: string[];
} {
    const friendlyModel = resolveModelDisplayNameById(config, entry.model_name);
    const rawSummary = (entry.summary || "").trim();
    const safeSummary = isEn && hasHanChars(rawSummary) ? "" : rawSummary;
    const primary = friendlyModel || safeSummary || (isEn ? "Credit activity" : "算力变动");
    const purpose = usagePurposeTag(entry.model_name, isEn);
    const redundantSummary = Boolean(purpose && (safeSummary === "模型调用" || safeSummary === "算力消耗" || safeSummary === "Model call" || safeSummary === "Credit usage"));
    const summaryText = friendlyModel && !redundantSummary ? safeSummary : "";
    const secondaryParts = [formatActivityTimestamp(entry.created_at), purpose, summaryText].filter(Boolean);
    return { primary, secondaryParts };
}

function ActivityRow({ tab, item, creditsMode, creditsPerCny, currency, isEn, config }: { tab: BeefTVActivityTab; item: ActivityItem; creditsMode: boolean; creditsPerCny: number; currency: "USD" | "CNY"; isEn: boolean; config?: AiConfig | null }) {
    if (tab === "usage") {
        const entry = item as BeefTVActivityUsageItem;
        const { primary, secondaryParts } = resolveUsageEntryDisplay(entry, config, isEn);
        const delta = formatUsageDelta(entry, creditsMode, creditsPerCny, currency, isEn);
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
        const statusPair = TOPUP_STATUS_LABELS[order.status];
        const statusLabel = statusPair ? labelPair(statusPair, isEn) : order.status;
        const secondaryParts = [formatActivityTimestamp(order.completed_at || order.created_at), order.trade_no].filter(Boolean);
        return (
            <div className="account-activity-row">
                <div className="account-activity-row-main">
                    <span className="account-activity-row-title">{formatTopUpPayLabel(order, isEn)}</span>
                    <span className="account-activity-row-meta">{secondaryParts.join(" · ")}</span>
                </div>
                <div className="account-activity-row-side">
                    <span className={`account-activity-delta ${order.status === "success" ? "account-activity-delta-credit" : "account-activity-delta-muted"}`}>
                        {formatTopUpAmount(order, creditsMode, currency, isEn)}
                    </span>
                    <span className="account-activity-row-meta">{statusLabel}</span>
                </div>
            </div>
        );
    }

    const lot = item as BeefTVActivityLotItem;
    const sourcePair = LOT_SOURCE_LABELS[lot.source_type];
    const sourceLabel = sourcePair ? labelPair(sourcePair, isEn) : (isEn ? "Credit batch" : "积分批次");
    const statusPair = LOT_STATUS_LABELS[lot.status];
    const statusLabel = statusPair ? labelPair(statusPair, isEn) : lot.status;
    const expiryDate = formatBizExpiryDate(lot.expires_at);
    const loc = isEn ? "en-US" : "zh-CN";
    const secondaryParts = [
        isEn ? `Granted ${lot.total_credits.toLocaleString(loc)} credits` : `发放 ${lot.total_credits.toLocaleString(loc)} 积分`,
        expiryDate ? (isEn ? `Expires ${expiryDate} 23:59` : `${expiryDate} 23:59 到期`) : "",
    ].filter(Boolean);
    return (
        <div className="account-activity-row">
            <div className="account-activity-row-main">
                <span className="account-activity-row-title">{sourceLabel}</span>
                <span className="account-activity-row-meta">{secondaryParts.join(" · ")}</span>
            </div>
            <div className="account-activity-row-side">
                <span className={`account-activity-delta ${lot.status === "active" ? "account-activity-delta-debit" : "account-activity-delta-muted"}`}>
                    {formatLotSideText(lot, isEn)}
                </span>
                <span className="account-activity-row-meta">{statusLabel}</span>
            </div>
        </div>
    );
}

export type GroupedUsageActivityEntry =
    | { kind: "single"; item: BeefTVActivityUsageItem }
    | {
        kind: "group";
        key: string;
        modelName: string;
        items: BeefTVActivityUsageItem[];
        totalQuota: number;
        totalCredits: number;
        totalAmountCny: number;
        totalAmountUsd: number;
        latestAt: number;
    };

const CHAT_GROUP_GAP_SECONDS = 180;
const CHAT_GROUP_MAX_SPAN_SECONDS = 300;

function isGroupableChatUsage(item: BeefTVActivityUsageItem): boolean {
    const quota = Number(item.quota ?? 0);
    const credits = Number(item.credits ?? 0);
    const cny = Number(item.amount_cny ?? 0);
    const usd = Number(item.amount_usd ?? 0);
    return item.kind === "consume"
        && Boolean(item.model_name)
        && usagePurposeTag(item.model_name, false) === "助手对话"
        && typeof item.created_at === "number"
        && Number.isFinite(item.created_at)
        && item.created_at > 0
        && Number.isFinite(quota) && quota >= 0
        && Number.isFinite(credits) && credits >= 0
        && Number.isFinite(cny) && cny >= 0
        && Number.isFinite(usd) && usd >= 0;
}

export function groupUsageActivityItems(items: BeefTVActivityUsageItem[]): GroupedUsageActivityEntry[] {
    const entries: GroupedUsageActivityEntry[] = [];
    for (const item of items) {
        if (!isGroupableChatUsage(item)) {
            entries.push({ kind: "single", item });
            continue;
        }
        const prev = entries[entries.length - 1];
        const prevItem = prev
            ? prev.kind === "group"
                ? prev.items[prev.items.length - 1]
                : prev.item
            : null;
        const itemAt = item.created_at || 0;
        const groupLatest = prev && prev.kind === "group" ? prev.latestAt : (prevItem?.created_at || 0);
        const groupEarliest = prev && prev.kind === "group"
            ? Math.min(...prev.items.map((row) => row.created_at || itemAt))
            : (prevItem?.created_at || itemAt);
        const nextSpan = Math.max(groupLatest, itemAt) - Math.min(groupEarliest, itemAt);
        const canMerge = Boolean(
            prev
            && prevItem
            && isGroupableChatUsage(prevItem)
            && prevItem.model_name === item.model_name
            && Math.abs((prevItem.created_at || 0) - itemAt) <= CHAT_GROUP_GAP_SECONDS
            && nextSpan <= CHAT_GROUP_MAX_SPAN_SECONDS,
        );
        if (!canMerge || !prev) {
            entries.push({ kind: "single", item });
            continue;
        }
        const addQuota = Number.isFinite(Number(item.quota)) ? Number(item.quota) : 0;
        const addCredits = Number.isFinite(Number(item.credits)) ? Number(item.credits) : 0;
        const addCny = Number.isFinite(Number(item.amount_cny)) ? Number(item.amount_cny) : 0;
        const addUsd = Number.isFinite(Number(item.amount_usd)) ? Number(item.amount_usd) : 0;
        if (prev.kind === "group") {
            prev.items.push(item);
            prev.totalQuota += addQuota;
            prev.totalCredits += addCredits;
            prev.totalAmountCny += addCny;
            prev.totalAmountUsd += addUsd;
            prev.latestAt = Math.max(prev.latestAt, item.created_at || 0);
        } else {
            const first = prev.item;
            const firstQuota = Number.isFinite(Number(first.quota)) ? Number(first.quota) : 0;
            const firstCredits = Number.isFinite(Number(first.credits)) ? Number(first.credits) : 0;
            const firstCny = Number.isFinite(Number(first.amount_cny)) ? Number(first.amount_cny) : 0;
            const firstUsd = Number.isFinite(Number(first.amount_usd)) ? Number(first.amount_usd) : 0;
            entries[entries.length - 1] = {
                kind: "group",
                key: `group-${first.id}-${first.created_at}`,
                modelName: first.model_name || "",
                items: [first, item],
                totalQuota: firstQuota + addQuota,
                totalCredits: firstCredits + addCredits,
                totalAmountCny: firstCny + addCny,
                totalAmountUsd: firstUsd + addUsd,
                latestAt: Math.max(first.created_at || 0, item.created_at || 0),
            };
        }
    }
    return entries;
}

function GroupedUsageRow({
    group,
    creditsMode,
    creditsPerCny,
    currency,
    isEn,
    config,
}: {
    group: Extract<GroupedUsageActivityEntry, { kind: "group" }>;
    creditsMode: boolean;
    creditsPerCny: number;
    currency: "USD" | "CNY";
    isEn: boolean;
    config?: AiConfig | null;
}) {
    const [expanded, setExpanded] = useState(false);
    const friendlyModel = resolveModelDisplayNameById(config, group.modelName) || (isEn ? "Assistant" : "助手对话");
    const synthetic: BeefTVActivityUsageItem = {
        id: group.items[0]?.id ?? 0,
        kind: "consume",
        model_name: group.modelName,
        summary: isEn ? "Assistant" : "助手对话",
        quota: group.totalQuota,
        credits: group.totalCredits,
        amount_cny: String(group.totalAmountCny),
        amount_usd: String(group.totalAmountUsd),
        created_at: group.latestAt,
    };
    const delta = formatUsageDelta(synthetic, creditsMode, creditsPerCny, currency, isEn);
    const earliestAt = Math.min(...group.items.map((row) => row.created_at || group.latestAt));
    const startText = formatActivityTimestamp(earliestAt);
    const endText = formatActivityTimestamp(group.latestAt);
    const timeText = startText && endText && startText !== endText
        ? `${startText}–${endText.slice(6)}`
        : (endText || startText);
    const countLabel = isEn ? `Assistant (${group.items.length})` : `助手对话（${group.items.length} 次）`;
    const meta = [timeText, countLabel].filter(Boolean).join(" · ");
    return (
        <div className="account-activity-group">
            <button
                type="button"
                className="account-activity-row account-activity-row-toggle"
                aria-expanded={expanded}
                onClick={() => setExpanded((current) => !current)}
            >
                <div className="account-activity-row-main">
                    <span className="account-activity-row-title" title={friendlyModel}>{friendlyModel}</span>
                    <span className="account-activity-row-meta">{meta}</span>
                </div>
                <div className="account-activity-row-side account-activity-row-side-toggle">
                    <span className={`account-activity-delta account-activity-delta-${delta.tone}`}>{delta.text}</span>
                    <ChevronDown size={14} className="account-activity-group-chevron" aria-hidden="true" />
                </div>
            </button>
            {expanded ? (
                <div className="account-activity-group-children">
                    {group.items.map((child, idx) => {
                        const { primary, secondaryParts } = resolveUsageEntryDisplay(child, config, isEn);
                        const childDelta = formatUsageDelta(child, creditsMode, creditsPerCny, currency, isEn);
                        return (
                            <div key={`${group.key}-${child.id}-${idx}`} className="account-activity-subrow">
                                <div className="account-activity-row-main">
                                    <span className="account-activity-row-meta">{secondaryParts.join(" · ") || primary}</span>
                                </div>
                                <div className="account-activity-row-side">
                                    <span className={`account-activity-delta account-activity-delta-${childDelta.tone}`}>{childDelta.text}</span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}

export function AccountActivityView({ creditsMode, creditsPerCny = 100, currency = "CNY", balanceText, isTeamSpace = false, onRefreshBalance, onBack }: Props) {
    const { locale, l } = useI18n();
    const isEn = locale === "en";
    const config = useConfigStore((state) => state.config);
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
    const onRefreshBalanceRef = useRef(onRefreshBalance);
    onRefreshBalanceRef.current = onRefreshBalance;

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
            if (!append && targetTab === "usage") onRefreshBalanceRef.current?.();
        } catch (err) {
            if (controller.signal.aborted) return;
            const msg = err instanceof Error ? err.message : l("明细读取失败，请稍后重试", "Failed to load history. Please try again.");
            if (append) setLoadMoreError(msg);
            else setError(msg);
        } finally {
            if (!controller.signal.aborted) {
                setLoading(false);
                setLoadingMore(false);
            }
        }
    }, [l]);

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
                    {l("返回账户", "Back to Account")}
                </Button>
                <div className="account-activity-header-side">
                    {isTeamSpace ? <span className="account-activity-scope">{l("个人明细", "Personal")}</span> : null}
                    <span className="account-activity-balance">{balanceText}</span>
                    <Button
                        variant="text"
                        aria-label={l("刷新明细", "Refresh history")}
                        disabled={loading || loadingMore}
                        icon={<RefreshCw size={14} className={loading ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden="true" />}
                        onClick={() => void load(tab, 1, false)}
                    />
                </div>
            </div>

            <div className="account-activity-tabs" role="tablist" aria-label={l("账单与用量分类", "Billing history tabs")}>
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
                        {labelPair(TAB_LABELS[key], isEn)}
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
                        <Button size="sm" onClick={() => void load(tab, 1, false)}>{l("重试", "Retry")}</Button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="account-activity-state">{labelPair(EMPTY_LABELS[tab], isEn)}</div>
                ) : (
                    <>
                        {tab === "usage"
                            ? groupUsageActivityItems(items as BeefTVActivityUsageItem[]).map((entry, idx) =>
                                entry.kind === "group" ? (
                                    <GroupedUsageRow
                                        key={entry.key}
                                        group={entry}
                                        creditsMode={creditsMode}
                                        creditsPerCny={creditsPerCny}
                                        currency={currency}
                                        isEn={isEn}
                                        config={config}
                                    />
                                ) : (
                                    <ActivityRow key={`usage-${entry.item.id}-${idx}`} tab={tab} item={entry.item} creditsMode={creditsMode} creditsPerCny={creditsPerCny} currency={currency} isEn={isEn} config={config} />
                                ),
                            )
                            : items.map((item, idx) => (
                                <ActivityRow key={`${tab}-${item.id}-${idx}`} tab={tab} item={item} creditsMode={creditsMode} creditsPerCny={creditsPerCny} currency={currency} isEn={isEn} config={config} />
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
                                    {loadingMore
                                        ? l("加载中…", "Loading…")
                                        : loadMoreError
                                            ? l("重试加载更多", "Retry")
                                            : l("加载更多", "Load More")}
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </section>
        </div>
    );
}
