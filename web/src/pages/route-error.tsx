import { useEffect, useState } from "react";
import { Download, FolderOpen, Home, RefreshCw } from "lucide-react";
import { useNavigate, useRouteError } from "react-router";

import { WorkspaceSignalIcon } from "@/components/ui/aceternity/workspace-signal-icon";
import { useI18n } from "@/i18n";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { getClientDiagnosticSnapshot, getDiagnosticRuntime, recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { DEFAULT_DIAGNOSTIC_WINDOW_MS } from "@/services/diagnostics/diagnostic-window";
import { Button } from "@/components/ui/base/buttons";

function triggerBrowserJsonDownload(fileName: string, text: string) {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export default function RouteErrorPage() {
    const { l } = useI18n();
    const error = useRouteError();
    const navigate = useNavigate();
    const message = error instanceof Error ? error.message : l("页面暂时无法显示", "This page cannot be displayed right now");
    const [exporting, setExporting] = useState(false);
    const [notice, setNotice] = useState("");
    const [savedPath, setSavedPath] = useState("");
    const desktopBinding = getDesktopAppBinding();
    const canReveal = Boolean(savedPath) && typeof desktopBinding?.RevealDiagnosticBundle === "function";

    useEffect(() => {
        recordDiagnosticEvent({
            level: "error",
            category: "runtime",
            reason: "route_error_boundary",
            message,
            route: typeof window !== "undefined" ? window.location.pathname : undefined,
            stack: error instanceof Error ? error.stack : undefined,
        });
    }, [error, message]);

    const handleExportDiagnostics = async () => {
        if (exporting) return;
        setExporting(true);
        setNotice("");
        try {
            const to = new Date();
            const from = new Date(to.getTime() - DEFAULT_DIAGNOSTIC_WINDOW_MS);
            const snapshot = await getClientDiagnosticSnapshot({ from, to });
            const input = {
                from: from.toISOString(),
                to: to.toISOString(),
                description: `route_error:${message.slice(0, 240)}`,
                runtime: getDiagnosticRuntime(),
                clientEvents: snapshot.events,
                clientCoverage: snapshot.coverage,
            };
            try {
                const { downloadDiagnosticBundle, exportDiagnosticBundle } = await import("@/services/diagnostics/diagnostics-api");
                const download = await exportDiagnosticBundle(input);
                let latestPath = "";
                const status = await downloadDiagnosticBundle(download, (path) => {
                    latestPath = path;
                });
                if (status === "saved") {
                    setSavedPath(latestPath);
                    setNotice(
                        latestPath
                            ? l(`诊断包已保存（编号：${download.bundleId}），已打开所在文件夹。`, `Diagnostic bundle saved (ID: ${download.bundleId}). Folder opened.`)
                            : l(`诊断包已保存（编号：${download.bundleId}），请发送给支持人员。`, `Diagnostic bundle saved (ID: ${download.bundleId}). Please share it with support.`),
                    );
                } else {
                    setNotice(l("已取消保存诊断包。", "Diagnostic export cancelled."));
                }
                return;
            } catch {
                if (typeof desktopBinding?.ExportStartupDiagnostics === "function") {
                    try {
                        const offlineSaved = await desktopBinding.ExportStartupDiagnostics(JSON.stringify(input));
                        if (offlineSaved) {
                            setSavedPath(offlineSaved);
                            setNotice(l("离线诊断包已保存并打开所在文件夹，可直接发送给支持人员。", "Offline diagnostic bundle saved and folder opened. Share it with support."));
                        } else {
                            setNotice(l("已取消保存诊断包。", "Diagnostic export cancelled."));
                        }
                        return;
                    } catch {
                        // Fall through to browser JSON snapshot when Wails context or native export fails.
                    }
                }
                triggerBrowserJsonDownload("beeftv-route-error-diagnostics.json", JSON.stringify(input, null, 2));
                setNotice(l("本地服务暂未响应，已保存前端诊断快照，可发送给支持人员排查。", "Local service is unresponsive. Saved a client diagnostic snapshot for support."));
            }
        } catch {
            setNotice(l("导出诊断包未完成，请重试或截图反馈给支持人员。", "Failed to export diagnostics. Please retry or send a screenshot to support."));
        } finally {
            setExporting(false);
        }
    };

    const handleRevealBundle = async () => {
        if (!desktopBinding?.RevealDiagnosticBundle) return;
        try {
            await desktopBinding.RevealDiagnosticBundle();
        } catch {
            setNotice(l("无法自动打开文件夹，请前往下载目录查看。", "Unable to open folder automatically. Please check your downloads folder."));
        }
    };

    return (
        <main className="app-workspace-page app-user-workspace grid min-h-dvh place-items-center px-5 py-10">
            <section
                className="w-full max-w-lg border p-6 text-center"
                style={{
                    borderRadius: "var(--user-radius-card)",
                    borderColor: "var(--user-border)",
                    background: "var(--user-surface)",
                }}
            >
                <WorkspaceSignalIcon variant="error" size="lg" className="mx-auto" />
                <p className="mt-2 text-[12px] leading-[18px] font-medium" style={{ color: "var(--user-ink-muted)" }}>
                    {l("页面运行异常", "Runtime Error")}
                </p>
                <h1 className="mt-1.5 text-[16px] leading-[22px] font-medium" style={{ color: "var(--user-ink)" }}>
                    {l("当前页面没有正常加载", "This page failed to load properly")}
                </h1>
                <p className="mt-2 text-[14px] leading-[22px] [overflow-wrap:anywhere]" style={{ color: "var(--user-ink-muted)" }}>
                    {message}
                </p>
                {notice ? (
                    <p
                        role="status"
                        aria-live="polite"
                        className="mt-3 text-[12px] leading-[18px] [overflow-wrap:anywhere]"
                        style={{ color: "var(--user-ink)" }}
                    >
                        {notice}
                    </p>
                ) : null}
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                    <Button icon={<RefreshCw className="size-4" />} disabled={exporting} onClick={() => window.location.reload()}>
                        {l("重新加载", "Reload")}
                    </Button>
                    <Button icon={<Download className="size-4" />} loading={exporting} onClick={() => void handleExportDiagnostics()}>
                        {l("导出诊断包", "Export Diagnostics")}
                    </Button>
                    {canReveal ? (
                        <Button icon={<FolderOpen className="size-4" />} onClick={() => void handleRevealBundle()}>
                            {l("在文件夹中显示", "Show in Folder")}
                        </Button>
                    ) : null}
                    <Button variant="primary" icon={<Home className="size-4" />} disabled={exporting} onClick={() => navigate("/")}>
                        {l("返回主页", "Back to Home")}
                    </Button>
                </div>
            </section>
        </main>
    );
}
