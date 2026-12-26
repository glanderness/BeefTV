import { ChevronDown, CloudDownload, CloudUpload, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { formatSyncTime } from "./CloudSyncCanvasList";
import {
    cloudSyncStateMeta,
    getCloudSyncPreferencesStatus,
    pullCloudSyncPreferences,
    pushCloudSyncPreferences,
    type CloudSyncPreferencesStatus,
} from "@/services/api/cloud-sync";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { Button } from "@/components/ui/base/buttons";

// 用途：云同步弹窗内的个人安全偏好与助手指令同步条（仅外观、画布交互、AGENTS.md 与快捷指令；绝不上传密钥/代理/本地路径）。

type CloudSyncPreferencesStripProps = {
    visible: boolean;
    disabled?: boolean;
    refreshKey?: number;
    onSuccess?: (text: string) => void;
    initialStatus?: CloudSyncPreferencesStatus | null;
};

export function CloudSyncPreferencesStrip({
    visible,
    disabled = false,
    refreshKey = 0,
    onSuccess,
    initialStatus = null,
}: CloudSyncPreferencesStripProps) {
    const [expanded, setExpanded] = useState(false);
    const detailsId = useId();
    const [prefs, setPrefs] = useState<CloudSyncPreferencesStatus | null>(initialStatus);
    const [loading, setLoading] = useState(false);
    const [busyAction, setBusyAction] = useState<"push" | "pull" | null>(null);
    const [errorText, setErrorText] = useState("");

    const mountedRef = useRef(true);
    const abortRef = useRef<AbortController | null>(null);
    const seqRef = useRef(0);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            abortRef.current?.abort();
            abortRef.current = null;
        };
    }, []);

    const refreshStatus = useCallback(async () => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const seq = ++seqRef.current;
        setLoading(true);
        setErrorText("");
        try {
            const st = await getCloudSyncPreferencesStatus(controller.signal);
            if (controller.signal.aborted || !mountedRef.current || seq !== seqRef.current) return;
            setPrefs(st);
        } catch (err) {
            if (controller.signal.aborted || !mountedRef.current || seq !== seqRef.current) return;
            setPrefs(null);
            setErrorText(err instanceof Error ? err.message : "读取偏好同步状态失败");
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            if (mountedRef.current && seq === seqRef.current) setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (!visible) {
            abortRef.current?.abort();
            abortRef.current = null;
            return;
        }
        if (initialStatus) {
            setPrefs(initialStatus);
            return;
        }
        void refreshStatus();
    }, [visible, initialStatus, refreshKey, refreshStatus]);

    if (!visible) return null;

    const handlePush = async () => {
        if (busyAction || disabled) return;
        setBusyAction("push");
        setErrorText("");
        try {
            const next = await pushCloudSyncPreferences(true);
            if (!mountedRef.current) return;
            setPrefs(next);
            onSuccess?.(`个人偏好与助手指令已上传到云端 v${next.cloudRevision}`);
        } catch (err) {
            if (!mountedRef.current) return;
            setErrorText(err instanceof Error ? err.message : "上传偏好设置失败，请重试");
        } finally {
            if (mountedRef.current) setBusyAction(null);
        }
    };

    const handlePull = async () => {
        if (busyAction || disabled || !prefs?.cloudExists) return;
        setBusyAction("pull");
        setErrorText("");
        try {
            const next = await pullCloudSyncPreferences();
            if (!mountedRef.current) return;
            setPrefs(next);
            // Force immediate store hydration so pulled appearance/interaction settings apply
            // right away even when SSE is unavailable (e.g. same-origin-fallback mode).
            void useWorkspaceSettingsStore.getState().hydrateFromBackend();
            onSuccess?.("已拉取云端偏好与助手指令，外观与画布交互已实时生效");
        } catch (err) {
            if (!mountedRef.current) return;
            setErrorText(err instanceof Error ? err.message : "拉取云端偏好失败，请重试");
        } finally {
            if (mountedRef.current) setBusyAction(null);
        }
    };

    const badge = prefs ? cloudSyncStateMeta(prefs.syncState) : null;
    const isBusy = Boolean(busyAction) || disabled;

    return (
        <section data-testid="cloud-sync-preferences-strip" className="sync-prefs">
            <button type="button" className="sync-disclosure-trigger" aria-expanded={expanded} aria-controls={detailsId}
                aria-label="个人偏好与助手指令" onClick={() => setExpanded((v) => !v)}>
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span>偏好与指令</span>
                <ChevronDown size={14} aria-hidden="true" className="sync-disclosure-chevron" />
            </button>
            <div className="sync-actions">
                <Button size="sm" variant="text" icon={<CloudUpload size={17} aria-hidden="true" />}
                    loading={busyAction === "push"} disabled={isBusy || loading || !prefs} onClick={() => void handlePush()}
                    aria-label="上传偏好" title="上传偏好" />
                {prefs?.cloudExists && (
                    <Button size="sm" variant="text" icon={<CloudDownload size={17} aria-hidden="true" />}
                        loading={busyAction === "pull"} disabled={isBusy || loading} onClick={() => void handlePull()}
                        aria-label="拉取偏好" title="拉取偏好" />
                )}
            </div>
            {(badge || prefs) && (
                <p className="sync-note">
                    {[
                        badge && prefs?.syncState !== "diverged" ? badge.label : "",
                        prefs ? `${prefs.hasInstructions ? "含自定义工作规则 · " : ""}${prefs.promptCount} 条指令` : "",
                        prefs?.cloudExists ? [`云端 v${prefs.cloudRevision}`, prefs.lastDeviceName, prefs.cloudUpdatedAt && formatSyncTime(prefs.cloudUpdatedAt)].filter(Boolean).join(" · ") : "",
                    ].filter(Boolean).join(" · ")}
                </p>
            )}
            <p className="sync-note">请勿在规则或指令中写入密钥；密钥、代理与本地路径仅留本机；画布同步会自动附带你的私人助手会话。</p>
            {expanded && (
                <div id={detailsId} className="sync-note">
                    <p>同步外观、画布交互与快捷指令{prefs ? `（${prefs.hasInstructions ? "含自定义工作规则 · " : ""}${prefs.promptCount} 条指令）` : "，包括助手工作规则"}。</p>
                </div>
            )}
            {prefs?.syncState === "diverged" && <span className="sync-error">{badge?.label}</span>}
            {errorText && (
                <div role="alert" className="sync-error">
                    {errorText}
                    {!prefs && <Button variant="text" size="sm" onClick={() => void refreshStatus()}>重试</Button>}
                </div>
            )}
        </section>
    );
}
