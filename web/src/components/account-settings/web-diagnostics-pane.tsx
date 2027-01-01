import { CheckCircle2, ChevronDown, Copy, Download, Send } from "lucide-react";
import { useEffect, useState } from "react";

import { APP_VERSION } from "@/components/layout/app-changelog-modal";
import { Button } from "@/components/ui/base/buttons";
import { Checkbox } from "@/components/ui/base/checkbox";
import { TextArea } from "@/components/ui/base/input";
import { Select } from "@/components/ui/base/select";
import { useFeedback } from "@/components/ui/product/feedback";
import { useI18n } from "@/i18n";
import { getWebCloudSpaceStatus, submitWebFeedback, type WebCloudSpaceStatus, type WebFeedbackCategory } from "@/services/api/web-edition";
import { probeBrowserStorage } from "@/services/diagnostics/browser-environment";
import { getClientDiagnosticSnapshot, getDiagnosticRuntime } from "@/services/diagnostics/client-diagnostics";
import { browserCapabilities, browserChecks, type EnvironmentCheck } from "@/services/diagnostics/environment-check";
import { EnvironmentCheckList } from "./environment-check-list";

const MAX_FEEDBACK_DIAGNOSTICS_BYTES = 48_000;

function extractCanvasIdFromPath(pathname: string): string {
    const match = pathname.match(/\/canvas\/([^/?#]+)/);
    if (!match) return "";
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return match[1];
    }
}

function serializedByteLength(value: unknown): number {
    try {
        return new TextEncoder().encode(JSON.stringify(value)).length;
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

export function boundDiagnosticsForFeedback<T extends { clientEvents: unknown[]; checks: unknown[]; runtime: unknown }>(
    payload: T,
    maxBytes = MAX_FEEDBACK_DIAGNOSTICS_BYTES,
): Record<string, unknown> {
    const stepCounts = [120, 40, 10, 0];
    for (const count of stepCounts) {
        const candidate: Record<string, unknown> = {
            ...payload,
            clientEvents: count > 0 ? payload.clientEvents.slice(-count) : [],
            ...(payload.clientEvents.length > count ? { clientEventsTruncated: true } : {}),
        };
        if (serializedByteLength(candidate) <= maxBytes) return candidate;
    }
    const compact: Record<string, unknown> = {
        ...payload,
        clientEvents: [],
        clientEventsTruncated: payload.clientEvents.length > 0,
        checks: payload.checks.map((item) => {
            if (item && typeof item === "object" && "id" in item && "status" in item) {
                return { id: (item as { id: unknown }).id, status: (item as { status: unknown }).status };
            }
            return item;
        }),
    };
    if (serializedByteLength(compact) <= maxBytes) return compact;
    return {
        profile: "web",
        exportedAt: "exportedAt" in payload ? (payload as { exportedAt: unknown }).exportedAt : new Date().toISOString(),
        truncated: true,
    };
}

export function WebDiagnosticsPane() {
    const { l, locale } = useI18n();
    const { message } = useFeedback();

    const [category, setCategory] = useState<WebFeedbackCategory>("bug");
    const [feedbackText, setFeedbackText] = useState("");
    const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [submittedId, setSubmittedId] = useState("");

    const [checks, setChecks] = useState<EnvironmentCheck[]>([]);
    const [cloudStatus, setCloudStatus] = useState<WebCloudSpaceStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [exporting, setExporting] = useState(false);

    const categoryOptions: Array<{ value: WebFeedbackCategory; label: string }> = [
        { value: "bug", label: l("界面异常 / 报错", "Bug / Error") },
        { value: "generation", label: l("生成效果 / 模型问题", "Generation / Model") },
        { value: "billing", label: l("账单 / 额度问题", "Billing / Quota") },
        { value: "feature", label: l("功能建议", "Feature Request") },
        { value: "other", label: l("其他反馈", "Other") },
    ];

    const runChecks = async (signal?: AbortSignal) => {
        setBusy(true);
        try {
            const storage = await probeBrowserStorage(signal);
            if (signal?.aborted) return;
            const list = browserChecks({ ...browserCapabilities(), ...storage });
            setChecks(list);
            const cloud = await getWebCloudSpaceStatus(signal).catch(() => null);
            if (!signal?.aborted && cloud?.status) {
                setCloudStatus(cloud.status);
            }
        } finally {
            if (!signal?.aborted) setBusy(false);
        }
    };

    useEffect(() => {
        const controller = new AbortController();
        void runChecks(controller.signal);
        return () => controller.abort();
    }, []);

    const buildDiagnosticsSnapshot = async () => {
        const to = new Date();
        const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
        const snapshot = await getClientDiagnosticSnapshot({ from, to });
        return {
            profile: "web",
            exportedAt: to.toISOString(),
            runtime: getDiagnosticRuntime(),
            checks,
            cloudSpaceConnected: Boolean(cloudStatus?.connected),
            clientCoverage: snapshot.coverage,
            clientEvents: snapshot.events.slice(-120),
        };
    };

    const handleSubmitFeedback = async () => {
        const trimmed = feedbackText.trim();
        if (trimmed.length < 3) {
            message.warning(l("请至少输入 3 个字描述遇到的问题", "Please describe the issue (at least 3 characters)."));
            return;
        }
        setSubmitting(true);
        try {
            const diagnostics = includeDiagnostics
                ? await buildDiagnosticsSnapshot().then((snap) => boundDiagnosticsForFeedback(snap)).catch(() => null)
                : null;
            const pathname = typeof window !== "undefined" ? window.location.pathname : "";
            const res = await submitWebFeedback({
                category,
                message: trimmed,
                pagePath: pathname,
                canvasId: extractCanvasIdFromPath(pathname),
                locale,
                appVersion: APP_VERSION,
                diagnostics,
            });
            setSubmittedId(res.feedbackId);
            setFeedbackText("");
            message.success(l("反馈已提交，我们会尽快跟进", "Feedback sent. Thank you for helping improve BeefTV!"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : l("提交失败，请稍后重试", "Failed to submit feedback. Please try again."));
        } finally {
            setSubmitting(false);
        }
    };

    const handleExportBrowserDiagnostics = async () => {
        setExporting(true);
        try {
            const payload = await buildDiagnosticsSnapshot();
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `beeftv-web-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
            anchor.click();
            URL.revokeObjectURL(url);
            message.success(l("已导出脱敏网页版诊断报告", "Sanitized diagnostic report exported."));
        } catch (error) {
            message.error(error instanceof Error ? error.message : l("导出失败，请重试", "Export failed. Please try again."));
        } finally {
            setExporting(false);
        }
    };

    return (
        <div className="settings-stack">
            <section className="settings-group space-y-4" aria-label={l("问题反馈", "Send Feedback")}>
                <div>
                    <h3 className="text-sm font-medium text-foreground">{l("一键反馈", "Send Feedback")}</h3>
                    <p className="mt-0.5 text-xs text-foreground/65">
                        {l("遇到卡顿、报错或体验建议直接告诉我们，无需手动导出文件。", "Report bugs, generation issues, or ideas directly — no manual log exports required.")}
                    </p>
                </div>

                {submittedId ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-3 text-xs">
                        <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                            <span>
                                {l(`已收到你的反馈（编号 ${submittedId}）。`, `Feedback received (ID: ${submittedId}).`)}
                            </span>
                        </div>
                        <div className="flex items-center gap-2">
                            <Button
                                size="sm"
                                icon={<Copy className="size-3.5" />}
                                onClick={async () => {
                                    try {
                                        await navigator.clipboard.writeText(submittedId);
                                        message.success(l("已复制反馈编号", "Feedback ID copied"));
                                    } catch {
                                        message.error(l("复制失败，请手动复制编号", "Could not copy ID. Please copy it manually."));
                                    }
                                }}
                            >
                                {l("复制编号", "Copy ID")}
                            </Button>
                            <Button size="sm" onClick={() => setSubmittedId("")}>
                                {l("继续反馈", "Send Another")}
                            </Button>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="max-w-xs">
                            <Select
                                ariaLabel={l("问题类型", "Feedback category")}
                                value={category}
                                options={categoryOptions}
                                onChange={(val) => setCategory(val as WebFeedbackCategory)}
                            />
                        </div>
                        <TextArea
                            aria-label={l("问题描述", "Describe your feedback")}
                            value={feedbackText}
                            onChange={(e) => setFeedbackText(e.target.value)}
                            autoSize={{ minRows: 3, maxRows: 6 }}
                            maxLength={4000}
                            placeholder={l("简单描述刚才做了什么、哪里不对或希望怎么改进…", "What were you trying to do, what happened, or what would make this better…")}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <Checkbox
                                checked={includeDiagnostics}
                                onChange={(e) => setIncludeDiagnostics(Boolean(e.target.checked))}
                            >
                                <span className="text-xs text-foreground/75">
                                    {l("附带脱敏浏览器环境与近 24 小时日志（不含凭据和素材）", "Include sanitized browser diagnostics & last 24h logs (no credentials or media)")}
                                </span>
                            </Checkbox>
                            <Button
                                variant="primary"
                                icon={<Send className="size-4" />}
                                loading={submitting}
                                disabled={feedbackText.trim().length < 3}
                                onClick={() => void handleSubmitFeedback()}
                            >
                                {l("提交反馈", "Submit Feedback")}
                            </Button>
                        </div>
                    </div>
                )}
            </section>

            <details className="settings-group group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-foreground/75 hover:text-foreground">
                    <span>{l("高级：浏览器自检与离线报告", "Advanced: Browser Self-Check & Offline Report")}</span>
                    <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden="true" />
                </summary>
                <div className="mt-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-foreground/65">
                            {cloudStatus?.connected
                                ? l("云空间与云端媒体处理网关连接正常", "Cloud Space and media processing gateway are connected.")
                                : l("验证浏览器缓存、画布渲染与云直传通道", "Verify browser cache, canvas rendering, and direct cloud upload.")}
                        </p>
                        <div className="flex items-center gap-2">
                            <Button size="sm" loading={busy} onClick={() => void runChecks()}>
                                {l("重新检查", "Re-check")}
                            </Button>
                            <Button
                                size="sm"
                                icon={<Download className="size-3.5" />}
                                loading={exporting}
                                onClick={() => void handleExportBrowserDiagnostics()}
                            >
                                {l("导出 JSON", "Export JSON")}
                            </Button>
                        </div>
                    </div>
                    <EnvironmentCheckList checks={checks} busy={busy} />
                </div>
            </details>
        </div>
    );
}
