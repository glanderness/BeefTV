import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { operationProgressView, type OperationProgress } from "@/lib/operation-progress";
import { useOperationProgress } from "@/stores/use-operation-progress";
import "./workspace-operation-progress.css";

export function FileOperationProgress({ progress, now = Date.now() }: { progress: OperationProgress; now?: number }) {
    const view = operationProgressView(progress, now);
    const indeterminate = view.percent === null && progress.phase !== "error";
    const ratio = view.percent === null ? 0 : Math.max(0, Math.min(1, view.percent / 100));
    return <div className="file-operation-progress" role="status" aria-live="polite">
        <div className="file-operation-stage"><span>{progress.detail}</span>{view.percent !== null ? <strong>{view.percent}%</strong> : null}</div>
        <div className="file-operation-bar" role="progressbar" aria-label={progress.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent ?? undefined} data-indeterminate={indeterminate || undefined}>
            <i style={indeterminate ? undefined : { transform: `scaleX(${ratio})` }} />
        </div>
        <div className="file-operation-metrics">{view.size ? <span>{view.size}</span> : null}{view.speed ? <span>{view.speed}</span> : null}{view.count ? <span>{view.count}</span> : null}</div>
        {view.timing ? <div className="file-operation-time">{view.timing}</div> : null}
    </div>;
}

function LiveFileOperationProgress({ progress }: { progress: OperationProgress }) {
    const active = progress.phase !== "done" && progress.phase !== "error";
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [active]);
    return <FileOperationProgress progress={progress} now={active ? Math.max(now, Date.now()) : now} />;
}

export function WorkspaceOperationProgress() {
    const entries = useOperationProgress(state => state.entries);
    const remove = useOperationProgress(state => state.remove);
    const [collapsed, setCollapsed] = useState(false);
    const operations = Object.values(entries).filter(item => !item.target);
    const active = operations.filter(item => item.phase !== "done" && item.phase !== "error").length;
    const hasError = operations.some(item => item.phase === "error");
    const prevActiveRef = useRef(active);
    useEffect(() => {
        if (active > 0 && prevActiveRef.current === 0) {
            setCollapsed(false);
        }
        prevActiveRef.current = active;
    }, [active]);
    useEffect(() => {
        if (!operations.length || active > 0 || hasError) return;
        const timer = setTimeout(() => setCollapsed(true), 2000);
        return () => clearTimeout(timer);
    }, [operations.length, active, hasError]);
    if (!operations.length) return null;
    const clearFinished = () => {
        for (const item of operations) {
            if (item.phase === "done" || item.phase === "error") remove(item.id);
        }
    };
    return <aside className="workspace-operation-tray" aria-label="文件处理进度" data-canvas-no-zoom>
        <div className="workspace-operation-heading">
            <button className="workspace-operation-toggle" type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
                <span>文件处理{active ? " · " + active + " 项进行中" : " · 已结束"}</span>{collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
            {active === 0 ? (
                <button className="workspace-operation-dismiss-all" type="button" aria-label="关闭全部进度" onClick={clearFinished}>
                    关闭全部
                </button>
            ) : null}
        </div>
        {!collapsed ? <div className="workspace-operation-list">{operations.map(item => <section key={item.id} className="workspace-operation-item" data-phase={item.phase}>
            <div className="workspace-operation-title">
                {item.phase === "error" ? <TriangleAlert size={15} /> : item.phase === "done" ? <Check size={15} /> : <LoaderCircle size={15} className="file-operation-spin" />}
                <strong title={item.title}>{item.title}</strong>
                {item.phase === "done" || item.phase === "error" ? <button type="button" aria-label={"关闭" + item.title + "进度"} onClick={() => remove(item.id)}><X size={14} /></button> : null}
            </div>
            <LiveFileOperationProgress progress={item} />
        </section>)}</div> : null}
    </aside>;
}
