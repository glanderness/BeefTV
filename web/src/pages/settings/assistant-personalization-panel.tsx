import { Skeleton } from "@/components/ui/base/skeleton";
import { FolderOpen, LockKeyhole, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { StatusBadge } from "@/components/ui/base/badges";
import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { EmptyState } from "@/components/ui/product/empty-state";
import {
    deleteAssistantPromptTemplate,
    getAssistantPersonalization,
    saveAssistantInstructions,
    saveAssistantPromptTemplate,
    type AssistantPersonalizationSnapshot,
    type AssistantPromptTemplate,
} from "@/services/api/assistant-personalization";
import { isAssistantSettingsUnavailableError } from "@/services/api/assistant-settings";
import { ApiError } from "@/services/api/request";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { DesktopUpdateSaveInProgressError, registerDesktopUpdatePreparation } from "@/services/desktop-update-preparation";
import { Button } from "@/components/ui/base/buttons";
import { Input, TextArea } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const PROMPT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function AssistantPersonalizationPanel() {
    const { message, modal } = useFeedback();
    const [snapshot, setSnapshot] = useState<AssistantPersonalizationSnapshot | null>(null);
    const [instructionsDraft, setInstructionsDraft] = useState("");
    const [loading, setLoading] = useState(true);
    const [unavailable, setUnavailable] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [instructionsError, setInstructionsError] = useState("");
    const [promptError, setPromptError] = useState("");
    const [savingInstructions, setSavingInstructions] = useState(false);

    const [editorOpen, setEditorOpen] = useState(false);
    const [editingOriginalName, setEditingOriginalName] = useState<string | null>(null);
    const [promptNameDraft, setPromptNameDraft] = useState("");
    const [promptDescDraft, setPromptDescDraft] = useState("");
    const [promptContentDraft, setPromptContentDraft] = useState("");
    const [savingPrompt, setSavingPrompt] = useState(false);

    const requestIdRef = useRef(0);
    const mountedRef = useRef(true);
    const pendingWritesRef = useRef(0);
    const dirtyRef = useRef(false);
    const desktopBinding = getDesktopAppBinding();
    const webMode = isWebWorkspaceMode();
    const canOpenFolder = !webMode && Boolean(desktopBinding?.OpenAssistantPersonalizationDirectory);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const applySnapshot = useCallback((next: AssistantPersonalizationSnapshot) => {
        setSnapshot(next);
        setInstructionsError("");
        setInstructionsDraft(next.instructions || "");
    }, []);

    const reload = useCallback(async () => {
        const reqId = ++requestIdRef.current;
        setLoading(true);
        setLoadError("");
        setUnavailable(false);
        try {
            const data = await getAssistantPersonalization();
            if (!mountedRef.current || reqId !== requestIdRef.current) return;
            applySnapshot(data);
        } catch (error) {
            if (!mountedRef.current || reqId !== requestIdRef.current) return;
            if (isAssistantSettingsUnavailableError(error) || (error instanceof ApiError && error.status === 404)) {
                setUnavailable(true);
                return;
            }
            const msg = error instanceof Error ? error.message : "读取创作助手个性化设置失败";
            setLoadError(msg);
        } finally {
            if (mountedRef.current && reqId === requestIdRef.current) {
                setLoading(false);
            }
        }
    }, [applySnapshot]);

    useEffect(() => {
        void reload();
    }, [reload]);

    const savedInstructions = snapshot?.instructions || "";
    const instructionsLocked = Boolean(snapshot?.instructionsTruncated || snapshot?.instructionsError);
    const instructionsDirty = !instructionsLocked && instructionsDraft !== savedInstructions;
    const instructionsBytes = useMemo(() => new TextEncoder().encode(instructionsDraft).length, [instructionsDraft]);
    const maxInstructionsBytes = snapshot?.instructionsMaxBytes || 16 * 1024;
    const instructionsOverLimit = instructionsBytes > maxInstructionsBytes;
    const editingPrompt = editingOriginalName
        ? (snapshot?.prompts || []).find((item) => item.name === editingOriginalName) || null
        : null;
    const hasUnsavedPromptDraft = editorOpen && (
        editingPrompt
            ? promptDescDraft !== (editingPrompt.description || "") || promptContentDraft !== (editingPrompt.content || "")
            : Boolean(promptNameDraft.trim() || promptDescDraft.trim() || promptContentDraft.trim())
    );
    dirtyRef.current = !unavailable && !loadError && (instructionsDirty || hasUnsavedPromptDraft);

    useEffect(
        () =>
            registerDesktopUpdatePreparation(
                () => {
                    if (pendingWritesRef.current > 0) throw new DesktopUpdateSaveInProgressError();
                    if (dirtyRef.current) throw new Error("请先保存或放弃提示词偏好中的改动。");
                },
                () => pendingWritesRef.current > 0,
            ),
        [],
    );

    useEffect(() => {
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            if (!dirtyRef.current && pendingWritesRef.current === 0) return;
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", handleBeforeUnload);
        return () => window.removeEventListener("beforeunload", handleBeforeUnload);
    }, []);

    const handleSaveInstructions = async () => {
        if (instructionsLocked || instructionsOverLimit || savingInstructions) return;
        pendingWritesRef.current += 1;
        setInstructionsError("");
        setSavingInstructions(true);
        try {
            const next = await saveAssistantInstructions(instructionsDraft);
            if (!mountedRef.current) return;
            applySnapshot(next);
            message.success(instructionsDraft.trim() ? "助手个性化说明已保存" : "已清空助手个性化说明");
        } catch {
            if (mountedRef.current) {
                setInstructionsError("说明保存失败，请重试");
            }
        } finally {
            pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
            if (mountedRef.current) setSavingInstructions(false);
        }
    };

    const handleRefresh = () => {
        if (!instructionsDirty) return void reload();
        modal.confirm({
            title: "放弃未保存的偏好并刷新？",
            okText: "放弃并刷新",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: reload,
        });
    };

    const handleClearInstructions = () => {
        if (instructionsLocked || (!savedInstructions && !instructionsDraft)) return;
        modal.confirm({
            title: "清空助手个性化说明？",
            content: webMode
                ? "将清空云端同步的个性化说明，网页版与桌面端后续创作助手均按默认方式回复。"
                : "将清空已保存的助手工作规则，后续创作助手仅按默认方式回复。",
            okText: "清空",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
                pendingWritesRef.current += 1;
                setSavingInstructions(true);
                try {
                    const next = await saveAssistantInstructions("");
                    if (!mountedRef.current) return;
                    applySnapshot(next);
                    message.success("已清空助手个性化说明");
                } catch (error) {
                    if (mountedRef.current) {
                        message.error(error instanceof Error ? error.message : "清空失败");
                    }
                } finally {
                    pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
                    if (mountedRef.current) setSavingInstructions(false);
                }
            },
        });
    };

    const handleOpenFolder = async () => {
        if (!desktopBinding?.OpenAssistantPersonalizationDirectory) return;
        try {
            await desktopBinding.OpenAssistantPersonalizationDirectory();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "无法打开个性化配置文件夹");
        }
    };

    const openCreatePrompt = () => {
        setEditingOriginalName(null);
        setPromptNameDraft("");
        setPromptDescDraft("");
        setPromptContentDraft("");
        setPromptError("");
        setEditorOpen(true);
    };

    const openEditPrompt = (item: AssistantPromptTemplate) => {
        if (item.truncated) {
            message.warning(`本地 ${item.name}.md 超过 32 KB 上限，请先打开配置文件夹精简后再刷新编辑。`);
            return;
        }
        setEditingOriginalName(item.name);
        setPromptNameDraft(item.name);
        setPromptDescDraft(item.description || "");
        setPromptContentDraft(item.content || "");
        setPromptError("");
        setEditorOpen(true);
    };

    const prompts = snapshot?.prompts || [];
    const normalizedPromptSlug = promptNameDraft.trim().toLowerCase().replace(/^\/+/, "");
    const promptSlugValid = PROMPT_SLUG_RE.test(normalizedPromptSlug) && normalizedPromptSlug !== "skill";
    const duplicateCreateConflict = !editingOriginalName && Boolean(normalizedPromptSlug) && prompts.some(
        (item) => item.name.toLowerCase() === normalizedPromptSlug,
    );

    const handleSavePrompt = async () => {
        if (!promptSlugValid) {
            message.warning("指令名称仅支持小写字母、数字、- 和 _，且需以字母或数字开头");
            return;
        }
        if (duplicateCreateConflict) {
            message.warning(`快捷指令 /${normalizedPromptSlug} 已存在，请换一个名称或直接编辑已有指令`);
            return;
        }
        if (!promptContentDraft.trim()) {
            message.warning("请填写快捷指令的提示词内容");
            return;
        }
        pendingWritesRef.current += 1;
        setPromptError("");
        setSavingPrompt(true);
        try {
            const next = await saveAssistantPromptTemplate(normalizedPromptSlug, {
                description: promptDescDraft.trim(),
                content: promptContentDraft,
                overwrite: Boolean(editingOriginalName),
            });
            if (!mountedRef.current) return;
            setSnapshot(next);
            setEditorOpen(false);
            message.success(`快捷指令 /${normalizedPromptSlug} 已保存`);
        } catch {
            if (mountedRef.current) {
                setPromptError("指令保存失败，请重试");
            }
        } finally {
            pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
            if (mountedRef.current) setSavingPrompt(false);
        }
    };

    const handleDeletePrompt = (item: AssistantPromptTemplate) => {
        modal.confirm({
            title: `删除快捷指令 /${item.name}？`,
            content: webMode
                ? `将删除云端同步的快捷指令 /${item.name}，删除后无法恢复。`
                : `将删除本地 assistant/prompts/${item.name}.md，删除后无法恢复。`,
            okText: "删除",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
                pendingWritesRef.current += 1;
                try {
                    const next = await deleteAssistantPromptTemplate(item.name);
                    if (!mountedRef.current) return;
                    setSnapshot(next);
                    message.success(`已删除 /${item.name}`);
                } catch (error) {
                    if (mountedRef.current) {
                        message.error(error instanceof Error ? error.message : "删除快捷指令失败");
                    }
                } finally {
                    pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
                }
            },
        });
    };

    if (unavailable) {
        return (
            <section className="settings-group" aria-label="创作助手个性化">
                <EmptyState
                    size="compact"
                    icon={LockKeyhole}
                    title="暂时无法访问提示词偏好"
                    description="请在桌面端或已启用创作助手的工作区打开。"
                    action={<Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void reload()}>重新加载</Button>}
                />
            </section>
        );
    }

    if (loading) {
        return (
            <section className="settings-group grid grid-cols-1 gap-3" aria-label="创作助手个性化">
                <Skeleton active paragraph={{ rows: 4 }} />
            </section>
        );
    }

    if (loadError) {
        return (
            <section className="settings-group grid grid-cols-1 gap-3" aria-label="创作助手个性化">
                <Callout tone="warning" title="暂时无法读取创作助手个性化设置">{loadError}</Callout>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void reload()}>重新加载</Button>
                    {canOpenFolder ? (
                        <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void handleOpenFolder()}>
                            打开配置文件夹
                        </Button>
                    ) : null}
                </div>
            </section>
        );
    }

    return (
        <section className="settings-stack" aria-label="创作助手个性化">
            <div className="settings-group grid grid-cols-1 gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-medium">创作偏好</h2>
                        {instructionsDirty ? <StatusBadge variant="filled" tone="warning" label="未保存" /> : null}
                        {!instructionsDirty && !instructionsLocked && savedInstructions ? <StatusBadge variant="filled" tone="neutral" label="已启用" /> : null}
                    </div>
                    <div className="flex gap-1">
                        {canOpenFolder && (
                            <Button size="sm" variant="text" aria-label="打开配置文件夹" title="打开配置文件夹" icon={<FolderOpen size={16} />} onClick={() => void handleOpenFolder()} />
                        )}
                        <Button size="sm" variant="text" aria-label="刷新" title="刷新" icon={<RefreshCw size={15} />} disabled={savingInstructions} onClick={handleRefresh} />
                    </div>
                </div>
                {instructionsError && <p role="alert" className="text-sm text-destructive">{instructionsError}</p>}
                {snapshot?.instructionsError ? (
                    <Callout tone="warning" title="当前助手工作规则无法直接读取">
                        {snapshot.instructionsError}。请点击「打开配置文件夹」替换为普通文本文件后再刷新。
                    </Callout>
                ) : snapshot?.instructionsTruncated ? (
                    <Callout tone="warning" title="本地助手工作规则超过 16 KB 上限，已切换为只读预览">
                        为避免误覆盖文件尾部内容，当前禁止在界面直接保存。请点击「打开配置文件夹」将文件精简至 16 KB 以内后点击「刷新」。
                    </Callout>
                ) : null}
                <TextArea
                    id="assistant-agents-md-input"
                    aria-label="创作助手个性化说明"
                    autoSize={{ minRows: 3, maxRows: 9 }}
                    disabled={savingInstructions || instructionsLocked}
                    value={instructionsDraft}
                    onChange={(event) => setInstructionsDraft(event.target.value)}
                    placeholder="例如，默认使用 16:9 画幅，分镜表包含景别、运镜和台词。"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 text-xs text-foreground/60">
                        <span>{webMode ? "云端同步" : "当前工作区"}</span>
                        <span className={instructionsOverLimit ? "text-red-500" : "tabular-nums"}>
                            {(instructionsBytes / 1024).toFixed(1)} / {Math.round(maxInstructionsBytes / 1024)} KB
                        </span>
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        <Button size="sm" variant="text" disabled={instructionsLocked || (!savedInstructions && !instructionsDraft) || savingInstructions} onClick={handleClearInstructions}>
                            清空
                        </Button>
                        <Button size="sm" variant="primary" loading={savingInstructions} disabled={instructionsLocked || !instructionsDirty || instructionsOverLimit} onClick={() => void handleSaveInstructions()}>
                            保存说明
                        </Button>
                    </div>
                </div>
            </div>

            <div className="settings-group grid grid-cols-1 gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <h3 className="text-sm font-medium">快捷指令</h3>
                        <span className="text-xs tabular-nums text-foreground/60">{prompts.length} / {snapshot?.maxPrompts || 64}</span>
                    </div>
                    <Button size="sm" icon={<Plus size={15} />} disabled={prompts.length >= (snapshot?.maxPrompts || 64)} onClick={openCreatePrompt}>
                        新建指令
                    </Button>
                </div>
                {prompts.length === 0 ? (
                    <div className="py-5 text-center">
                        <p className="text-sm">还没有快捷指令</p>
                        <p className="mt-1 text-xs text-foreground/60">新建后，在对话框输入 / 调用。</p>
                    </div>
                ) : (
                    <ol className="m-0 list-none divide-y divide-foreground/10 p-0">
                        {prompts.map((item, index) => (
                            <li key={item.name} className="flex items-center gap-3 py-3 first:pt-1 last:pb-1">
                                <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-foreground/50">
                                    {String(index + 1).padStart(2, "0")}
                                </span>
                                <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                        <span className="min-w-0 rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-xs font-medium [overflow-wrap:anywhere]">
                                            /{item.name}
                                        </span>
                                        {item.description && <span className="truncate text-sm" title={item.description}>{item.description}</span>}
                                        {item.truncated && <StatusBadge variant="filled" tone="warning" label="文件超限" />}
                                    </div>
                                    <div className="truncate text-xs leading-5 text-foreground/65">{item.content}</div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                    <Button
                                        size="sm"
                                        variant="text"
                                        disabled={Boolean(item.truncated)}
                                        aria-label={`编辑 /${item.name}`}
                                        icon={<Pencil className="size-4 text-foreground/60" />}
                                        onClick={() => openEditPrompt(item)}
                                    />
                                    <Button
                                        size="sm"
                                        variant="text"
                                        className="group"
                                        aria-label={`删除 /${item.name}`}
                                        icon={<Trash2 className="size-4 text-foreground/60 group-hover:text-red-500 group-focus-visible:text-red-500" />}
                                        onClick={() => handleDeletePrompt(item)}
                                    />
                                </div>
                            </li>
                        ))}
                    </ol>
                )}
            </div>

            <AppModal
                open={editorOpen}
                onCancel={() => {
                    if (!savingPrompt) setEditorOpen(false);
                }}
                title={editingOriginalName ? "编辑快捷指令" : "新建快捷指令"}
                variant="form"
                width={560}
                okText="保存指令"
                confirmLoading={savingPrompt}
                cancelButtonProps={{ disabled: savingPrompt }}
                okButtonProps={{ disabled: !promptSlugValid || duplicateCreateConflict || !promptContentDraft.trim() }}
                onOk={() => void handleSavePrompt()}
            >
                <div className="space-y-4 [overflow-wrap:anywhere]">
                    {promptError && <p role="alert" className="text-sm text-destructive">{promptError}</p>}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[2fr_3fr]">
                        <div className="grid min-w-0 content-start gap-1.5">
                            <label htmlFor="assistant-prompt-name" className="text-xs font-medium">
                                指令名称
                            </label>
                            <Input
                                id="assistant-prompt-name"
                                prefix="/"
                                disabled={Boolean(editingOriginalName) || savingPrompt}
                                value={promptNameDraft}
                                onChange={(event) => setPromptNameDraft(event.target.value)}
                                placeholder="例如 shot"
                                maxLength={64}
                            />
                            {promptNameDraft && !promptSlugValid ? (
                                <p className="text-xs text-red-500">以字母或数字开头，可含 - 和 _，不能使用 skill。</p>
                            ) : duplicateCreateConflict ? (
                                <p className="text-xs text-red-500">/{normalizedPromptSlug} 已存在，请换一个名称。</p>
                            ) : null}
                        </div>
                        <div className="grid min-w-0 content-start gap-1.5">
                            <label htmlFor="assistant-prompt-desc" className="text-xs font-medium">
                                简短说明 <span className="text-foreground/55">（可选）</span>
                            </label>
                            <Input
                                id="assistant-prompt-desc"
                                disabled={savingPrompt}
                                value={promptDescDraft}
                                onChange={(event) => setPromptDescDraft(event.target.value)}
                                placeholder="例如，分镜拆解"
                                maxLength={160}
                            />
                        </div>
                    </div>
                    <div className="grid min-w-0 gap-1.5">
                        <label htmlFor="assistant-prompt-content" className="text-xs font-medium">
                            提示词模板
                        </label>
                        <TextArea
                            id="assistant-prompt-content"
                            rows={5}
                            disabled={savingPrompt}
                            value={promptContentDraft}
                            onChange={(event) => setPromptContentDraft(event.target.value)}
                            placeholder="例如，将 $1 拆成分镜表，标注景别、运镜和时长。"
                        />
                        <details className="text-xs leading-5 text-foreground/65">
                            <summary className="cursor-pointer hover:text-foreground">如何使用参数</summary>
                            <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                                <code>$1</code><span>第一个参数</span>
                                <code>{"${2:-6}"}</code><span>第二个参数，默认值为 6</span>
                                <code>$ARGUMENTS</code><span>全部参数</span>
                            </div>
                            <div className="mt-1">不填占位符时，参数会追加到提示词末尾。</div>
                        </details>
                    </div>
                </div>
            </AppModal>
        </section>
    );
}
