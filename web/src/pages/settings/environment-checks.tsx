import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { browserCapabilities, browserChecks, checkEnvironment, desktopTransportChecks, type EnvironmentCheck } from "@/services/diagnostics/environment-check";
import { probeBrowserStorage } from "@/services/diagnostics/browser-environment";
import { getDesktopBootSnapshot, subscribeDesktopBootSnapshot } from "@/services/workspace-startup-state";
import { EnvironmentCheckList } from "@/components/account-settings/environment-check-list";
import { Button } from "@/components/ui/base/buttons";

export function EnvironmentChecks() {
    const bootSnapshot = useSyncExternalStore(subscribeDesktopBootSnapshot, getDesktopBootSnapshot, getDesktopBootSnapshot);
    const [checks, setChecks] = useState<EnvironmentCheck[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const active = useRef<AbortController | null>(null);
    async function run() {
        active.current?.abort();
        const controller = new AbortController();
        active.current = controller;
        setBusy(true);
        setError("");
        const storage = await probeBrowserStorage(controller.signal);
        if (controller.signal.aborted) return;
        const client = browserChecks({ ...browserCapabilities(), ...storage });
        try {
            const report = await checkEnvironment(true, controller.signal);
            if (controller.signal.aborted) return;
            setChecks([...report.checks, ...client]);
        } catch {
            if (controller.signal.aborted) return;
            setChecks(client);
            setError("本地服务检查未完成，以下仅为浏览器检查结果。请确认后端运行后重试。");
        } finally { if (!controller.signal.aborted) setBusy(false); }
    }
    useEffect(() => { void run(); return () => active.current?.abort(); }, []);
    const visibleChecks = [...desktopTransportChecks(bootSnapshot.transportMode), ...checks];
    return <section aria-label="环境自检" className="min-w-0 rounded-[var(--r-xl)] bg-foreground/[0.035] px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-medium">环境自检</h3>
            <Button size="sm" aria-label="重新检查" aria-busy={busy} disabled={busy} onClick={() => void run()}>{busy ? "检查中" : "重新检查"}</Button>
        </div>
        <p className="text-xs leading-5 text-foreground/65">仅补建缺失的临时目录。结果随诊断包导出。</p>
        {busy ? <p role="status" className="text-xs text-foreground/65">正在检查运行环境…</p> : null}
        {error ? <p role="alert" className="text-xs leading-5 text-destructive">{error}</p> : null}
        <EnvironmentCheckList checks={visibleChecks} busy={busy} />
    </section>;
}
