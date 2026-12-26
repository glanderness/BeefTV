import { useEffect, useId, useState } from "react";
import { Slider } from "@/components/ui/base/slider";
import { Select } from "@/components/ui/base/select";
import { Check, Volume2 } from "lucide-react";

import { AppChangelogButton, APP_VERSION, formatAppVersionLabel } from "@/components/layout/app-changelog-modal";
import { requestDesktopUpdateRestart, requestDesktopUpdateSaveWarning } from "@/components/layout/desktop-update-ready-toast";
import { useDesktopUpdate } from "@/hooks/use-desktop-update";
import {
    desktopUpdateDetailLabel,
    desktopUpdateProgressPercent,
    formatDesktopVersionLabel,
    userFacingDesktopUpdateError,
} from "@/services/desktop-update";
import { useCanvasMemoryMode, type CanvasMemoryMode } from "@/lib/canvas/canvas-memory-policy";
import { clearVideoPreviewCache } from "@/services/api/resources";
import { useNetworkProxySetting } from "@/hooks/use-network-proxy-setting";
import {
    getTaskCompletionSoundEnabled,
    getTaskCompletionSoundPreset,
    getTaskCompletionSoundVolume,
    normalizeTaskCompletionSoundVolume,
    onTaskCompletionSoundChange,
    playTaskCompletionChime,
    TASK_COMPLETION_SOUND_PRESETS,
    type TaskCompletionSoundPreset,
} from "@/lib/task-completion-sound";
import { NETWORK_PROXY_OPTIONS, networkProxyDescription, networkProxySavedNotice, type NetworkProxyMode } from "@/services/api/network-proxy";
import {
    normalizeAssistantDefaultAutoBudgetCny,
    normalizeCloseWindowBehavior,
    type CloseWindowBehavior,
    type VideoDefaultAudioPreference,
} from "@/services/api/workspace-settings";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { formatBeefTVBudgetAmount, isBeefTVCreditsMode } from "@/services/api/beeftv-connection";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useThemeStore, type ThemePreference } from "@/stores/use-theme-store";
import { useWorkspaceSettingsStore } from "@/stores/use-workspace-settings-store";
import { AccountWebSearchRow } from "./account-web-search-row";
import { ConcurrencyRow } from "./concurrency-row";
import "./account-settings.css";
import "./general-settings-pane.css";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Switch } from "@/components/ui/base/switch";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const themes = [
    { label: "浅色", value: "light" },
    { label: "深色", value: "dark" },
    { label: "跟随系统", value: "system" },
] as const;

function AppearanceControl({ value, onChange }: { value: ThemePreference; onChange: (theme: ThemePreference) => void }) {
    const name = useId();

    return (
        <div className="account-appearance-control general-themes" role="radiogroup" aria-label="外观模式">
            {themes.map((theme) => (
                <label key={theme.value} className="general-theme-choice">
                    <input type="radio" name={name} value={theme.value} checked={value === theme.value} onChange={() => onChange(theme.value)} />
                    <span className="general-theme-preview" data-theme-preview={theme.value} aria-hidden="true">
                        <span className="general-theme-window" />
                        {value === theme.value && <Check size={14} strokeWidth={2.5} />}
                    </span>
                    {theme.label}
                </label>
            ))}
        </div>
    );
}

function CanvasPreviewSettings() {
    const [memoryMode, setMemoryMode] = useCanvasMemoryMode();
    const [clearing, setClearing] = useState(false);
    const [result, setResult] = useState<{ cleared: number } | { error: string } | null>(null);

    const clearPreviews = async () => {
        setResult(null);
        setClearing(true);
        try {
            const { cleared } = await clearVideoPreviewCache();
            setResult({ cleared });
        } catch (error) {
            setResult({ error: error instanceof Error ? error.message : "清理失败，请重试" });
        } finally {
            setClearing(false);
        }
    };

    return (
        <section className="general-group" aria-label="画布预览">
            <div className="account-setting-row">
                <h3 aria-description="降低预览清晰度可节省显存">画布显存与预览模式</h3>
                <SegmentedControl<CanvasMemoryMode>
                    className="account-appearance-control"
                    aria-label="画布显存与预览模式"
                    value={memoryMode}
                    options={[
                        { label: "正常", value: "normal", title: "根据画布缩放自动调整预览清晰度" },
                        { label: "低内存", value: "low-memory", title: "最高 512px，关闭悬停预播" },
                        { label: "安全模式", value: "thumbnail-only", title: "仅加载 256px 缩略图" },
                    ]}
                    onChange={setMemoryMode}
                />
            </div>
            <div className="account-setting-row">
                <div>
                    <h3>视频预览缓存</h3>
                    {result && ("error" in result ? (
                        <p role="alert" className="account-setting-error">{result.error}</p>
                    ) : (
                        <p role="status">{result.cleared ? `已清理 ${result.cleared} 个视频预览` : "暂无可清理的预览缓存"}</p>
                    ))}
                </div>
                <Button title="仅清理预览缓存，保留原视频文件" loading={clearing} onClick={clearPreviews}>
                    清理预览缓存
                </Button>
            </div>
        </section>
    );
}

export function GeneralSettingsPane({ active = true }: { active?: boolean }) {
    const webMode = isWebWorkspaceMode();
    const beefConnection = useOptionalBeefTVConnection()?.connection ?? null;
    const creditsMode = isBeefTVCreditsMode(beefConnection);
    const { message } = useFeedback();
    const allowPluginSidebarByDefault = useCreatorModeStore((state) => state.allowPluginSidebarByDefault);
    const setAllowPluginSidebarByDefault = useCreatorModeStore((state) => state.setAllowPluginSidebarByDefault);
    const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getTaskCompletionSoundEnabled());
    const [soundPreset, setSoundPreset] = useState<TaskCompletionSoundPreset>(() => getTaskCompletionSoundPreset());
    const [soundVolume, setSoundVolume] = useState<number>(() => getTaskCompletionSoundVolume());
    const failed = useWorkspaceSettingsStore(state => state.failedSettings);
    const theme = useThemeStore((state) => state.preference);
    const showHomeShowcase = useWorkspaceSettingsStore((state) => state.preferences.showHomeShowcase !== false);
    const assistantDefaultAutoBudgetCny = useWorkspaceSettingsStore((state) =>
        normalizeAssistantDefaultAutoBudgetCny(state.preferences.assistantDefaultAutoBudgetCny),
    );
    const videoDefaultAudio = useWorkspaceSettingsStore((state) => state.preferences.videoDefaultAudio);
    const savedWhisperUrl = useWorkspaceSettingsStore((state) => state.preferences.localWhisperBaseUrl || "");
    const autoDownloadUpdates = useWorkspaceSettingsStore((state) => state.preferences.autoDownloadUpdates !== false);
    const closeWindowBehavior = useWorkspaceSettingsStore((state) =>
        normalizeCloseWindowBehavior(state.preferences.closeWindowBehavior),
    );
    const platformKind = (() => {
        if (typeof navigator === "undefined") return "other";
        const ua = `${navigator.platform || ""} ${navigator.userAgent || ""}`;
        if (/mac/i.test(ua)) return "mac";
        if (/win/i.test(ua)) return "windows";
        return "linux";
    })();
    const [whisperUrlDraft, setWhisperUrlDraft] = useState(savedWhisperUrl);
    const [whisperSaving, setWhisperSaving] = useState(false);
    const proxyMode = useWorkspaceSettingsStore((state) => state.snapshot?.networkProxy?.mode);
    const updateWorkspaceSettings = useWorkspaceSettingsStore((state) => state.updateSettings);

    useEffect(() => {
        setWhisperUrlDraft(savedWhisperUrl);
    }, [savedWhisperUrl]);

    const saveLocalWhisperUrl = async (nextRaw: string) => {
        if (whisperSaving) return;
        const trimmed = nextRaw.trim();
        setWhisperSaving(true);
        try {
            const saved = await updateWorkspaceSettings({ localWhisperBaseUrl: trimmed });
            if (!saved) {
                setWhisperUrlDraft(savedWhisperUrl);
                return;
            }
            message.success(trimmed ? "本地 Whisper 字幕服务地址已保存" : "已清除本地 Whisper 地址");
        } finally {
            setWhisperSaving(false);
        }
    };
    const updater = useDesktopUpdate();
    const {
        state: updateState,
        runtime: updateRuntime,
        persistBusy: updatePersistBusy,
        actionBusy: updateActionBusy,
        backgroundDownload,
        backgroundDownloadError,
    } = updater;
    const installedVersion = formatAppVersionLabel(updateState.currentVersion || APP_VERSION);
    const latestVersion = formatDesktopVersionLabel(updateState.latestVersion);
    const updateEnabled = updateRuntime === "desktop" && updateState.status !== "disabled";
    const updateBusy = updatePersistBusy || updateActionBusy || updateState.status === "checking" || updateState.status === "downloading" || updateState.status === "installing";
    const updatePercent = desktopUpdateProgressPercent(updateState);
    const updateStatusSummary = (() => {
        if (!updateEnabled) {
            return null;
        }
        if (updatePersistBusy) return "正在保存工作区，完成后自动安装";
        switch (updateState.status) {
            case "checking":
                return "正在检查新版本…";
            case "downloading": {
                const detail = desktopUpdateDetailLabel(updateState);
                const pct = updatePercent !== null ? `（${updatePercent}%）` : "";
                const prefix = backgroundDownload ? "正在后台下载" : "正在下载";
                return `${prefix} ${latestVersion || "新版本"}${pct}${detail ? ` · ${detail}` : ""}`;
            }
            case "ready":
                return `新版本 ${latestVersion} 已下载就绪，重启即可完成更新`;
            case "available":
                return backgroundDownloadError
                    ? `发现新版本 ${latestVersion}（后台下载暂未完成：${backgroundDownloadError}）`
                    : `发现新版本 ${latestVersion}`;
            case "installing":
                return "正在准备更新，请保持应用开启";
            case "error":
                return userFacingDesktopUpdateError(updateState.error);
            case "idle":
                if (latestVersion && latestVersion === installedVersion) {
                    return "已是最新版本";
                }
                return null;
            default:
                return null;
        }
    })();

    const handleDesktopUpdateAction = () => {
        if (!updateEnabled || updateBusy) return;
        if (updateState.status === "ready") {
            requestDesktopUpdateRestart(updater.install);
            return;
        }
        if (updateState.status === "available") {
            void updater.download();
            return;
        }
        if (updateState.status === "error") {
            if (updater.canForceInstall && requestDesktopUpdateSaveWarning()) {
                return;
            }
            void updater.retry();
            return;
        }
        void updater.check();
    };

    const updateActionText = updatePersistBusy
        ? "正在保存"
        : updateState.status === "ready"
            ? "重启并更新"
            : updateState.status === "available"
                ? "下载更新"
                : updateState.status === "downloading"
                    ? "正在下载"
                    : updateState.status === "checking"
                        ? "检查中"
                        : updateState.status === "installing"
                            ? "正在安装"
                            : updateState.status === "error"
                                ? "重试更新"
                                : "检查更新";
    const {
        status: proxyStatus,
        loading: proxyLoading,
        saving: proxySaving,
        error: proxyError,
        refresh: refreshProxy,
        saveMode: saveProxyMode,
    } = useNetworkProxySetting(active && !webMode, proxyMode);

    useEffect(() => onTaskCompletionSoundChange(() => {
        setSoundEnabled(getTaskCompletionSoundEnabled());
        setSoundPreset(getTaskCompletionSoundPreset());
        setSoundVolume(getTaskCompletionSoundVolume());
    }), []);

    const handleProxyModeChange = async (mode: NetworkProxyMode) => {
        if (proxyStatus?.mode === mode || proxySaving) return;
        const next = await saveProxyMode(mode);
        if (next) {
            message.success(networkProxySavedNotice(mode, next.assistantRestartPending));
        }
    };

    return (
        <div className="general-settings">
            <section className="general-group" aria-label="外观与声音">
                <div className="account-setting-row">
                    <div>
                        <h3>外观</h3>
                        {failed.has("theme") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                    </div>
                    <AppearanceControl
                        value={theme}
                        onChange={(value) => {
                            void updateWorkspaceSettings({ theme: value });
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>任务完成提示音</h3>
                        {(failed.has("taskCompletionSound") || failed.has("taskCompletionSoundPreset") || failed.has("taskCompletionSoundVolume")) && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                    </div>
                    <div className="account-sound-stack">
                        <div className="account-sound-controls">
                            <Select
                                className="account-sound-select"
                                aria-label="提示音样式"
                                disabled={!soundEnabled}
                                value={soundPreset}
                                options={TASK_COMPLETION_SOUND_PRESETS.map((item) => ({
                                    value: item.value,
                                    label: item.label,
                                    title: item.description,
                                }))}
                                onChange={(value) => {
                                    const next = value as TaskCompletionSoundPreset;
                                    setSoundPreset(next);
                                    playTaskCompletionChime({ force: true, preset: next, volume: soundVolume });
                                    void updateWorkspaceSettings({ taskCompletionSoundPreset: next }).then((saved) => {
                                        if (!saved) {
                                            setSoundPreset(getTaskCompletionSoundPreset());
                                        }
                                    });
                                }}
                            />
                            <Button
                                aria-label="试听提示音"
                                disabled={!soundEnabled || soundVolume === 0}
                                title={!soundEnabled ? "开启任务完成提示音后可试听" : soundVolume === 0 ? "当前音量为 0%（静音），调高音量后可试听" : undefined}
                                icon={<Volume2 size={14} strokeWidth={1.8} aria-hidden="true" />}
                                onClick={() => playTaskCompletionChime({ force: true, preset: soundPreset, volume: soundVolume })}
                            >
                                试听
                            </Button>
                            <Switch
                                checked={soundEnabled}
                                aria-label="任务完成提示音"
                                onChange={(checked) => {
                                    setSoundEnabled(checked);
                                    void updateWorkspaceSettings({ taskCompletionSound: checked }).then((saved) => {
                                        if (!saved) {
                                            setSoundEnabled(useWorkspaceSettingsStore.getState().preferences.taskCompletionSound);
                                            return;
                                        }
                                        if (checked) {
                                            playTaskCompletionChime({
                                                force: true,
                                                preset: saved.preferences.taskCompletionSoundPreset ?? getTaskCompletionSoundPreset(),
                                                volume: saved.preferences.taskCompletionSoundVolume ?? getTaskCompletionSoundVolume(),
                                            });
                                        }
                                    });
                                }}
                            />
                        </div>
                        <div className="account-sound-volume-row" data-disabled={!soundEnabled || undefined} style={!soundEnabled ? { opacity: 0.45 } : undefined}>
                            <span className="account-sound-volume-label">音量</span>
                            <Slider
                                className="account-sound-volume-slider"
                                disabled={!soundEnabled}
                                min={0}
                                max={100}
                                step={5}
                                value={soundVolume}
                                ariaLabelForHandle="提示音音量"
                                ariaValueTextFormatterForHandle={(value) => (value === 0 ? "静音" : `${value ?? 0}%`)}
                                tooltip={{ formatter: (value) => (value === 0 ? "静音" : `${value ?? 0}%`) }}
                                onChange={(value) => {
                                    setSoundVolume(normalizeTaskCompletionSoundVolume(value));
                                }}
                                onChangeComplete={(value) => {
                                    const next = normalizeTaskCompletionSoundVolume(value);
                                    setSoundVolume(next);
                                    if (next > 0) {
                                        playTaskCompletionChime({ force: true, preset: soundPreset, volume: next });
                                    }
                                    void updateWorkspaceSettings({ taskCompletionSoundVolume: next }).then((saved) => {
                                        if (!saved) {
                                            setSoundVolume(getTaskCompletionSoundVolume());
                                        }
                                    });
                                }}
                            />
                            <span className="account-sound-volume-value">{soundVolume}%</span>
                        </div>
                    </div>
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>视频默认生成声音</h3>
                        {failed.has("videoDefaultAudio") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                    </div>
                    <SegmentedControl
                        className="account-appearance-control"
                        aria-label="视频默认生成声音"
                        value={videoDefaultAudio}
                        options={[
                            { label: "跟随模型", value: "model" },
                            { label: "默认开启", value: "on" },
                            { label: "默认关闭", value: "off" },
                        ]}
                        onChange={(value) => {
                            void updateWorkspaceSettings({ videoDefaultAudio: value as VideoDefaultAudioPreference });
                        }}
                    />
                </div>
            </section>
            <section className="general-group" aria-label="应用与更新">
                <div className="account-setting-row">
                    <div>
                        <h3>首页展示精选案例</h3>
                    </div>
                    <Switch
                        checked={showHomeShowcase}
                        aria-label="首页展示精选案例"
                        onChange={(checked) => {
                            void updateWorkspaceSettings({ showHomeShowcase: checked }).then((saved) => {
                                if (!saved) message.error("首页案例展示设置保存失败，请重试");
                            });
                        }}
                    />
                </div>
                {!webMode ? (
                    <div className={creditsMode ? "account-setting-row general-setting-row-stacked" : "account-setting-row"}>
                        <div>
                            <h3>内置助手默认放行方式</h3>
                            <div className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>仅作用于新开画布：按实际生成扣费，单画布累计不超过所选上限时自动执行，超出后暂停并弹出确认；已有对话的画布不受影响。</div>
                        </div>
                        <SegmentedControl
                            aria-label="内置助手默认放行方式"
                            value={assistantDefaultAutoBudgetCny}
                            options={[
                                { label: "生成前确认", value: 0 },
                                ...([20, 50, 100, 200].includes(assistantDefaultAutoBudgetCny) || assistantDefaultAutoBudgetCny <= 0
                                    ? []
                                    : [{ label: formatBeefTVBudgetAmount(assistantDefaultAutoBudgetCny, beefConnection), value: assistantDefaultAutoBudgetCny }]),
                                { label: formatBeefTVBudgetAmount(20, beefConnection), value: 20 },
                                { label: formatBeefTVBudgetAmount(50, beefConnection), value: 50 },
                                { label: formatBeefTVBudgetAmount(100, beefConnection), value: 100 },
                                { label: formatBeefTVBudgetAmount(200, beefConnection), value: 200 },
                            ]}
                            onChange={(value) => {
                                const next = normalizeAssistantDefaultAutoBudgetCny(Number(value));
                                void updateWorkspaceSettings({ assistantDefaultAutoBudgetCny: next }).then((saved) => {
                                    if (!saved) message.error("内置助手默认放行方式保存失败，请重试");
                                });
                            }}
                        />
                    </div>
                ) : null}
                {!webMode ? (
                    <>
                        <div className="account-setting-row">
                            <div>
                                <h3>关闭主窗口时</h3>
                                {failed.has("closeWindowBehavior") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                            </div>
                            <SegmentedControl
                                className="account-appearance-control"
                                aria-label="关闭主窗口时"
                                value={closeWindowBehavior}
                                options={[
                                    {
                                        label: platformKind === "mac" ? "保留后台运行" : platformKind === "windows" ? "最小化到托盘" : "最小化窗口",
                                        value: "tray",
                                    },
                                    { label: "直接退出", value: "quit" },
                                ]}
                                onChange={(value) => {
                                    void updateWorkspaceSettings({ closeWindowBehavior: value as CloseWindowBehavior });
                                }}
                            />
                        </div>
                        <div className="account-setting-row">
                            <div>
                                <h3>自动下载更新</h3>
                                {failed.has("autoDownloadUpdates") && <p role="alert" className="account-setting-error">保存失败，请重试</p>}
                            </div>
                            <Switch
                                checked={autoDownloadUpdates}
                                aria-label="自动下载更新"
                                onChange={(checked) => {
                                    void updateWorkspaceSettings({ autoDownloadUpdates: checked });
                                }}
                            />
                        </div>
                        <div className="account-setting-row">
                            <div>
                                <h3>侧栏默认显示插件</h3>
                                <div className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>默认关闭时插件入口收在「技能与插件 → 我的插件」；开启后，带侧栏入口的插件会显示在左侧栏，也可在插件详情里逐个调整显示位置。</div>
                            </div>
                            <Switch
                                checked={allowPluginSidebarByDefault}
                                aria-label="侧栏默认显示插件"
                                onChange={setAllowPluginSidebarByDefault}
                            />
                        </div>
                    </>
                ) : null}
            </section>
            {!webMode ? (
                <>
                    <section className="general-group" aria-label="并发设置">
                        <ConcurrencyRow setting="taskWorkerConcurrency" />
                        <ConcurrencyRow setting="cloudSyncConcurrency" />
                    </section>
                    <section className="general-group" aria-label="网络与服务">
                        <div className="account-setting-row">
                            <div>
                                <h3 aria-description={networkProxyDescription(proxyStatus, proxyLoading, Boolean(proxyError))}>
                                    网络代理
                                </h3>
                                {proxyStatus?.mode === "system" && (proxyStatus.autoConfigOnly || proxyStatus.effectiveMode !== "system") ? (
                                    <p role="status">{networkProxyDescription(proxyStatus, false, false)}</p>
                                ) : null}
                                {proxyStatus?.assistantRestartPending ? (
                                    <p role="status">助手空闲后自动生效</p>
                                ) : null}
                                {proxyError ? (
                                    <p role="alert" className="account-setting-error">{proxyError}</p>
                                ) : null}
                            </div>
                            {!proxyStatus && proxyError ? (
                                <Button loading={proxyLoading} onClick={() => void refreshProxy()}>重试</Button>
                            ) : (
                                <SegmentedControl
                                    className="account-proxy-control"
                                    aria-label="网络代理"
                                    value={proxyStatus?.mode ?? "direct"}
                                    disabled={proxyLoading || proxySaving || !proxyStatus}
                                    options={NETWORK_PROXY_OPTIONS}
                                    onChange={(value) => void handleProxyModeChange(value as NetworkProxyMode)}
                                />
                            )}
                        </div>
                        <AccountWebSearchRow enabled={active} />
                        <div className="account-setting-row">
                            <div>
                                <h3 aria-description="仅限本机或局域网，留空使用云端">本地 Whisper 字幕服务</h3>
                                {failed.has("localWhisperBaseUrl") && <p role="alert" className="account-setting-error">保存失败，请检查本机或局域网地址后重试</p>}
                            </div>
                            <div className="general-whisper-controls">
                                <Input
                                    aria-label="本地 Whisper 服务地址"
                                    placeholder="http://127.0.0.1:8178"
                                    value={whisperUrlDraft}
                                    disabled={whisperSaving}
                                    onChange={(event) => setWhisperUrlDraft(event.target.value)}
                                    onPressEnter={() => void saveLocalWhisperUrl(whisperUrlDraft)}
                                />
                                <Button
                                    variant="primary"
                                    loading={whisperSaving}
                                    disabled={whisperUrlDraft.trim() === savedWhisperUrl.trim()}
                                    onClick={() => void saveLocalWhisperUrl(whisperUrlDraft)}
                                >
                                    保存
                                </Button>
                                {savedWhisperUrl ? (
                                    <Button
                                        disabled={whisperSaving}
                                        onClick={() => {
                                            setWhisperUrlDraft("");
                                            void saveLocalWhisperUrl("");
                                        }}
                                    >
                                        清除
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    </section>
                </>
            ) : null}
            {!webMode && <CanvasPreviewSettings />}
            <section className="general-group" aria-label="关于与更新">
                <div className="account-setting-row">
                    <div>
                        <div className="general-version">
                            <h3>版本与更新日志</h3>
                            {installedVersion && <span>{installedVersion}</span>}
                        </div>
                        {updateStatusSummary && <p role="status">{updateStatusSummary}</p>}
                    </div>
                    <div className="account-setting-row-actions">
                        {!webMode && updateEnabled ? (
                            <Button
                                variant={updateState.status === "ready" ? "primary" : "default"}
                                loading={updateBusy}
                                onClick={handleDesktopUpdateAction}
                            >
                                {updateActionText}
                            </Button>
                        ) : null}
                        <AppChangelogButton appearance="button" version={installedVersion} label="更新日志" />
                    </div>
                </div>
            </section>
        </div>
    );
}
