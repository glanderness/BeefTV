import { Spin } from "@/components/ui/base/spin";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CloudSyncMembershipPlanForm } from "@/components/cloud-sync/CloudSyncMembershipPlanForm";
import {
    CloudSyncMembershipQRStage,
    resolveSettledMembershipTeamId,
} from "@/components/cloud-sync/CloudSyncMembershipQRStage";
import { AppModal } from "@/components/ui/product/app-modal";
import { useI18n } from "@/i18n";
import { getBeefTVConnectionEpoch } from "@/services/api/beeftv-connection";
import {
    computeMembershipSubscribeMinor,
    estimateMembershipAddSeatsMinor,
    getBeefTVMembershipInfo,
    reconcileBeefTVMembershipOrder,
    startBeefTVMembershipCheckout,
    type BeefTVMembershipCheckoutResult,
    type BeefTVMembershipOrder,
    type BeefTVMembershipOverview,
    type MembershipBillingCycle,
    type MembershipPaymentMethodType,
} from "@/services/api/beeftv-membership";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";

// 用途：桌面端与网页版云同步会员（Pro / Studio / 增购席位）选方案与直购入口弹窗，独立于算力余额。

const RECENT_PENDING_WINDOW_SEC = 10 * 60;
const SUPPORTED_METHODS = new Set<string>(["wechat_native", "alipay_direct", "anyway_card"]);

type CloudSyncMembershipModalProps = {
    open: boolean;
    initialTeamId?: string;
    onClose: () => void;
    onSettled: (targetTeamId?: string) => void;
};

type ActiveOrderSession = {
    action: "subscribe" | "add_seats";
    fallbackTargetTeamId?: string;
    result: BeefTVMembershipCheckoutResult;
};

function clampInt(value: number | null | undefined, minVal: number, maxVal: number): number {
    const safe = Math.floor(Number(value) || 0);
    return Math.max(minVal, Math.min(maxVal, safe));
}

export function CloudSyncMembershipModal({
    open,
    initialTeamId = "",
    onClose,
    onSettled,
}: CloudSyncMembershipModalProps) {
    const { l } = useI18n();
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [overview, setOverview] = useState<BeefTVMembershipOverview | null>(null);

    const [selectedPlanCode, setSelectedPlanCode] = useState<string>("pro");
    const [billingCycle, setBillingCycle] = useState<MembershipBillingCycle>("monthly");
    const [studioAction, setStudioAction] = useState<"subscribe" | "add_seats">("subscribe");
    const [teamMode, setTeamMode] = useState<"new" | "existing">("new");
    const [targetTeamId, setTargetTeamId] = useState<string>("");
    const [teamName, setTeamName] = useState<string>("");
    const [extraSeats, setExtraSeats] = useState<number>(0);
    const [addSeats, setAddSeats] = useState<number>(1);
    const [paymentMethod, setPaymentMethod] = useState<MembershipPaymentMethodType | "">("");

    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState("");
    const [session, setSession] = useState<ActiveOrderSession | null>(null);
    const [reconcilingPendingTradeNo, setReconcilingPendingTradeNo] = useState<string>("");

    const mountedRef = useRef(true);
    const openRef = useRef(open);
    const initialTeamIdRef = useRef(initialTeamId);
    const loadSeqRef = useRef(0);
    const checkoutSeqRef = useRef(0);
    const loadAbortRef = useRef<AbortController | null>(null);
    const checkoutAbortRef = useRef<AbortController | null>(null);
    const pendingAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        initialTeamIdRef.current = initialTeamId;
    }, [initialTeamId]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            loadAbortRef.current?.abort();
            checkoutAbortRef.current?.abort();
            pendingAbortRef.current?.abort();
        };
    }, []);

    useEffect(() => {
        openRef.current = open;
    }, [open]);

    const currency: "USD" | "CNY" = String(overview?.currency || "").toUpperCase() === "USD" ? "USD" : "CNY";
    const isUSD = currency === "USD";
    const paidPlans = useMemo(
        () => (overview?.plans || []).filter((p) => p.code !== "free"),
        [overview],
    );
    const ownedTeams = useMemo(
        () => (overview?.teams || []).filter((t) => t.my_role === "owner"),
        [overview],
    );
    const paymentMethods = useMemo(
        () => (overview?.payment_methods || []).filter((m) => SUPPORTED_METHODS.has(m.type)),
        [overview],
    );
    const recentPendingOrder = useMemo<BeefTVMembershipOrder | null>(() => {
        const nowUnix = Math.floor(Date.now() / 1000);
        const list = overview?.membership_orders || [];
        return (
            list.find((order) => {
                if (order.status !== "pending") return false;
                const created = order.create_time || 0;
                return created === 0 || nowUnix - created <= RECENT_PENDING_WINDOW_SEC;
            }) || null
        );
    }, [overview]);

    const selectedPlan = useMemo(
        () => paidPlans.find((p) => p.code === selectedPlanCode) || paidPlans[0] || null,
        [paidPlans, selectedPlanCode],
    );
    const isStudioPlan = selectedPlan?.scope === "team";

    const selectedOwnedTeam = useMemo(
        () => ownedTeams.find((t) => t.team.id === targetTeamId) || ownedTeams[0] || null,
        [ownedTeams, targetTeamId],
    );
    const nowUnix = Math.floor(Date.now() / 1000);
    const selectedTeamActive = Boolean(
        selectedOwnedTeam?.membership &&
            selectedOwnedTeam.membership.status === "active" &&
            (selectedOwnedTeam.membership.current_period_end || 0) > nowUnix,
    );
    const maxExtraSeats = useMemo(() => {
        if (!selectedPlan || selectedPlan.scope !== "team") return 0;
        if (selectedPlan.max_seats > 0) {
            return Math.max(0, selectedPlan.max_seats - (selectedPlan.included_seats || 5));
        }
        return 195;
    }, [selectedPlan]);
    const maxAddSeats = useMemo(() => {
        if (!selectedPlan || !selectedOwnedTeam?.membership) return 0;
        const limit = selectedOwnedTeam.membership.seat_limit || selectedPlan.included_seats || 5;
        if (selectedPlan.max_seats > 0) {
            return Math.max(0, selectedPlan.max_seats - limit);
        }
        return 195;
    }, [selectedPlan, selectedOwnedTeam]);
    const canAddSeats = Boolean(selectedTeamActive && maxAddSeats > 0);

    // Keep Studio action and seat counts strictly valid when switching teams or plans.
    useEffect(() => {
        if (studioAction === "add_seats" && !canAddSeats) {
            setStudioAction("subscribe");
        }
    }, [studioAction, canAddSeats]);

    // Sync extraSeats from the selected team's existing extra_seats (or 0 for a new team)
    // so renewing an expired team preserves its paid seats by default.
    useEffect(() => {
        if (!isStudioPlan || studioAction !== "subscribe") return;
        if (teamMode === "new") {
            setExtraSeats(0);
            return;
        }
        const teamExtras = Math.max(0, Math.floor(selectedOwnedTeam?.membership?.extra_seats || 0));
        setExtraSeats(clampInt(teamExtras, 0, maxExtraSeats));
    }, [isStudioPlan, studioAction, teamMode, selectedOwnedTeam?.team.id, selectedOwnedTeam?.membership?.extra_seats, maxExtraSeats]);

    useEffect(() => {
        if (maxAddSeats > 0 && addSeats > maxAddSeats) {
            setAddSeats(maxAddSeats);
        }
    }, [maxAddSeats, addSeats]);

    useEffect(() => {
        if (maxExtraSeats >= 0 && extraSeats > maxExtraSeats) {
            setExtraSeats(maxExtraSeats);
        }
    }, [maxExtraSeats, extraSeats]);

    const subscribeSeatsLocked = Boolean(
        isStudioPlan && studioAction === "subscribe" && teamMode === "existing" && selectedTeamActive,
    );
    const effectiveExtraSeats = subscribeSeatsLocked
        ? Math.max(0, Math.floor(selectedOwnedTeam?.membership?.extra_seats || 0))
        : clampInt(extraSeats, 0, maxExtraSeats);
    const effectiveAddSeats = maxAddSeats > 0 ? clampInt(addSeats, 1, maxAddSeats) : 0;

    const payableFen = useMemo(() => {
        if (!selectedPlan) return 0;
        if (isStudioPlan && studioAction === "add_seats") {
            return estimateMembershipAddSeatsMinor(
                selectedPlan,
                selectedOwnedTeam?.membership?.billing_cycle,
                effectiveAddSeats,
                selectedOwnedTeam?.membership?.current_period_end,
                currency,
            );
        }
        return computeMembershipSubscribeMinor(selectedPlan, billingCycle, effectiveExtraSeats, currency);
    }, [selectedPlan, isStudioPlan, studioAction, selectedOwnedTeam, effectiveAddSeats, billingCycle, effectiveExtraSeats, currency]);

    const loadMembershipInfo = useCallback(async () => {
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        const seq = ++loadSeqRef.current;
        const epoch = getBeefTVConnectionEpoch();
        setLoading(true);
        setLoadError("");
        try {
            const data = await getBeefTVMembershipInfo(controller.signal);
            if (
                controller.signal.aborted ||
                !mountedRef.current ||
                !openRef.current ||
                seq !== loadSeqRef.current ||
                epoch !== getBeefTVConnectionEpoch()
            ) {
                return;
            }
            setOverview(data);

            const availPlans = (data.plans || []).filter((p) => p.code !== "free");
            const owned = (data.teams || []).filter((t) => t.my_role === "owner");
            const methods = (data.payment_methods || []).filter((m) => SUPPORTED_METHODS.has(m.type));

            const initTeam = initialTeamIdRef.current;
            const hasInitialOwnedTeam = Boolean(initTeam && owned.some((t) => t.team.id === initTeam));
            const studioPlan = availPlans.find((p) => p.scope === "team");
            const proPlan = availPlans.find((p) => p.code === "pro") || availPlans[0];

            if (hasInitialOwnedTeam && studioPlan) {
                setSelectedPlanCode(studioPlan.code);
                setStudioAction("subscribe");
                setTeamMode("existing");
                setTargetTeamId(initTeam);
            } else {
                setSelectedPlanCode(proPlan?.code || "pro");
                setStudioAction("subscribe");
                if (owned.length > 0) {
                    setTeamMode("existing");
                    setTargetTeamId(owned[0].team.id);
                } else {
                    setTeamMode("new");
                    setTargetTeamId("");
                }
            }
            setPaymentMethod((prev) => {
                if (prev && methods.some((m) => m.type === prev)) return prev;
                return (methods[0]?.type as MembershipPaymentMethodType | undefined) || "";
            });
        } catch (err) {
            if (
                controller.signal.aborted ||
                !mountedRef.current ||
                !openRef.current ||
                seq !== loadSeqRef.current
            ) {
                return;
            }
            setLoadError(err instanceof Error ? err.message : l("读取云同步会员信息失败，请重试。", "Failed to load plan options. Please retry."));
        } finally {
            if (loadAbortRef.current === controller) loadAbortRef.current = null;
            if (mountedRef.current && seq === loadSeqRef.current) {
                setLoading(false);
            }
        }
    }, [l]);

    useEffect(() => {
        if (!open) {
            loadAbortRef.current?.abort();
            checkoutAbortRef.current?.abort();
            pendingAbortRef.current?.abort();
            loadSeqRef.current += 1;
            checkoutSeqRef.current += 1;
            setSession(null);
            setSubmitting(false);
            setSubmitError("");
            setReconcilingPendingTradeNo("");
            return;
        }
        setSession(null);
        setSubmitError("");
        void loadMembershipInfo();
    }, [open, loadMembershipInfo]);

    const handleRequestClose = useCallback(() => {
        checkoutAbortRef.current?.abort();
        pendingAbortRef.current?.abort();
        checkoutSeqRef.current += 1;
        setSubmitting(false);
        onClose();
    }, [onClose]);

    const handleReconcilePendingOrder = async (order: BeefTVMembershipOrder) => {
        if (reconcilingPendingTradeNo || submitting) return;
        pendingAbortRef.current?.abort();
        const controller = new AbortController();
        pendingAbortRef.current = controller;
        const epoch = getBeefTVConnectionEpoch();
        setReconcilingPendingTradeNo(order.trade_no);
        setSubmitError("");
        try {
            const res = await reconcileBeefTVMembershipOrder(order.trade_no, controller.signal);
            if (
                controller.signal.aborted ||
                !mountedRef.current ||
                !openRef.current ||
                epoch !== getBeefTVConnectionEpoch()
            ) {
                return;
            }
            if (res.settled || res.status === "success") {
                const resolvedTeamId = resolveSettledMembershipTeamId(
                    res.order ?? order,
                    order.plan_code === "pro" ? "" : order.team_public_id,
                );
                onSettled(resolvedTeamId);
                onClose();
                return;
            }
            if (res.status === "expired" || res.status === "failed") {
                void loadMembershipInfo();
                setSubmitError(l("该待支付订单已过期或未支付，可直接重新发起支付。", "This pending order has expired or wasn't paid. You can start a new checkout."));
                return;
            }
            setSubmitError(res.message || l("暂未查询到该订单已付款，请确认支付后重试或重新下单。", "Payment confirmation not received yet. Retry after completing checkout or start a new order."));
        } catch (err) {
            if (controller.signal.aborted || !mountedRef.current || !openRef.current) return;
            setSubmitError(err instanceof Error ? err.message : l("查单失败，请稍后重试。", "Failed to check order status. Please try again."));
        } finally {
            if (pendingAbortRef.current === controller) pendingAbortRef.current = null;
            if (mountedRef.current) setReconcilingPendingTradeNo("");
        }
    };

    const handleSubmitCheckout = async () => {
        if (!selectedPlan || !paymentMethod || submitting || Boolean(reconcilingPendingTradeNo)) return;
        setSubmitError("");

        if (isStudioPlan && studioAction === "add_seats") {
            if (!selectedOwnedTeam || !canAddSeats) {
                setSubmitError(l("当前团队暂不可增购席位，请先续费或确认席位上限。", "Cannot add seats to this team right now. Renew the plan or check seat limits."));
                return;
            }
            if (effectiveAddSeats <= 0) {
                setSubmitError(l("请输入有效的增购席位数。", "Enter a valid number of seats to add."));
                return;
            }
        } else if (isStudioPlan && teamMode === "new" && !teamName.trim()) {
            setSubmitError(l("请先填写新团队名称。", "Enter a name for the new team."));
            return;
        }

        checkoutAbortRef.current?.abort();
        const controller = new AbortController();
        checkoutAbortRef.current = controller;
        const seq = ++checkoutSeqRef.current;
        const epoch = getBeefTVConnectionEpoch();
        const action: "subscribe" | "add_seats" = isStudioPlan ? studioAction : "subscribe";
        const fallbackTeamId = !isStudioPlan
            ? ""
            : action === "add_seats" || teamMode === "existing"
              ? selectedOwnedTeam?.team.id
              : undefined;

        setSubmitting(true);
        try {
            const payload =
                action === "add_seats"
                    ? {
                          action: "add_seats" as const,
                          team_public_id: selectedOwnedTeam?.team.id || "",
                          add_seats: effectiveAddSeats,
                          payment_method: paymentMethod,
                      }
                    : {
                          action: "subscribe" as const,
                          plan_code: selectedPlan.code,
                          billing_cycle: billingCycle,
                          payment_method: paymentMethod,
                          ...(isStudioPlan && teamMode === "existing" && selectedOwnedTeam
                              ? { team_public_id: selectedOwnedTeam.team.id }
                              : {}),
                          ...(isStudioPlan && teamMode === "new" ? { team_name: teamName.trim() } : {}),
                          ...(isStudioPlan && !subscribeSeatsLocked && effectiveExtraSeats > 0
                              ? { extra_seats: effectiveExtraSeats }
                              : {}),
                      };

            const res = await startBeefTVMembershipCheckout(payload, controller.signal);
            if (
                controller.signal.aborted ||
                !mountedRef.current ||
                !openRef.current ||
                seq !== checkoutSeqRef.current ||
                epoch !== getBeefTVConnectionEpoch()
            ) {
                return;
            }
            setSession({ action, fallbackTargetTeamId: fallbackTeamId, result: res });
        } catch (err) {
            if (
                controller.signal.aborted ||
                !mountedRef.current ||
                !openRef.current ||
                seq !== checkoutSeqRef.current ||
                epoch !== getBeefTVConnectionEpoch()
            ) {
                return;
            }
            setSubmitError(err instanceof Error ? err.message : l("发起支付失败，请稍后重试。", "Failed to start checkout. Please try again."));
        } finally {
            if (checkoutAbortRef.current === controller) checkoutAbortRef.current = null;
            if (mountedRef.current && seq === checkoutSeqRef.current) {
                setSubmitting(false);
            }
        }
    };

    const pendingOrderPrice = recentPendingOrder
        ? (String(recentPendingOrder.currency || "").toUpperCase() === "USD" || isUSD) && recentPendingOrder.amount_usd
            ? `$${recentPendingOrder.amount_usd}`
            : `¥${recentPendingOrder.amount_cny}`
        : "";

    return (
        <AppModal
            open={open}
            onCancel={handleRequestClose}
            footer={null}
            width={560}
            scrollBody
            destroyOnHidden
            title={l("云同步会员升级 / 续费", "Manage Plan & Billing")}
        >
            <div className="flex flex-col gap-3.5 py-1" data-canvas-keyboard-scope>
                {loading && !overview ? (
                    <div className="flex items-center justify-center py-10">
                        <Spin />
                    </div>
                ) : loadError ? (
                    <Callout
                        tone="error"

                        title={loadError}
                        action={
                            <Button size="sm" onClick={() => void loadMembershipInfo()}>
                                {l("重试", "Retry")}
                            </Button>
                        }
                    />
                ) : session ? (
                    <CloudSyncMembershipQRStage
                        key={session.result.tradeNo}
                        action={session.action}
                        currency={currency}
                        result={session.result}
                        fallbackTargetTeamId={session.fallbackTargetTeamId}
                        onBack={() => {
                            setSession(null);
                            setSubmitError("");
                        }}
                        onClose={handleRequestClose}
                        onSettled={onSettled}
                    />
                ) : (
                    <>
                        {recentPendingOrder ? (
                            <Callout
                                tone="info"

                                title={l(
                                    `发现近期未确认订单（${pendingOrderPrice} · ${recentPendingOrder.trade_no}）`,
                                    `Pending order found (${pendingOrderPrice} · ${recentPendingOrder.trade_no})`,
                                )}

                                action={
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        loading={reconcilingPendingTradeNo === recentPendingOrder.trade_no}
                                        disabled={submitting}
                                        onClick={() => void handleReconcilePendingOrder(recentPendingOrder)}
                                    >
                                        {l("查单确认", "Check Status")}
                                    </Button>
                                }
                            >{l("如果你刚刚已完成支付但提前关闭了窗口，可直接点击查单立即生效。", "If you already completed checkout and closed the tab, click Check Status to activate your plan.")}</Callout>
                        ) : null}

                        <CloudSyncMembershipPlanForm
                            currency={currency}
                            overview={overview}
                            paidPlans={paidPlans}
                            selectedPlan={selectedPlan}
                            isStudioPlan={isStudioPlan}
                            billingCycle={billingCycle}
                            onSelectBillingCycle={setBillingCycle}
                            onSelectPlan={(code) => {
                                setSelectedPlanCode(code);
                                setStudioAction("subscribe");
                                setSubmitError("");
                            }}
                            ownedTeams={ownedTeams}
                            selectedOwnedTeam={selectedOwnedTeam}
                            studioAction={studioAction}
                            teamMode={teamMode}
                            teamName={teamName}
                            onChangeStudioAction={(action, mode) => {
                                setStudioAction(action);
                                setTeamMode(mode);
                                setSubmitError("");
                            }}
                            onChangeTargetTeam={(val) => {
                                setTargetTeamId(val);
                                setSubmitError("");
                            }}
                            onChangeTeamName={setTeamName}
                            canAddSeats={canAddSeats}
                            subscribeSeatsLocked={subscribeSeatsLocked}
                            effectiveExtraSeats={effectiveExtraSeats}
                            maxExtraSeats={maxExtraSeats}
                            onChangeExtraSeats={setExtraSeats}
                            effectiveAddSeats={effectiveAddSeats}
                            maxAddSeats={maxAddSeats}
                            onChangeAddSeats={setAddSeats}
                            paymentMethods={paymentMethods}
                            paymentMethod={paymentMethod}
                            onSelectPaymentMethod={setPaymentMethod}
                            payableFen={payableFen}
                            submitError={submitError}
                            submitting={submitting}
                            submitDisabled={
                                !selectedPlan ||
                                paymentMethods.length === 0 ||
                                !paymentMethod ||
                                Boolean(reconcilingPendingTradeNo) ||
                                payableFen <= 0
                            }
                            onCancel={handleRequestClose}
                            onSubmit={() => void handleSubmitCheckout()}
                        />
                    </>
                )}
            </div>
        </AppModal>
    );
}
