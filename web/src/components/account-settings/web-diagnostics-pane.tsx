import { App, Button } from "antd";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";

import { browserCapabilities, browserChecks, type EnvironmentCheck } from "@/services/diagnostics/environment-check";
import { probeBrowserStorage } from "@/services/diagnostics/browser-environment";
import { getClientDiagnosticSnapshot, getDiagnosticRuntime } from "@/services/diagnostics/client-diagnostics";
import { getWebCloudSpaceStatus, type WebCloudSpaceStatus } from "@/services/api/web-edition";

const STATUS_LABELS: Record<EnvironmentCheck["status"], string> = {
    pass: "正常",
    warning: "需留意",
    error: "需处理",
    repaired: "已修复",
    skipped: "可选",
    unknown: "未确认",
};

export function WebDiagnosticsPane() {
    const { message } = App.useApp();
    const [checks, setChecks] = useState<EnvironmentCheck[]>([]);
    const [cloudStatus, setCloudStatus] = useState<WebCloudSpaceStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [exporting, setExporting] = useState(false);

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

    const handleExportBrowserDiagnostics = async () => {
        setExporting(true);
        try {
            const to = new Date();
            const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
            const snapshot = await getClientDiagnosticSnapshot({ from, to });
            const payload = {
                profile: "web",
                exportedAt: to.toISOString(),
                runtime: getDiagnosticRuntime(),
                checks,
                cloudSpaceConnected: Boolean(cloudStatus?.connected),
                clientCoverage: snapshot.coverage,
                clientEvents: snapshot.events.slice(-200),
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `beeftv-web-diagnostics-${to.toISOString().slice(0, 10)}.json`;
            anchor.click();
            URL.revokeObjectURL(url);
            message.success("已导出脱敏网页版诊断报告");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导出失败，请重试");
        } finally {
            setExporting(false);
        }
    };

    return (
        <div className="account-settings-rows">
            <div className="account-model-connection account-setting-row">
                <div>
                    <h3>脱敏环境诊断报告</h3>
                    <p>导出当前浏览器兼容性检查与最近 24 小时前端运行日志（不含任何账号凭据与素材内容）</p>
                </div>
                <Button
                    type="primary"
                    icon={<Download className="size-4" />}
                    loading={exporting}
                    onClick={() => void handleExportBrowserDiagnostics()}
                >
                    导出报告
                </Button>
            </div>

            <section aria-label="浏览器与云端自检" className="pt-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-medium text-foreground">浏览器运行环境自检</h3>
                        <p className="mt-0.5 text-xs text-foreground/65">
                            {cloudStatus?.connected
                                ? "云空间与云端媒体处理网关连接正常"
                                : "验证浏览器缓存、画布渲染与云直传通道"}
                        </p>
                    </div>
                    <Button size="small" loading={busy} onClick={() => void runChecks()}>
                        重新检查
                    </Button>
                </div>
                <ul className="divide-y divide-border">
                    {checks.map((check) => (
                        <li key={check.id} className="py-2.5">
                            <div className="flex items-center justify-between gap-3 text-xs">
                                <span className="font-medium text-foreground">{check.title}</span>
                                <span className={check.status === "error" ? "shrink-0 text-red-500" : "shrink-0 text-foreground/65"}>
                                    {STATUS_LABELS[check.status]}
                                </span>
                            </div>
                            {check.status !== "pass" && check.detail ? (
                                <p className="mt-1 text-xs leading-5 text-foreground/65">{check.detail}</p>
                            ) : null}
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}
