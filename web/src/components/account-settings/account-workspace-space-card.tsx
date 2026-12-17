import { Button, Select } from "antd";
import { AlertTriangle, Check, ChevronDown, UserRound, Users } from "lucide-react";

import {
    findActiveBeefTVTeam,
    hasBeefTVTeamSpaces,
    teamSpaceInvalidReasonLabel,
    type BeefTVConnectionSummary,
    type BeefTVTeamSpaceSummary,
} from "@/services/api/beeftv-connection";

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
    const raw = connection?.balanceCny;
    const value = raw && /^-?\d+(?:\.\d{2})?$/.test(raw) && Number.isFinite(Number(raw))
        ? Number(raw).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : connection?.balance === "zero" ? "0.00" : "";
    return { label: "可用余额", value: value || "—", amount: Boolean(value) };
}

export function formatPersonalBalanceMeta(balanceCny?: string): string {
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
    return [
        {
            value: "",
            label: "个人空间",
            title: formatPersonalBalanceMeta(connection?.balanceCny),
            detail: personal.amount ? "¥" + personal.value : "",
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
    if (!hasBeefTVTeamSpaces(connection)) return null;
    const activeId = connection?.activeTeamId?.trim() || "";
    const active = findActiveBeefTVTeam(connection);
    const name = activeId ? active?.name || connection?.activeTeamName || activeId : "个人空间";
    const Icon = activeId ? Users : UserRound;
    return (
        <Select
            className="account-space-picker"
            aria-label={"切换工作空间与扣费池，当前为" + name}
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
    const reason = connection?.activeTeamInvalidReason?.trim();
    if (!reason || !connection?.activeTeamId) return null;
    return (
        <div className="account-space-invalid-banner" role="alert">
            <div className="account-space-invalid-text">
                <AlertTriangle size={16} aria-hidden />
                <span>
                    当前所选团队「{connection.activeTeamName || connection.activeTeamId}」暂不可用（{teamSpaceInvalidReasonLabel(reason)}），官方算力调用已暂停。
                </span>
            </div>
            <Button loading={busy} onClick={() => void onSwitchSpace("")}>切回个人空间</Button>
        </div>
    );
}
