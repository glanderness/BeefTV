import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
    BEEFTV_MEMBERSHIP_URL,
    CloudSyncQuotaCard,
    resolveCloudSyncMembershipFooter,
} from "@/components/cloud-sync/CloudSyncQuotaCard";
import type { CloudSyncStatus } from "@/services/api/cloud-sync";

function makeStatus(overrides: Partial<CloudSyncStatus> = {}): CloudSyncStatus {
    return {
        connected: true,
        enabled: true,
        user_id: "1",
        username: "Sunny",
        space_type: "personal",
        team_id: "",
        space_name: "个人云空间",
        plan_code: "free",
        plan_name: "Free 免费版",
        plan_status: "active",
        used_bytes: 512 * 1024 * 1024,
        quota_bytes: 1024 ** 3,
        monthly_download_limit_bytes: 5 * 1024 ** 3,
        monthly_download_used_bytes: 1024 ** 3,
        can_write: true,
        can_purge_trash: true,
        canvas_count: 2,
        blob_count: 8,
        max_blob_bytes: 200 * 1024 ** 2,
        device_name: "Sunny Mac",
        local_synced_count: 1,
        ...overrides,
    };
}

describe("CloudSyncQuotaCard membership upgrade & renewal footer", () => {
    it("points strictly to canonical beeftv.cn cloud-space URL", () => {
        expect(BEEFTV_MEMBERSHIP_URL).toBe("https://beeftv.cn/console/cloud-space");
    });

    it("communicates standalone payment separation on Free, Pro, Team, and expired states", () => {
        const freeFooter = resolveCloudSyncMembershipFooter(makeStatus({ plan_code: "free" }));
        expect(freeFooter.tone).toBe("muted");
        expect(freeFooter.actionLabel).toBe("升级云空间");
        expect(freeFooter.hint).toContain("会员独立支付，与算力余额分开");

        const proFooter = resolveCloudSyncMembershipFooter(makeStatus({ plan_code: " PRO " }));
        expect(proFooter.tone).toBe("muted");
        expect(proFooter.actionLabel).toBe("续费 / 管理云空间");
        expect(proFooter.hint).toContain("会员独立支付，与算力余额分开");

        // Team space with omitted plan_code must still classify as team, not personal Free
        const teamFooter = resolveCloudSyncMembershipFooter(makeStatus({ space_type: "team", plan_code: "" }));
        expect(teamFooter.tone).toBe("muted");
        expect(teamFooter.actionLabel).toBe("续费 / 管理云空间");
        expect(teamFooter.hint).toContain("团队管理员");
        expect(teamFooter.hint).toContain("会员独立支付，与算力余额分开");

        const expiredFooter = resolveCloudSyncMembershipFooter(makeStatus({ plan_code: "pro", can_write: false }));
        expect(expiredFooter.tone).toBe("warning");
        expect(expiredFooter.actionLabel).toBe("前往续费");
        expect(expiredFooter.hint).toContain("独立支付，与算力余额分开");

        const freeTeamFooter = resolveCloudSyncMembershipFooter(
            makeStatus({ space_type: "team", plan_status: "none", can_write: false, cloud_sync_seat_assigned: false }),
        );
        expect(freeTeamFooter.actionLabel).toBe("开通团队云空间");
        expect(freeTeamFooter.hint).toContain("团队共享算力池正常可用");

        const unassignedFooter = resolveCloudSyncMembershipFooter(
            makeStatus({ space_type: "team", plan_status: "active", can_write: false, cloud_sync_seat_assigned: false }),
        );
        expect(unassignedFooter.actionLabel).toBe("查看团队席位");
        expect(unassignedFooter.hint).toContain("不影响继续使用团队共享算力池");
    });

    it("renders clean non-error cards for free teams without cloud space and unassigned Studio members", () => {
        const notActivatedHtml = renderToStaticMarkup(
            createElement(CloudSyncQuotaCard, {
                loading: false,
                status: makeStatus({
                    space_type: "team",
                    team_id: "team_free_1",
                    space_name: "免费协作组",
                    role: "owner",
                    plan_status: "none",
                    can_write: false,
                    cloud_sync_seat_assigned: false,
                    quota_bytes: 0,
                }),
                selectedTeamId: "team_free_1",
                onSelectTeamId: () => {},
                busyKey: null,
                confirmPurgeTrash: false,
                onRequestPurgeTrash: () => {},
                onCancelPurgeTrash: () => {},
                onConfirmPurgeTrash: () => {},
                onOpenMembership: () => {},
            }),
        );
        expect(notActivatedHtml).toContain("该团队暂未开通团队云空间");
        expect(notActivatedHtml).toContain("不影响使用该团队的共享算力池");
        expect(notActivatedHtml).toContain("开通团队云空间");

        const unassignedHtml = renderToStaticMarkup(
            createElement(CloudSyncQuotaCard, {
                loading: false,
                status: makeStatus({
                    space_type: "team",
                    team_id: "team_studio_1",
                    space_name: "短剧一部",
                    role: "member",
                    plan_code: "studio",
                    plan_status: "active",
                    can_write: false,
                    cloud_sync_seat_assigned: false,
                }),
                selectedTeamId: "team_studio_1",
                onSelectTeamId: () => {},
                busyKey: null,
                confirmPurgeTrash: false,
                onRequestPurgeTrash: () => {},
                onCancelPurgeTrash: () => {},
                onConfirmPurgeTrash: () => {},
            }),
        );
        expect(unassignedHtml).toContain("你尚未获分配该团队的云同步席位");
        expect(unassignedHtml).toContain("不影响正常使用该团队的共享算力池");
    });

    it("renders single external upgrade link cleanly in CloudSyncQuotaCard markup", () => {
        const html = renderToStaticMarkup(
            createElement(CloudSyncQuotaCard, {
                loading: false,
                status: makeStatus({ plan_code: "free" }),
                selectedTeamId: "",
                onSelectTeamId: () => {},
                busyKey: null,
                confirmPurgeTrash: false,
                onRequestPurgeTrash: () => {},
                onCancelPurgeTrash: () => {},
                onConfirmPurgeTrash: () => {},
            }),
        );
        expect(html).toContain('data-testid="cloud-sync-upgrade-link"');
        expect(html).toContain(`href="${BEEFTV_MEMBERSHIP_URL}"`);
        expect(html).toContain("升级云空间");
        expect(html).toContain("会员独立支付，与算力余额分开");
    });
});
