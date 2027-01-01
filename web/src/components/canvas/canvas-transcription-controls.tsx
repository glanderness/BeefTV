import { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, RefreshCw } from "lucide-react";
import { l } from "@/i18n";
import { navigateToSettings } from "@/lib/settings-navigation";
import {
    buildTranscriptionPickerOptions,
    createTranscriptionCatalogLoader,
    describeTranscriptionMode,
    type TranscriptionCatalogLoader,
    type TranscriptionModelOption,
} from "@/lib/timeline/transcription-model-selection";
import { getTranscriptionCatalog } from "@/services/api/timeline-tasks";
import { isNoAudioStreamError } from "@/services/ensure-media-resource";
import { BeefTVConnectionChangedError } from "@/services/api/beeftv-connection";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import {
    attachLocalExecutorResult,
    beginLocalExecutorSession,
    isLocalExecutorSessionStop,
    localExecutorFrozenInputKey,
    localExecutorIntentAfterError,
    localExecutorIntentAfterSubmit,
    nextLocalExecutorClientOperationId,
    runOwnedTimelineTranscription,
    type LocalExecutorIntentState,
} from "@/services/local-executor-session";
import type { SrtEntry } from "@/types/timeline";
import { Button } from "@/components/ui/base/buttons";

export function CanvasTranscriptionControls({
    projectId,
    nodeId,
    resourceId,
    hasMediaSource,
    ensureResourceId,
    disabled,
    onResult,
    onRunningChange,
    draftEntries,
    children,
}: {
    draftEntries?: SrtEntry[];
    children?: ReactNode;
    projectId: string;
    nodeId: string;
    resourceId: string | null;
    hasMediaSource?: boolean;
    ensureResourceId?: (signal: AbortSignal) => Promise<string>;
    disabled: boolean;
    onResult: (entries: SrtEntry[]) => void;
    onRunningChange: (running: boolean) => void;
}) {
    const [models, setModels] = useState<TranscriptionModelOption[]>([]);
    const [model, setModel] = useState("");
    const [localWhisperConfigured, setLocalWhisperConfigured] = useState<boolean | null>(null);
    const [loading, setLoading] = useState(false);
    const [catalogFailed, setCatalogFailed] = useState(false);
    const [feedback, setStatus] = useState<string | { result: SrtEntry[] }>("");
    const status = typeof feedback === "string" ? feedback
        : !draftEntries || feedback.result === draftEntries
            ? l(`已识别 ${feedback.result.length} 条字幕，可编辑后保存或导出 SRT`, `Transcribed ${feedback.result.length} captions. Edit, save, or export SRT.`)
            : "";
    const [running, setRunning] = useState(false);
    const controllerRef = useRef<AbortController | null>(null);
    const intentRef = useRef<LocalExecutorIntentState | null>(null);
    const busyRef = useRef(false);
    const mountedRef = useRef(true);
    const modelRef = useRef(model);
    modelRef.current = model;
    const userSelectedRef = useRef(false);
    const projectRef = useRef(projectId);
    projectRef.current = projectId;
    const catalogLoaderRef = useRef<TranscriptionCatalogLoader | null>(null);
    if (!catalogLoaderRef.current) {
        catalogLoaderRef.current = createTranscriptionCatalogLoader({
            fetchCatalog: async (signal) => {
                const catalog = await getTranscriptionCatalog({ signal });
                return {
                    models: catalog.models.map((item) => ({ value: item.id, label: item.displayName || item.id, provider: item.provider })),
                    localWhisperConfigured: catalog.localWhisperConfigured,
                };
            },
            isMounted: () => mountedRef.current,
            isBusy: () => busyRef.current,
            getCurrentModel: () => modelRef.current,
            isUserSelected: () => userSelectedRef.current,
            onLoadingChange: setLoading,
            onClearStatusBeforeRefresh: () => setStatus(""),
            onCatalogApplied: (resolved) => {
                setCatalogFailed(false);
                setModels(resolved.models);
                setLocalWhisperConfigured(resolved.localWhisperConfigured);
                setModel(resolved.model);
                if (resolved.shouldSetStatus) setStatus(resolved.status);
            },
            onError: (error) => {
                setCatalogFailed(true);
                if (error instanceof BeefTVConnectionChangedError) {
                    setStatus(l("连接账号已变更，请刷新转写模型后重试", "Account connection changed. Refresh models and try again."));
                } else if (error instanceof Error && error.message.trim()) {
                    setStatus(l(`转写模型加载失败：${error.message}`, `Failed to load models: ${error.message}`));
                } else {
                    setStatus(l("转写模型加载失败，请重试", "Failed to load models. Please try again."));
                }
            },
        });
    }

    useEffect(() => {
        mountedRef.current = true;
        void catalogLoaderRef.current!.refresh({ silentOnError: true });
        return () => {
            mountedRef.current = false;
            catalogLoaderRef.current?.dispose();
            controllerRef.current?.abort();
            onRunningChange(false);
        };
    }, [onRunningChange]);

    const handleModelChange = (nextModel: string) => {
        userSelectedRef.current = true;
        setModel(nextModel);
        setStatus("");
    };

    const hasSource = Boolean(resourceId || hasMediaSource);
    const localWhisperMissing = !model && (isWebWorkspaceMode() || localWhisperConfigured === false);

    const transcribe = async () => {
        if (!hasSource || localWhisperMissing || busyRef.current || catalogLoaderRef.current?.isLoading()) return;
        busyRef.current = true;
        setRunning(true);
        onRunningChange(true);
        setStatus(resourceId ? l("排队中…", "Queued…") : l("正在准备素材…", "Preparing media…"));
        const controller = new AbortController();
        controllerRef.current = controller;
        const session = beginLocalExecutorSession(projectId, { controller, getLiveProjectId: () => projectRef.current });
        let intent: LocalExecutorIntentState | null = null;
        try {
            const resolvedResourceId = resourceId || (ensureResourceId ? await ensureResourceId(controller.signal) : "");
            if (!resolvedResourceId) {
                throw new Error(l("素材尚未保存到本地资源库，请稍后重试", "Media is not saved yet. Please try again."));
            }
            const frozenInputKey = localExecutorFrozenInputKey([projectId, nodeId, resolvedResourceId, model]);
            const clientOperationId = nextLocalExecutorClientOperationId(intentRef.current, frozenInputKey);
            intent = { clientOperationId, frozenInputKey };
            intentRef.current = intent;
            setStatus(l("排队中…", "Queued…"));
            const { task, result } = await runOwnedTimelineTranscription({
                session,
                resourceId: resolvedResourceId,
                projectId,
                model: model || undefined,
                clientOperationId,
                onCreated: (task) => {
                    intentRef.current = localExecutorIntentAfterSubmit(clientOperationId, task, intent || undefined);
                },
                onTaskUpdate: (task) => {
                    if (mountedRef.current) setStatus(task.stage ? l(task.stage, "Transcribing…") : l("正在转写…", "Transcribing…"));
                },
            });
            intentRef.current = localExecutorIntentAfterSubmit(clientOperationId, task, intent);
            await attachLocalExecutorResult(session, () => {
                const entries = result.segments.filter((segment) => segment.text.trim() && segment.endMs > segment.startMs).map((segment, index) => ({ ...segment, index: index + 1 }));
                if (!entries.length) {
                    setStatus(l("没有识别出可用字幕", "No usable captions detected"));
                    return;
                }
                onResult(entries);
                setStatus({ result: entries });
            });
        } catch (error) {
            if (intent) intentRef.current = localExecutorIntentAfterError(intentRef.current || intent, error);
            if (mountedRef.current && !isLocalExecutorSessionStop(error)) {
                setStatus(isNoAudioStreamError(error)
                    ? l("该视频不含音轨，无法识别语音字幕", "This video has no audio track")
                    : (error instanceof Error ? error.message : l("转写失败", "Transcription failed")));
            }
        } finally {
            busyRef.current = false;
            if (mountedRef.current) {
                setRunning(false);
                onRunningChange(false);
            }
        }
    };

    const hint = describeTranscriptionMode({ model, modelsCount: models.length, localWhisperConfigured, hasDraft: Boolean(draftEntries?.length), surface: "subtitle-dialog" });
    const canTranscribe = hasSource && !localWhisperMissing && !catalogFailed;
    const needsSetup = !isWebWorkspaceMode() && localWhisperConfigured === false && !model && !catalogFailed;
    return (
        <div className="subtitle-tools">
            <div className="subtitle-tools-row">
                <div className="subtitle-transcription" role="group" aria-label={l("字幕转写", "Transcription")}>
                    <div className="subtitle-model">
                        {catalogFailed ? (
                            <Button variant="text" block disabled={disabled} loading={loading}
                                onClick={() => void catalogLoaderRef.current?.refresh()}>
                                {loading ? l("加载模型中…", "Loading models…") : l("模型加载失败，点击重试", "Failed to load models. Retry")}
                            </Button>
                        ) : (
                            <CanvasCatalogModelPicker label={l("转写模型", "Transcription model")} capability="audio" preferenceKey="transcription"
                                value={model} onChange={handleModelChange} disabled={disabled || loading}
                                options={buildTranscriptionPickerOptions(models, localWhisperConfigured)} />
                        )}
                    </div>
                    <Button variant="text" size="sm" aria-label={l("刷新转写模型", "Refresh models")} title={l("刷新转写模型", "Refresh models")}
                        icon={<RefreshCw className="size-3.5" />} disabled={disabled} loading={loading}
                        onClick={() => void catalogLoaderRef.current?.refresh()} />
                    <Button aria-label={l("自动转写字幕", "Auto-transcribe captions")} icon={<AudioLines className="size-4" />}
                        disabled={disabled || !canTranscribe || loading} loading={running} onClick={() => void transcribe()}>
                        {l("自动转写", "Auto-transcribe")}
                    </Button>
                </div>
                {children}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--editor-muted)]">
                <span>
                    {!hasSource
                        ? l("素材上传完成后即可自动转写。", "Finish uploading media to auto-transcribe.")
                        : catalogFailed
                            ? l("请先重试加载转写模型后再开始自动转写。", "Reload transcription models before transcribing.")
                            : hint.replace("\n", " · ")}
                </span>
                {needsSetup && (
                    <Button size="sm" variant="link" className="subtitle-setup-link" onClick={() => navigateToSettings({ section: "general" })}>
                        {l("配置本地 Whisper", "Configure local Whisper")}
                    </Button>
                )}
            </div>
            {status && <div role="status" className="text-xs break-words">
                {status}
                {running && <span className="text-[var(--editor-muted)]">{l(" · 关闭后继续转写，可在任务中心查看", " · Continues in background; check Task Center")}</span>}
            </div>}
        </div>
    );
}
