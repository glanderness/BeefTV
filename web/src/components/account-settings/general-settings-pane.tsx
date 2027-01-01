import { useEffect, useId, useState } from "react";
import { Slider } from "@/components/ui/base/slider";
import { Select } from "@/components/ui/base/select";
import { Check, Volume2 } from "lucide-react";

import { AppChangelogButton, APP_VERSION, formatDisplayAppVersion } from "@/components/layout/app-changelog-modal";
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
import { saveWebLocalePreference } from "@/services/web-default-models";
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
import { useI18n, type LocalePreference } from "@/i18n";

function AppearanceControl({ value, onChange }: { value: ThemePreference; onChange: (theme: ThemePreference) => void }) {
    const name = useId();
    const { t } = useI18n();
    const themes = [
        { label: t("settings.general.themeLight"), value: "light" as const },
        { label: t("settings.general.themeDark"), value: "dark" as const },
        { label: t("settings.general.themeSystem"), value: "system" as const },
    ];

    return (
        <div className="account-appearance-control general-themes" role="radiogroup" aria-label={t("settings.general.appearanceModeAria")}>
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
    const { t } = useI18n();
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
            setResult({ error: error instanceof Error ? error.message : t("settings.general.clearFailed") });
        } finally {
            setClearing(false);
        }
    };

    return (
        <section className="general-group" aria-label={t("settings.general.canvasPreviewSection")}>
            <div className="account-setting-row">
                <h3 aria-description={t("settings.general.canvasMemoryModeDesc")}>{t("settings.general.canvasMemoryMode")}</h3>
                <SegmentedControl<CanvasMemoryMode>
                    className="account-appearance-control"
                    aria-label={t("settings.general.canvasMemoryMode")}
                    value={memoryMode}
                    options={[
                        { label: t("settings.general.memoryNormal"), value: "normal", title: t("settings.general.memoryNormalTip") },
                        { label: t("settings.general.memoryLow"), value: "low-memory", title: t("settings.general.memoryLowTip") },
                        { label: t("settings.general.memorySafe"), value: "thumbnail-only", title: t("settings.general.memorySafeTip") },
                    ]}
                    onChange={setMemoryMode}
                />
            </div>
            <div className="account-setting-row">
                <div>
                    <h3>{t("settings.general.videoPreviewCache")}</h3>
                    {result && ("error" in result ? (
                        <p role="alert" className="account-setting-error">{result.error}</p>
                    ) : (
                        <p role="status">{result.cleared ? t("settings.general.videoPreviewCleared", { count: result.cleared }) : t("settings.general.videoPreviewEmpty")}</p>
                    ))}
                </div>
                <Button title={t("settings.general.videoPreviewClearTip")} loading={clearing} onClick={clearPreviews}>
                    {t("settings.general.videoPreviewClearBtn")}
                </Button>
            </div>
        </section>
    );
}

export function GeneralSettingsPane({ active = true }: { active?: boolean }) {
    const { t, l, preference: localePreference, setPreference: setLocalePreference } = useI18n();
    const soundPresetLabelEn: Record<TaskCompletionSoundPreset, { label: string; description: string }> = {
        chime: { label: "Crisp Chime", description: "Bright two-tone notification" },
        glass: { label: "Crystal Bell", description: "Clear glass overtone" },
        marimba: { label: "Marimba Triad", description: "Warm ascending three-note chime" },
        chord: { label: "Warm Chord", description: "Soft arpeggiated chord" },
        bubble: { label: "Water Drop", description: "Light crisp pop" },
        bell: { label: "Wind Chime", description: "Gentle high wind bell" },
    };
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
            message.success(trimmed ? t("settings.general.localWhisperSaved") : t("settings.general.localWhisperCleared"));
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
    const installedVersion = formatDisplayAppVersion(updateState.currentVersion || APP_VERSION, webMode);
    const latestVersion = formatDesktopVersionLabel(updateState.latestVersion);
    const updateEnabled = updateRuntime === "desktop" && updateState.status !== "disabled";
    const updateBusy = updatePersistBusy || updateActionBusy || updateState.status === "checking" || updateState.status === "downloading" || updateState.status === "installing";
    const updatePercent = desktopUpdateProgressPercent(updateState);
    const updateStatusSummary = (() => {
        if (!updateEnabled) {
            return null;
        }
        if (updatePersistBusy) return t("settings.general.updateSaving");
        switch (updateState.status) {
            case "checking":
                return t("settings.general.updateChecking");
            case "downloading": {
                const detail = desktopUpdateDetailLabel(updateState);
                const pct = updatePercent !== null ? ` (${updatePercent}%)` : "";
                const prefix = backgroundDownload ? t("settings.general.updateDownloadingBg") : t("settings.general.updateDownloading");
                return `${prefix} ${latestVersion || t("settings.general.updateNewVersion")}${pct}${detail ? ` · ${detail}` : ""}`;
            }
            case "ready":
                return t("settings.general.updateReady", { version: latestVersion });
            case "available":
                return backgroundDownloadError
                    ? t("settings.general.updateAvailableBgErr", { version: latestVersion, error: backgroundDownloadError })
                    : t("settings.general.updateAvailable", { version: latestVersion });
            case "installing":
                return t("settings.general.updateInstalling");
            case "error":
                return userFacingDesktopUpdateError(updateState.error);
            case "idle":
                if (latestVersion && latestVersion === installedVersion) {
                    return t("settings.general.updateLatest");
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
        ? t("settings.general.btnSaving")
        : updateState.status === "ready"
            ? t("settings.general.btnRestartUpdate")
            : updateState.status === "available"
                ? t("settings.general.btnDownloadUpdate")
                : updateState.status === "downloading"
                    ? t("settings.general.btnDownloading")
                    : updateState.status === "checking"
                        ? t("settings.general.btnChecking")
                        : updateState.status === "installing"
                            ? t("settings.general.btnInstalling")
                            : updateState.status === "error"
                                ? t("settings.general.btnRetryUpdate")
                                : t("settings.general.btnCheckUpdate");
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
            <section className="general-group" aria-label={t("settings.general.appearanceAndSound")}>
                <div className="account-setting-row">
                    <div>
                        <h3>{t("settings.general.language")}</h3>
                        <div className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>{t("settings.general.languageHint")}</div>
                    </div>
                    <SegmentedControl<LocalePreference>
                        className="account-appearance-control"
                        aria-label={t("settings.general.language")}
                        value={localePreference}
                        options={[
                            { label: t("settings.general.languageAuto"), value: "auto" },
                            { label: t("settings.general.languageZh"), value: "zh-CN" },
                            { label: t("settings.general.languageEn"), value: "en" },
                        ]}
                        onChange={(value) => {
                            setLocalePreference(value);
                            if (isWebWorkspaceMode()) {
                                saveWebLocalePreference(value);
                            }
                        }}
                    />
                </div>
                <div className="account-setting-row">
                    <div>
                        <h3>{t("settings.general.appearance")}</h3>
                        {failed.has("theme") && <p role="alert" className="account-setting-error">{t("common.saveFailed")}</p>}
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
                        <h3>{t("settings.general.taskSound")}</h3>
                        {(failed.has("taskCompletionSound") || failed.has("taskCompletionSoundPreset") || failed.has("taskCompletionSoundVolume")) && <p role="alert" className="account-setting-error">{t("common.saveFailed")}</p>}
                    </div>
                    <div className="account-sound-stack">
                        <div className="account-sound-controls">
                            <Select
                                className="account-sound-select"
                                aria-label={t("settings.general.soundStyleAria")}
                                disabled={!soundEnabled}
                                value={soundPreset}
                                options={TASK_COMPLETION_SOUND_PRESETS.map((item) => ({
                                    value: item.value,
                                    label: l(item.label, soundPresetLabelEn[item.value].label),
                                    title: l(item.description, soundPresetLabelEn[item.value].description),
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
                                aria-label={t("settings.general.soundPreviewAria")}
                                disabled={!soundEnabled || soundVolume === 0}
                                title={!soundEnabled ? t("settings.general.soundEnableFirst") : soundVolume === 0 ? t("settings.general.soundMutedHint") : undefined}
                                icon={<Volume2 size={14} strokeWidth={1.8} aria-hidden="true" />}
                                onClick={() => playTaskCompletionChime({ force: true, preset: soundPreset, volume: soundVolume })}
                            >
                                {t("settings.general.soundPreview")}
                            </Button>
                            <Switch
                                checked={soundEnabled}
                                aria-label={t("settings.general.taskSound")}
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
                            <span className="account-sound-volume-label">{t("settings.general.volume")}</span>
                            <Slider
                                className="account-sound-volume-slider"
                                disabled={!soundEnabled}
                                min={0}
                                max={100}
                                step={5}
                                value={soundVolume}
                                ariaLabelForHandle={t("settings.general.volumeAria")}
                                ariaValueTextFormatterForHandle={(value) => (value === 0 ? t("settings.general.muted") : `${value ?? 0}%`)}
                                tooltip={{ formatter: (value) => (value === 0 ? t("settings.general.muted") : `${value ?? 0}%`) }}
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
                        <h3>{t("settings.general.videoDefaultAudio")}</h3>
                        {failed.has("videoDefaultAudio") && <p role="alert" className="account-setting-error">{t("common.saveFailed")}</p>}
                    </div>
                    <SegmentedControl
                        className="account-appearance-control"
                        aria-label={t("settings.general.videoDefaultAudio")}
                        value={videoDefaultAudio}
                        options={[
                            { label: t("settings.general.videoAudioFollowModel"), value: "model" },
                            { label: t("settings.general.videoAudioOn"), value: "on" },
                            { label: t("settings.general.videoAudioOff"), value: "off" },
                        ]}
                        onChange={(value) => {
                            void updateWorkspaceSettings({ videoDefaultAudio: value as VideoDefaultAudioPreference });
                        }}
                    />
                </div>
            </section>
            <section className="general-group" aria-label={t("settings.general.appAndUpdates")}>
                <div className="account-setting-row">
                    <div>
                        <h3>{t("settings.general.showHomeShowcase")}</h3>
                    </div>
                    <Switch
                        checked={showHomeShowcase}
                        aria-label={t("settings.general.showHomeShowcase")}
                        onChange={(checked) => {
                            void updateWorkspaceSettings({ showHomeShowcase: checked }).then((saved) => {
                                if (!saved) message.error(t("settings.general.showHomeShowcaseError"));
                            });
                        }}
                    />
                </div>
                {!webMode ? (
                    <div className={creditsMode ? "account-setting-row general-setting-row-stacked" : "account-setting-row"}>
                        <div>
                            <h3>{t("settings.general.assistantAutoBudget")}</h3>
                            <div className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>{t("settings.general.assistantAutoBudgetDesc")}</div>
                        </div>
                        <SegmentedControl
                            aria-label={t("settings.general.assistantAutoBudget")}
                            value={assistantDefaultAutoBudgetCny}
                            options={[
                                { label: t("settings.general.assistantAutoBudgetConfirm"), value: 0 },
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
                                    if (!saved) message.error(t("settings.general.assistantAutoBudgetError"));
                                });
                            }}
                        />
                    </div>
                ) : null}
                {!webMode ? (
                    <>
                        <div className="account-setting-row">
                            <div>
                                <h3>{t("settings.general.closeWindow")}</h3>
                                {failed.has("closeWindowBehavior") && <p role="alert" className="account-setting-error">{t("common.saveFailed")}</p>}
                            </div>
                            <SegmentedControl
                                className="account-appearance-control"
                                aria-label={t("settings.general.closeWindow")}
                                value={closeWindowBehavior}
                                options={[
                                    {
                                        label: platformKind === "mac" ? t("settings.general.closeWindowMacTray") : platformKind === "windows" ? t("settings.general.closeWindowWinTray") : t("settings.general.closeWindowLinuxTray"),
                                        value: "tray",
                                    },
                                    { label: t("settings.general.closeWindowQuit"), value: "quit" },
                                ]}
                                onChange={(value) => {
                                    void updateWorkspaceSettings({ closeWindowBehavior: value as CloseWindowBehavior });
                                }}
                            />
                        </div>
                        <div className="account-setting-row">
                            <div>
                                <h3>{t("settings.general.autoDownloadUpdates")}</h3>
                                {failed.has("autoDownloadUpdates") && <p role="alert" className="account-setting-error">{t("common.saveFailed")}</p>}
                            </div>
                            <Switch
                                checked={autoDownloadUpdates}
                                aria-label={t("settings.general.autoDownloadUpdates")}
                                onChange={(checked) => {
                                    void updateWorkspaceSettings({ autoDownloadUpdates: checked });
                                }}
                            />
                        </div>
                        <div className="account-setting-row">
                            <div>
                                <h3>{t("settings.general.sidebarPluginsDefault")}</h3>
                                <div className="text-xs leading-5" style={{ color: "var(--user-ink-muted)" }}>{t("settings.general.sidebarPluginsDesc")}</div>
                            </div>
                            <Switch
                                checked={allowPluginSidebarByDefault}
                                aria-label={t("settings.general.sidebarPluginsDefault")}
                                onChange={setAllowPluginSidebarByDefault}
                            />
                        </div>
                    </>
                ) : null}
            </section>
            {!webMode ? (
                <>
                    <section className="general-group" aria-label={t("settings.general.concurrencySection")}>
                        <ConcurrencyRow setting="taskWorkerConcurrency" />
                        <ConcurrencyRow setting="cloudSyncConcurrency" />
                    </section>
                    <section className="general-group" aria-label={t("settings.general.networkSection")}>
                        <div className="account-setting-row">
                            <div>
                                <h3 aria-description={networkProxyDescription(proxyStatus, proxyLoading, Boolean(proxyError))}>
                                    {t("settings.general.networkProxy")}
                                </h3>
                                {proxyStatus?.mode === "system" && (proxyStatus.autoConfigOnly || proxyStatus.effectiveMode !== "system") ? (
                                    <p role="status">{networkProxyDescription(proxyStatus, false, false)}</p>
                                ) : null}
                                {proxyStatus?.assistantRestartPending ? (
                                    <p role="status">{t("settings.general.assistantRestartPending")}</p>
                                ) : null}
                                {proxyError ? (
                                    <p role="alert" className="account-setting-error">{proxyError}</p>
                                ) : null}
                            </div>
                            {!proxyStatus && proxyError ? (
                                <Button loading={proxyLoading} onClick={() => void refreshProxy()}>{t("common.retry")}</Button>
                            ) : (
                                <SegmentedControl
                                    className="account-proxy-control"
                                    aria-label={t("settings.general.networkProxy")}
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
                                <h3 aria-description={t("settings.general.localWhisperDesc")}>{t("settings.general.localWhisper")}</h3>
                                {failed.has("localWhisperBaseUrl") && <p role="alert" className="account-setting-error">{t("settings.general.localWhisperError")}</p>}
                            </div>
                            <div className="general-whisper-controls">
                                <Input
                                    aria-label={t("settings.general.localWhisperAria")}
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
                                    {t("common.save")}
                                </Button>
                                {savedWhisperUrl ? (
                                    <Button
                                        disabled={whisperSaving}
                                        onClick={() => {
                                            setWhisperUrlDraft("");
                                            void saveLocalWhisperUrl("");
                                        }}
                                    >
                                        {t("common.clear")}
                                    </Button>
                                ) : null}
                            </div>
                        </div>
                    </section>
                </>
            ) : null}
            {!webMode && <CanvasPreviewSettings />}
            <section className="general-group" aria-label={t("settings.general.aboutAndUpdates")}>
                <div className="account-setting-row">
                    <div>
                        <div className="general-version">
                            <h3>{t("settings.general.versionAndChangelog")}</h3>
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
                        <AppChangelogButton appearance="button" version={installedVersion} label={t("nav.changelog")} />
                    </div>
                </div>
            </section>
        </div>
    );
}
