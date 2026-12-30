import { Select } from "@/components/ui/base/select";
import { AlertTriangle, Check, ChevronDown, UserRound, Users } from "lucide-react";

import { useI18n } from "@/i18n";
import {
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    isBeefTVCreditsMode,
    isBeefTVUSDMode,
    teamSpaceInvalidReasonLabel,
    type BeefTVConnectionSummary,
    type BeefTVTeamSpaceSummary,
} from "@/services/api/beeftv-connection";
import { Button } from "@/components/ui/base/buttons";

function roleLabel(role: string): string {
    switch (role) {
        case "owner":
            return "所有者";
        case "admin":
            return "管理员";
        default:
            return "成员";
    }
}

function canViewTeamBalance(team: BeefTVTeamSpaceSummary) {
    return (team.role === "owner" || team.role === "admin") && Boolean(team.balanceCny);
}

function teamBalance(team: BeefTVTeamSpaceSummary) {
    const status = (value: string) => ({ label: "团队共享池", value, amount: false });
    if (team.status !== "active") return status("团队空间已停用");
    if (team.memberStatus !== "active") {
        return status(team.memberStatus === "frozen" ? "成员权限已冻结" : "已不在团队成员中");
    }
    if (canViewTeamBalance(team) && team.balanceCny) {
        return { label: "团队池余额", value: team.balanceCny, amount: true };
    }
    if (team.hasLimit && team.remainingLimitCny) {
        const label = team.limitMode === "monthly" ? "本月剩余限额" : "剩余消费限额";
        return { label, value: team.remainingLimitCny, amount: true };
    }
    return status(team.poolHasBalance ? "不限额 · 团队池有余" : "团队池余额不足");
}

export function formatTeamBalanceMeta(team: BeefTVTeamSpaceSummary): string {
    const { label, value, amount } = teamBalance(team);
    return amount ? label + " ¥" + value : value;
}

export function workspaceBalance(connection: BeefTVConnectionSummary | null) {
    if (connection?.activeTeamId) {
        const team = findActiveBeefTVTeam(connection);
        if (connection.activeTeamInvalidReason || !team) {
            return { label: "团队共享池", value: connection.activeTeamInvalidReason ? "团队不可用" : "—", amount: false };
        }
        return teamBalance(team);
    }
    return personalBalance(connection);
}

function personalBalance(connection: BeefTVConnectionSummary | null) {
    if (isBeefTVUSDMode(connection)) {
        const raw = connection?.balanceUsd;
        const value = raw && /^-?\d+(?:\.\d{2})?$/.test(raw) && Number.isFinite(Number(raw))
            ? Number(raw).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : connection?.balance === "zero" ? "0.00" : "";
        return { label: "Available Balance", value: value || "—", amount: Boolean(value), unit: "usd" as const };
    }
    if (isBeefTVCreditsMode(connection)) {
        const hasCredits = typeof connection?.creditsBalance === "number" && Number.isFinite(connection.creditsBalance);
        const value = hasCredits
            ? `${Math.max(0, Math.round(connection!.creditsBalance!)).toLocaleString("zh-CN")} 积分`
            : connection?.balance === "zero" ? "0 积分" : "";
        return { label: "可用积分", value: value || "—", amount: Boolean(value), unit: "credits" as const };
    }
    const raw = connection?.balanceCny;
    const value = raw && /^-?\d+(?:\.\d{2})?$/.test(raw) && Number.isFinite(Number(raw))
        ? Number(raw).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : connection?.balance === "zero" ? "0.00" : "";
    return { label: "可用余额", value: value || "—", amount: Boolean(value) };
}

export function formatBizExpiryDate(unixSec?: number): string {
    if (!unixSec || !Number.isFinite(unixSec) || unixSec <= 0) return "";
    const date = new Date(unixSec * 1000);
    if (Number.isNaN(date.getTime())) return "";
    const parts = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    return y && m && d ? `${y}-${m}-${d}` : "";
}

export function formatPersonalBalanceMeta(balanceCny?: string, connection?: BeefTVConnectionSummary | null): string {
    if (isBeefTVCreditsMode(connection) && typeof connection?.creditsBalance === "number" && Number.isFinite(connection.creditsBalance)) {
        return `个人积分 ${Math.max(0, Math.round(connection.creditsBalance)).toLocaleString("zh-CN")}`;
    }
    if (balanceCny && /^-?\d+(?:\.\d{2})?$/.test(balanceCny)) {
        return `个人余额 ¥${balanceCny}`;
    }
    return "消耗个人算力余额";
}

type SpaceProps = {
    connection: BeefTVConnectionSummary | null;
    busy: boolean;
    onSwitchSpace: (teamId: string) => Promise<boolean>;
};

export function accountSpaceOptions(connection: BeefTVConnectionSummary | null) {
    const teams = connection?.teams || [];
    const personal = personalBalance(connection);
    const isUSD = isBeefTVUSDMode(connection);
    return [
        {
            value: "",
            label: isUSD ? "Personal Space" : "个人空间",
            title: isUSD
                ? connection?.balanceUsd ? `Personal balance $${connection.balanceUsd}` : "Uses your personal USD balance"
                : formatPersonalBalanceMeta(connection?.balanceCny, connection),
            detail: personal.amount
                ? "unit" in personal && personal.unit === "credits"
                    ? personal.value
                    : "unit" in personal && personal.unit === "usd"
                        ? "$" + personal.value
                        : "¥" + personal.value
                : "",
            icon: UserRound,
            disabled: false,
        },
        ...teams.map((team) => {
            const { value, amount } = teamBalance(team);
            const disabled = team.status !== "active" || team.memberStatus !== "active";
            const role = roleLabel(team.role);
            const detail = amount
                ? (canViewTeamBalance(team) ? "¥" : "剩余 ¥") + value
                : disabled ? "不可用" : team.poolHasBalance ? role : "余额不足";
            return {
                value: team.id,
                label: team.name || team.id,
                title: [team.name || team.id, role, formatTeamBalanceMeta(team)].join(" · "),
                detail,
                icon: Users,
                disabled,
            };
        }),
    ];
}

type SpaceOption = ReturnType<typeof accountSpaceOptions>[number];

export function AccountSpaceOption({ option }: { option: SpaceOption }) {
    return (
        <span className="account-space-option" title={option.title}>
            <option.icon size={15} aria-hidden />
            <span className="account-space-option-name">{option.label}</span>
            <span className="account-space-option-detail">{option.detail}</span>
        </span>
    );
}

export function AccountSpacePicker({ connection, busy, onSwitchSpace }: SpaceProps) {
    const { l } = useI18n();
    if (!hasBeefTVTeamSpaces(connection)) return null;
    const isUSD = isBeefTVUSDMode(connection);
    const activeId = connection?.activeTeamId?.trim() || "";
    const active = findActiveBeefTVTeam(connection);
    const name = activeId ? active?.name || connection?.activeTeamName || activeId : (isUSD ? "Personal Space" : l("个人空间", "Personal Space"));
    const Icon = activeId ? Users : UserRound;
    return (
        <Select
            className="account-space-picker"
            aria-label={l(`切换工作空间与扣费池，当前为${name}`, `Switch workspace and billing pool, currently ${name}`)}
            title={name}
            prefix={<Icon size={15} aria-hidden />}
            suffixIcon={<ChevronDown size={14} aria-hidden />}
            menuItemSelectedIcon={<Check size={15} aria-hidden />}
            value={activeId}
            labelRender={() => name}
            options={accountSpaceOptions(connection)}
            disabled={busy}
            virtual={false}
            placement="bottomRight"
            popupMatchSelectWidth={280}
            classNames={{ popup: { root: "account-space-menu" } }}
            styles={{ popup: { root: { maxWidth: "calc(100vw - 24px)" } } }}
            optionRender={({ data }) => <AccountSpaceOption option={data} />}
            onChange={(id) => {
                if (id !== activeId) void onSwitchSpace(id);
            }}
        />
    );
}

export function AccountSpaceWarning({ connection, busy, onSwitchSpace }: SpaceProps) {
    const { l } = useI18n();
    const reason = connection?.activeTeamInvalidReason?.trim();
    if (!reason || !connection?.activeTeamId) return null;
    const teamLabel = connection.activeTeamName || connection.activeTeamId;
    return (
        <div className="account-space-invalid-banner" role="alert">
            <div className="account-space-invalid-text">
                <AlertTriangle size={16} aria-hidden />
                <span>
                    {l(
                        `当前所选团队「${teamLabel}」暂不可用（${teamSpaceInvalidReasonLabel(reason)}），官方算力调用已暂停。`,
                        `Selected team "${teamLabel}" is unavailable (${teamSpaceInvalidReasonLabel(reason)}). Generations are paused.`,
                    )}
                </span>
            </div>
            <Button loading={busy} onClick={() => void onSwitchSpace("")}>{l("切回个人空间", "Switch to Personal")}</Button>
        </div>
    );
}
