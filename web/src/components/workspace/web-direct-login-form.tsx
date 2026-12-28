import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, QrCode, Smartphone } from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { officialRegisterUrl, officialResetPasswordUrl } from "@/lib/official-site-urls";
import { ApiError } from "@/services/api/request";
import {
    directLoginWebAuth,
    getWebLoginMethods,
    type WebLoginMethods,
} from "@/services/api/web-edition";

export type LoginMethodTab = "password" | "phone" | "wechat";

export function WebDirectLoginForm({
    initialError = "",
    initialTab = "password",
    onAuthenticated,
    onOAuthLogin,
}: {
    initialError?: string;
    initialTab?: LoginMethodTab;
    onAuthenticated?: () => Promise<void> | void;
    onOAuthLogin: () => void;
}) {
    const { isEn, l } = useI18n();
    const [tab, setTab] = useState<LoginMethodTab>(isEn ? "password" : initialTab);
    const switchRef = useWorkspaceSwitchFade<HTMLFormElement>(tab);
    const [methods, setMethods] = useState<WebLoginMethods>({
        passwordEnabled: true,
        wechatEnabled: true,
        wechatQrcode: "",
        phoneSmsEnabled: false,
    });
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [phone, setPhone] = useState("");
    const [smsCode, setSmsCode] = useState("");
    const [wechatCode, setWechatCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [errorMessage, setErrorMessage] = useState(initialError);
    const [errorReason, setErrorReason] = useState("");

    useEffect(() => {
        setErrorMessage(initialError);
    }, [initialError]);

    useEffect(() => {
        let active = true;
        const controller = new AbortController();
        getWebLoginMethods(controller.signal)
            .then((res) => {
                if (active && res) setMethods(res);
            })
            .catch(() => {
                // Keep password login active when upstream metadata cannot be fetched in offline/preview mode.
            });
        return () => {
            active = false;
            controller.abort();
        };
    }, []);

    const handleTabChange = (nextTab: LoginMethodTab) => {
        setTab(nextTab);
        setErrorMessage("");
        setErrorReason("");
    };

    const submitCredentials = async (event: FormEvent) => {
        event.preventDefault();
        if (busy) return;
        setErrorMessage("");
        setErrorReason("");

        if (tab === "password") {
            if (!username.trim() || !password) {
                setErrorMessage(l("请输入账号和密码", "Please enter your account and password"));
                return;
            }
        } else if (tab === "wechat") {
            if (!wechatCode.trim()) {
                setErrorMessage(l("请输入微信扫码获得的验证码", "Please enter the WeChat verification code"));
                return;
            }
        } else {
            return;
        }

        setBusy(true);
        try {
            await directLoginWebAuth(
                tab === "password"
                    ? { method: "password", username: username.trim(), password }
                    : { method: "wechat", wechatCode: wechatCode.trim() },
            );
            if (onAuthenticated) {
                await onAuthenticated();
            } else {
                window.location.reload();
            }
        } catch (err) {
            if (err instanceof ApiError) {
                setErrorReason(err.reason || "");
                setErrorMessage(err.message || l("登录失败，请检查输入", "Sign-in failed. Please check your credentials."));
            } else {
                setErrorMessage(err instanceof Error ? err.message : l("登录失败，请稍后重试", "Sign-in failed. Please try again."));
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="web-login-form-shell">
            <div className="web-auth-brand-row web-login-brand-compact">
                <BrandLogo
                    theme="dark"
                    fallback={<span className="font-bold text-white">B</span>}
                    alt="BeefTV"
                />
                <span id="web-guest-login-title" className="web-auth-brand-name">{l("登录 BeefTV", "Sign in to BeefTV")}</span>
                <span className="web-auth-brand-badge">Web</span>
            </div>

            {!isEn ? (
                <div className="web-login-tabs" role="tablist" aria-label={l("登录方式", "Sign-in methods")}>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "password"}
                        className={`web-login-tab${tab === "password" ? " is-active" : ""}`}
                        onClick={() => handleTabChange("password")}
                    >
                        <KeyRound size={13} />
                        <span>{l("账号密码", "Password")}</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "phone"}
                        className={`web-login-tab${tab === "phone" ? " is-active" : ""}`}
                        onClick={() => handleTabChange("phone")}
                    >
                        <Smartphone size={13} />
                        <span>{l("手机验证码", "SMS Code")}</span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "wechat"}
                        className={`web-login-tab${tab === "wechat" ? " is-active" : ""}`}
                        onClick={() => handleTabChange("wechat")}
                    >
                        <QrCode size={13} />
                        <span>{l("微信扫码", "WeChat")}</span>
                    </button>
                </div>
            ) : null}

            {errorMessage ? (
                <div role="alert" className="web-auth-error web-login-error-box">
                    <span>{errorMessage}</span>
                    {errorReason === "two_fa_required" ? (
                        <button type="button" className="web-login-inline-action" onClick={onOAuthLogin}>
                            {l("前往官网完成两步验证登录", "Complete 2FA sign-in on the website")}
                        </button>
                    ) : null}
                </div>
            ) : null}

            <form ref={switchRef} className="web-login-fields" onSubmit={submitCredentials} noValidate>
                {(isEn || tab === "password") ? (
                    <>
                        <label className="web-login-field">
                            <span className="web-login-label">{l("账号 / 邮箱", "Account / Email")}</span>
                            <input
                                type="text"
                                name="username"
                                autoComplete="username"
                                placeholder={l("用户名或绑定邮箱", "Username or email address")}
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                className="web-login-input"
                            />
                        </label>
                        <label className="web-login-field">
                            <span className="web-login-label-row">
                                <span className="web-login-label">{l("密码", "Password")}</span>
                                <a href={officialResetPasswordUrl()} target="_blank" rel="noopener noreferrer" className="web-login-aux-link">
                                    {l("忘记密码", "Forgot password?")}
                                </a>
                            </span>
                            <span className="web-login-password-wrap">
                                <input
                                    type={showPassword ? "text" : "password"}
                                    name="password"
                                    autoComplete="current-password"
                                    placeholder={l("输入登录密码", "Enter your password")}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    className="web-login-input is-password"
                                />
                                <button
                                    type="button"
                                    className="web-login-eye-btn"
                                    aria-label={showPassword ? l("隐藏密码", "Hide password") : l("显示密码", "Show password")}
                                    onClick={() => setShowPassword((prev) => !prev)}
                                >
                                    {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                                </button>
                            </span>
                        </label>
                        <button type="submit" className="web-auth-cta-primary" disabled={busy}>
                            {busy ? l("登录中…", "Signing in…") : l("登录", "Sign in")}
                        </button>
                    </>
                ) : null}

                {!isEn && tab === "phone" ? (
                    <>
                        <label className="web-login-field">
                            <span className="web-login-label">手机号</span>
                            <div className="web-login-phone-row">
                                <span className="web-login-prefix">+86</span>
                                <input
                                    type="tel"
                                    name="phone"
                                    autoComplete="tel"
                                    placeholder="输入 11 位手机号"
                                    value={phone}
                                    onChange={(e) => setPhone(e.target.value)}
                                    disabled={!methods.phoneSmsEnabled}
                                    className="web-login-input"
                                />
                            </div>
                        </label>
                        <label className="web-login-field">
                            <span className="web-login-label">短信验证码</span>
                            <div className="web-login-code-row">
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    placeholder="6 位验证码"
                                    value={smsCode}
                                    onChange={(e) => setSmsCode(e.target.value)}
                                    disabled={!methods.phoneSmsEnabled}
                                    className="web-login-input"
                                />
                                <button type="button" className="web-auth-cta-secondary web-login-send-code" disabled={!methods.phoneSmsEnabled}>
                                    获取验证码
                                </button>
                            </div>
                        </label>
                        {!methods.phoneSmsEnabled ? (
                            <p className="web-login-hint">手机号验证码通道即将开放，请先使用账号密码或微信扫码登录。</p>
                        ) : null}
                        <button type="submit" className="web-auth-cta-primary" disabled={!methods.phoneSmsEnabled || busy}>
                            验证并登录
                        </button>
                    </>
                ) : null}

                {!isEn && tab === "wechat" ? (
                    <>
                        <div className="web-login-qr-stage">
                            {methods.wechatEnabled && methods.wechatQrcode ? (
                                <div className="web-login-qr-frame">
                                    <img src={methods.wechatQrcode} alt="BeefTV 微信登录二维码" />
                                </div>
                            ) : (
                                <div className="web-login-qr-empty">
                                    <QrCode size={28} />
                                    <span>当前环境未配置公众号二维码</span>
                                </div>
                            )}
                            <span className="web-login-qr-caption">
                                {methods.wechatEnabled && methods.wechatQrcode
                                    ? "微信扫码关注并回复「登录」，填入 6 位动态验证码"
                                    : "可使用官网微信授权，或切换账号密码登录"}
                            </span>
                        </div>
                        {methods.wechatEnabled ? (
                            <>
                                <label className="web-login-field">
                                    <span className="web-login-label">微信验证码</span>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        placeholder="输入公众号返回的验证码"
                                        value={wechatCode}
                                        onChange={(e) => setWechatCode(e.target.value)}
                                        className="web-login-input"
                                    />
                                </label>
                                <button type="submit" className="web-auth-cta-primary" disabled={busy}>
                                    {busy ? "验证中…" : "验证并登录"}
                                </button>
                            </>
                        ) : (
                            <button type="button" className="web-auth-cta-secondary" onClick={onOAuthLogin}>
                                前往官网微信授权登录
                            </button>
                        )}
                    </>
                ) : null}
            </form>

            <div className="web-login-footer">
                <span>
                    {l("还没有账号？", "New to BeefTV?")}{" "}
                    <a href={officialRegisterUrl()} target="_blank" rel="noopener noreferrer">
                        {l("注册", "Sign up")}
                    </a>
                </span>
                <span>·</span>
                <button type="button" className="web-login-footer-btn" onClick={onOAuthLogin}>
                    {l("官网授权 / 2FA 登录", "Continue with Google / OAuth")}
                </button>
            </div>
        </div>
    );
}
