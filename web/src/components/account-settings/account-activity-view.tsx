import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { Skeleton } from "@/components/ui/base/skeleton";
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
    balanceText: string;
    isTeamSpace?: boolean;
    onRefreshBalance?: () => void;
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
    migration: "老账号积分转入",
    manual: "账户发放",
    admin: "账户调整",
    refund_grace: "退款缓冲",
};

export function usagePurposeTag(modelName?: string): string {
    const id = (modelName || "").trim().toLowerCase();
    if (!id) return "";
    if (id.includes("web-search") || id.includes("web-fetch")) return "联网检索";
    if (id.includes("3d")) return "3D 生成";
    if (id.includes("tts") || id.includes("speech") || id.includes("music") || id.includes("audio") || id.includes("asr")) return "音频生成";
    if (id.includes("seedream") || id.includes("gpt-image") || id.includes("hy-image") || id.includes("kling-image") || id.includes("kling-long-image") || id.includes("midjourney") || id.includes("nano-banana") || id.includes("birefnet") || id.includes("seedvr2") || id.includes("image")) return "图片生成";
    if (id.includes("seedance") || id.includes("happywan") || id.includes("wan3") || id.includes("kling-") || id.includes("minimax-h3") || id.includes("pixverse") || id.includes("magi-2") || id.includes("flashvsr") || id.includes("video-") || id.includes("tencent-video") || id.includes("previs")) return "视频生成";
    if (id.includes("deepseek") || id.includes("glm-") || id.includes("kimi-") || id.includes("minimax-m") || id.includes("qwen3.8") || id.includes("claude") || id.includes("gpt-") || id.includes("gemini") || id.includes("wand-vega-vl")) return "助手对话";
    return "";
}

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

export function formatUsageDelta(item: BeefTVActivityUsageItem, creditsMode: boolean, creditsPerCny = 100): { text: string; tone: "debit" | "credit" | "muted" } {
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
        if (val === 0 && isDebit && item.quota > 0) {
            const safeRate = Number.isFinite(creditsPerCny) && creditsPerCny > 0 ? creditsPerCny : 100;
            const exact = (Math.abs(item.quota) * safeRate) / 500_000;
            return {
                text: exact >= 0.01 ? `-${exact.toFixed(2)} 积分` : "-<0.01 积分",
                tone: "muted",
            };
        }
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

export function resolveUsageEntryDisplay(entry: BeefTVActivityUsageItem, config?: AiConfig | null): {
    primary: string;
    secondaryParts: string[];
} {
    const friendlyModel = resolveModelDisplayNameById(config, entry.model_name);
    const primary = friendlyModel || entry.summary || "算力变动";
    const purpose = usagePurposeTag(entry.model_name);
    const rawSummary = (entry.summary || "").trim();
    const redundantSummary = Boolean(purpose && (rawSummary === "模型调用" || rawSummary === "算力消耗"));
    const summaryText = friendlyModel && !redundantSummary ? rawSummary : "";
    const secondaryParts = [formatActivityTimestamp(entry.created_at), purpose, summaryText].filter(Boolean);
    return { primary, secondaryParts };
}

function ActivityRow({ tab, item, creditsMode, creditsPerCny, config }: { tab: BeefTVActivityTab; item: ActivityItem; creditsMode: boolean; creditsPerCny: number; config?: AiConfig | null }) {
    if (tab === "usage") {
        const entry = item as BeefTVActivityUsageItem;
        const { primary, secondaryParts } = resolveUsageEntryDisplay(entry, config);
        const delta = formatUsageDelta(entry, creditsMode, creditsPerCny);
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
        latestAt: number;
    };

const CHAT_GROUP_GAP_SECONDS = 180;
const CHAT_GROUP_MAX_SPAN_SECONDS = 300;

function isGroupableChatUsage(item: BeefTVActivityUsageItem): boolean {
    const quota = Number(item.quota ?? 0);
    const credits = Number(item.credits ?? 0);
    const cny = Number(item.amount_cny ?? 0);
    return item.kind === "consume"
        && Boolean(item.model_name)
        && usagePurposeTag(item.model_name) === "助手对话"
        && typeof item.created_at === "number"
        && Number.isFinite(item.created_at)
        && item.created_at > 0
        && Number.isFinite(quota) && quota >= 0
        && Number.isFinite(credits) && credits >= 0
        && Number.isFinite(cny) && cny >= 0;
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
        if (prev.kind === "group") {
            prev.items.push(item);
            prev.totalQuota += addQuota;
            prev.totalCredits += addCredits;
            prev.totalAmountCny += addCny;
            prev.latestAt = Math.max(prev.latestAt, item.created_at || 0);
        } else {
            const first = prev.item;
            const firstQuota = Number.isFinite(Number(first.quota)) ? Number(first.quota) : 0;
            const firstCredits = Number.isFinite(Number(first.credits)) ? Number(first.credits) : 0;
            const firstCny = Number.isFinite(Number(first.amount_cny)) ? Number(first.amount_cny) : 0;
            entries[entries.length - 1] = {
                kind: "group",
                key: `group-${first.id}-${first.created_at}`,
                modelName: first.model_name || "",
                items: [first, item],
                totalQuota: firstQuota + addQuota,
                totalCredits: firstCredits + addCredits,
                totalAmountCny: firstCny + addCny,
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
    config,
}: {
    group: Extract<GroupedUsageActivityEntry, { kind: "group" }>;
    creditsMode: boolean;
    creditsPerCny: number;
    config?: AiConfig | null;
}) {
    const [expanded, setExpanded] = useState(false);
    const friendlyModel = resolveModelDisplayNameById(config, group.modelName) || "助手对话";
    const synthetic: BeefTVActivityUsageItem = {
        id: group.items[0]?.id ?? 0,
        kind: "consume",
        model_name: group.modelName,
        summary: "助手对话",
        quota: group.totalQuota,
        credits: group.totalCredits,
        amount_cny: String(group.totalAmountCny),
        created_at: group.latestAt,
    };
    const delta = formatUsageDelta(synthetic, creditsMode, creditsPerCny);
    const earliestAt = Math.min(...group.items.map((row) => row.created_at || group.latestAt));
    const startText = formatActivityTimestamp(earliestAt);
    const endText = formatActivityTimestamp(group.latestAt);
    const timeText = startText && endText && startText !== endText
        ? `${startText}–${endText.slice(6)}`
        : (endText || startText);
    const meta = [timeText, `助手对话（${group.items.length} 次）`].filter(Boolean).join(" · ");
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
                        const { primary, secondaryParts } = resolveUsageEntryDisplay(child, config);
                        const childDelta = formatUsageDelta(child, creditsMode, creditsPerCny);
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

export function AccountActivityView({ creditsMode, creditsPerCny = 100, balanceText, isTeamSpace = false, onRefreshBalance, onBack }: Props) {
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
                        {tab === "usage"
                            ? groupUsageActivityItems(items as BeefTVActivityUsageItem[]).map((entry, idx) =>
                                entry.kind === "group" ? (
                                    <GroupedUsageRow
                                        key={entry.key}
                                        group={entry}
                                        creditsMode={creditsMode}
                                        creditsPerCny={creditsPerCny}
                                        config={config}
                                    />
                                ) : (
                                    <ActivityRow key={`usage-${entry.item.id}-${idx}`} tab={tab} item={entry.item} creditsMode={creditsMode} creditsPerCny={creditsPerCny} config={config} />
                                ),
                            )
                            : items.map((item, idx) => (
                                <ActivityRow key={`${tab}-${item.id}-${idx}`} tab={tab} item={item} creditsMode={creditsMode} creditsPerCny={creditsPerCny} config={config} />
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
