import { useState } from "react";
import { Button } from "antd";

import { BrandLogo } from "@/components/brand/brand-logo";
import { logoutWebAuth, webAuthLoginUrl } from "@/services/api/web-edition";
import type { LocalUser, WebMembershipSummary } from "@/stores/use-user-store";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
    web_membership_required: "当前账号为免费版，网页版与云端媒体引擎仅对 Pro / Studio 会员开放。",
    invalid_grant: "登录授权已过期或失效，请重新发起 BeefTV 登录。",
    invalid_state: "登录会话校验已失效，请重新登录。",
    user_disabled: "当前 BeefTV 账号已被停用，请联系客服或切换其他账号。",
    oauth_callback_failed: "BeefTV 登录未能完成，请重试。",
};

const BEEFTV_CONSOLE_MEMBERSHIP_URL = "https://beeftv.cn/console/membership";

export function WebAuthGate({
    mode,
    authError = "",
    membership = null,
    user = null,
    onRefreshMembership,
}: {
    mode: "login" | "upgrade";
    authError?: string;
    membership?: WebMembershipSummary | null;
    user?: LocalUser | null;
    onRefreshMembership?: () => Promise<void> | void;
}) {
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");

    const handleLogin = () => {
        window.location.assign(webAuthLoginUrl());
    };

    const handleRefresh = async () => {
        if (!onRefreshMembership) {
            window.location.reload();
            return;
        }
        setBusy(true);
        setNotice("");
        try {
            await onRefreshMembership();
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "刷新会员状态失败，请稍后重试");
        } finally {
            setBusy(false);
        }
    };

    const handleLogout = async () => {
        setBusy(true);
        setNotice("");
        try {
            await logoutWebAuth();
            window.location.assign("/");
        } catch (error) {
            setNotice(error instanceof Error ? error.message : "退出登录失败，请稍后重试");
            setBusy(false);
        }
    };

    const errorDetail = authError ? (AUTH_ERROR_MESSAGES[authError] || `登录未完成（${authError}），请重试。`) : "";
    const isUpgradeGate = mode === "upgrade";

    return (
        <div
            data-testid={isUpgradeGate ? "web-auth-gate-upgrade" : "web-auth-gate-login"}
            className="app-user-workspace"
            style={{
                minHeight: "100vh",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
                background: "var(--user-page-bg, #f8f8fa)",
                color: "var(--user-ink, #1d1d21)",
            }}
        >
            <div
                style={{
                    width: "100%",
                    maxWidth: 460,
                    background: "var(--user-surface, #ffffff)",
                    border: "1px solid var(--user-border, rgba(0, 0, 0, 0.08))",
                    borderRadius: 20,
                    padding: "32px 28px",
                    boxShadow: "0 18px 48px rgba(0, 0, 0, 0.08)",
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
                    <BrandLogo
                        className="size-8 shrink-0 rounded-lg"
                        fallback={<span style={{ fontWeight: 700, fontSize: 16 }}>B</span>}
                        alt="BeefTV"
                    />
                    <div>
                        <div style={{ fontSize: 17, fontWeight: 600 }}>BeefTV Studio 网页版</div>
                        <div style={{ fontSize: 12, color: "var(--user-ink-muted, #686872)" }}>
                            云空间同源创作 · Pro / Studio 会员专享
                        </div>
                    </div>
                </div>

                {isUpgradeGate ? (
                    <>
                        <h1 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 8px" }}>
                            升级 Pro 或 Studio 后即可使用网页版
                        </h1>
                        <p style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--user-ink-muted, #686872)", margin: "0 0 18px" }}>
                            当前已登录账号「{user?.displayName || user?.username || "BeefTV 用户"}」（
                            {membership?.planName || membership?.planCode || "免费版"}）。网页版自动启用云空间同步与腾讯云端视频合成、语音转字幕与智能拆镜服务：Pro 版每月赠送 60 分钟，Studio 团队版每月赠送 300 分钟。
                        </p>
                        {notice ? (
                            <div style={{ marginBottom: 14, fontSize: 12.5, color: "#cf1322" }}>{notice}</div>
                        ) : null}
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <Button
                                type="primary"
                                size="large"
                                block
                                onClick={() => window.open(BEEFTV_CONSOLE_MEMBERSHIP_URL, "_blank", "noopener,noreferrer")}
                            >
                                前往 BeefTV 升级会员
                            </Button>
                            <div style={{ display: "flex", gap: 10 }}>
                                <Button size="large" style={{ flex: 1 }} loading={busy} onClick={() => void handleRefresh()}>
                                    我已开通，刷新状态
                                </Button>
                                <Button size="large" style={{ flex: 1 }} disabled={busy} onClick={() => void handleLogout()}>
                                    切换其他账号
                                </Button>
                            </div>
                        </div>
                    </>
                ) : (
                    <>
                        <h1 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 8px" }}>
                            使用 BeefTV 账号登录网页版
                        </h1>
                        <p style={{ fontSize: 13.5, lineHeight: 1.6, color: "var(--user-ink-muted, #686872)", margin: "0 0 18px" }}>
                            登录后将直接连接你的 BeefTV 云空间画布、个人/团队余额池与历史对话记录，零等待跨端接力创作。仅支持 Pro / Studio 会员进入。
                        </p>
                        {errorDetail ? (
                            <div
                                role="alert"
                                style={{
                                    marginBottom: 16,
                                    padding: "10px 12px",
                                    borderRadius: 10,
                                    background: "rgba(207, 19, 34, 0.08)",
                                    border: "1px solid rgba(207, 19, 34, 0.24)",
                                    fontSize: 13,
                                    lineHeight: 1.5,
                                    color: "#cf1322",
                                }}
                            >
                                {errorDetail}
                            </div>
                        ) : null}
                        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            <Button type="primary" size="large" block onClick={handleLogin}>
                                使用 BeefTV 账号登录
                            </Button>
                            {authError === "web_membership_required" ? (
                                <Button
                                    size="large"
                                    block
                                    onClick={() => window.open(BEEFTV_CONSOLE_MEMBERSHIP_URL, "_blank", "noopener,noreferrer")}
                                >
                                    前往了解 Pro / Studio 会员
                                </Button>
                            ) : null}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
