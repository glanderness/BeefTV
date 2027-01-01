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
import { useI18n } from "@/i18n";

const PROMPT_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function AssistantPersonalizationPanel() {
    const { l } = useI18n();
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
            const msg = error instanceof Error ? error.message : l("读取创作助手个性化设置失败", "Failed to load assistant personalization settings");
            setLoadError(msg);
        } finally {
            if (mountedRef.current && reqId === requestIdRef.current) {
                setLoading(false);
            }
        }
    }, [applySnapshot, l]);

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
                    if (dirtyRef.current) throw new Error(l("请先保存或放弃提示词偏好中的改动。", "Save or discard your changes in Prompt Preferences first."));
                },
                () => pendingWritesRef.current > 0,
            ),
        [l],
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
            message.success(instructionsDraft.trim() ? l("助手个性化说明已保存", "Assistant instructions saved") : l("已清空助手个性化说明", "Assistant instructions cleared"));
        } catch {
            if (mountedRef.current) {
                setInstructionsError(l("说明保存失败，请重试", "Failed to save instructions. Please try again."));
            }
        } finally {
            pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
            if (mountedRef.current) setSavingInstructions(false);
        }
    };

    const handleRefresh = () => {
        if (!instructionsDirty) return void reload();
        modal.confirm({
            title: l("放弃未保存的偏好并刷新？", "Discard unsaved preferences and refresh?"),
            okText: l("放弃并刷新", "Discard & Refresh"),
            cancelText: l("取消", "Cancel"),
            okButtonProps: { danger: true },
            onOk: reload,
        });
    };

    const handleClearInstructions = () => {
        if (instructionsLocked || (!savedInstructions && !instructionsDraft)) return;
        modal.confirm({
            title: l("清空助手个性化说明？", "Clear assistant instructions?"),
            content: webMode
                ? l(
                    "将清空云端同步的个性化说明，网页版与桌面端后续创作助手均按默认方式回复。",
                    "This clears your cloud-synced instructions. Future assistant replies on Web and Desktop will use the default behavior.",
                )
                : l(
                    "将清空已保存的助手工作规则，后续创作助手仅按默认方式回复。",
                    "This clears your saved assistant instructions. Future assistant replies will use the default behavior.",
                ),
            okText: l("清空", "Clear"),
            cancelText: l("取消", "Cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                pendingWritesRef.current += 1;
                setSavingInstructions(true);
                try {
                    const next = await saveAssistantInstructions("");
                    if (!mountedRef.current) return;
                    applySnapshot(next);
                    message.success(l("已清空助手个性化说明", "Assistant instructions cleared"));
                } catch (error) {
                    if (mountedRef.current) {
                        message.error(error instanceof Error ? error.message : l("清空失败", "Failed to clear instructions"));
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
            message.error(error instanceof Error ? error.message : l("无法打开个性化配置文件夹", "Unable to open personalization folder"));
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
            message.warning(l(
                `本地 ${item.name}.md 超过 32 KB 上限，请先打开配置文件夹精简后再刷新编辑。`,
                `Local ${item.name}.md exceeds the 32 KB limit. Trim it in the config folder, then refresh to edit.`,
            ));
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
            message.warning(l(
                "指令名称仅支持小写字母、数字、- 和 _，且需以字母或数字开头",
                "Command name only supports lowercase letters, numbers, - and _, starting with a letter or number.",
            ));
            return;
        }
        if (duplicateCreateConflict) {
            message.warning(l(
                `快捷指令 /${normalizedPromptSlug} 已存在，请换一个名称或直接编辑已有指令`,
                `Quick command /${normalizedPromptSlug} already exists. Pick another name or edit the existing command.`,
            ));
            return;
        }
        if (!promptContentDraft.trim()) {
            message.warning(l("请填写快捷指令的提示词内容", "Enter the prompt template for this quick command."));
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
            message.success(l(`快捷指令 /${normalizedPromptSlug} 已保存`, `Quick command /${normalizedPromptSlug} saved`));
        } catch {
            if (mountedRef.current) {
                setPromptError(l("指令保存失败，请重试", "Failed to save command. Please try again."));
            }
        } finally {
            pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
            if (mountedRef.current) setSavingPrompt(false);
        }
    };

    const handleDeletePrompt = (item: AssistantPromptTemplate) => {
        modal.confirm({
            title: l(`删除快捷指令 /${item.name}？`, `Delete quick command /${item.name}?`),
            content: webMode
                ? l(
                    `将删除云端同步的快捷指令 /${item.name}，删除后无法恢复。`,
                    `This permanently deletes your cloud-synced command /${item.name}.`,
                )
                : l(
                    `将删除本地 assistant/prompts/${item.name}.md，删除后无法恢复。`,
                    `This permanently deletes local assistant/prompts/${item.name}.md.`,
                ),
            okText: l("删除", "Delete"),
            cancelText: l("取消", "Cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                pendingWritesRef.current += 1;
                try {
                    const next = await deleteAssistantPromptTemplate(item.name);
                    if (!mountedRef.current) return;
                    setSnapshot(next);
                    message.success(l(`已删除 /${item.name}`, `Deleted /${item.name}`));
                } catch (error) {
                    if (mountedRef.current) {
                        message.error(error instanceof Error ? error.message : l("删除快捷指令失败", "Failed to delete quick command"));
                    }
                } finally {
                    pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
                }
            },
        });
    };

    if (unavailable) {
        return (
            <section className="settings-group" aria-label={l("创作助手个性化", "Assistant Personalization")}>
                <EmptyState
                    size="compact"
                    icon={LockKeyhole}
                    title={l("暂时无法访问提示词偏好", "Prompt Preferences unavailable")}
                    description={l("请在桌面端或已启用创作助手的工作区打开。", "Open this in the desktop app or a workspace with the Assistant enabled.")}
                    action={<Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void reload()}>{l("重新加载", "Reload")}</Button>}
                />
            </section>
        );
    }

    if (loading) {
        return (
            <section className="settings-group grid grid-cols-1 gap-3" aria-label={l("创作助手个性化", "Assistant Personalization")}>
                <Skeleton active paragraph={{ rows: 4 }} />
            </section>
        );
    }

    if (loadError) {
        return (
            <section className="settings-group grid grid-cols-1 gap-3" aria-label={l("创作助手个性化", "Assistant Personalization")}>
                <Callout tone="warning" title={l("暂时无法读取创作助手个性化设置", "Unable to load assistant personalization settings")}>{loadError}</Callout>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void reload()}>{l("重新加载", "Reload")}</Button>
                    {canOpenFolder ? (
                        <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void handleOpenFolder()}>
                            {l("打开配置文件夹", "Open Config Folder")}
                        </Button>
                    ) : null}
                </div>
            </section>
        );
    }

    return (
        <section className="settings-stack" aria-label={l("创作助手个性化", "Assistant Personalization")}>
            <div className="settings-group grid grid-cols-1 gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-medium">{l("创作偏好", "Creative Preferences")}</h2>
                        {instructionsDirty ? <StatusBadge variant="filled" tone="warning" label={l("未保存", "Unsaved")} /> : null}
                        {!instructionsDirty && !instructionsLocked && savedInstructions ? <StatusBadge variant="filled" tone="neutral" label={l("已启用", "Active")} /> : null}
                    </div>
                    <div className="flex gap-1">
                        {canOpenFolder && (
                            <Button size="sm" variant="text" aria-label={l("打开配置文件夹", "Open Config Folder")} title={l("打开配置文件夹", "Open Config Folder")} icon={<FolderOpen size={16} />} onClick={() => void handleOpenFolder()} />
                        )}
                        <Button size="sm" variant="text" aria-label={l("刷新", "Refresh")} title={l("刷新", "Refresh")} icon={<RefreshCw size={15} />} disabled={savingInstructions} onClick={handleRefresh} />
                    </div>
                </div>
                {instructionsError && <p role="alert" className="text-sm text-destructive">{instructionsError}</p>}
                {snapshot?.instructionsError ? (
                    <Callout tone="warning" title={l("当前助手工作规则无法直接读取", "Unable to read current assistant instructions")}>
                        {snapshot.instructionsError}{l("。请点击「打开配置文件夹」替换为普通文本文件后再刷新。", ". Open the config folder, replace it with a plain text file, and refresh.")}
                    </Callout>
                ) : snapshot?.instructionsTruncated ? (
                    <Callout tone="warning" title={l("本地助手工作规则超过 16 KB 上限，已切换为只读预览", "Local assistant instructions exceed 16 KB (read-only preview)")}>
                        {l(
                            "为避免误覆盖文件尾部内容，当前禁止在界面直接保存。请点击「打开配置文件夹」将文件精简至 16 KB 以内后点击「刷新」。",
                            "Saving is disabled to avoid truncating the file. Open the config folder, trim it under 16 KB, then click Refresh.",
                        )}
                    </Callout>
                ) : null}
                <TextArea
                    id="assistant-agents-md-input"
                    aria-label={l("创作助手个性化说明", "Assistant personalization instructions")}
                    autoSize={{ minRows: 3, maxRows: 9 }}
                    disabled={savingInstructions || instructionsLocked}
                    value={instructionsDraft}
                    onChange={(event) => setInstructionsDraft(event.target.value)}
                    placeholder={l(
                        "例如，默认使用 16:9 画幅，分镜表包含景别、运镜和台词。",
                        "e.g., Default to 16:9 aspect ratio; include framing, camera movement, and dialogue in storyboards.",
                    )}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 text-xs text-foreground/60">
                        <span>{webMode ? l("云端同步", "Cloud-synced") : l("当前工作区", "Current workspace")}</span>
                        <span className={instructionsOverLimit ? "text-red-500" : "tabular-nums"}>
                            {(instructionsBytes / 1024).toFixed(1)} / {Math.round(maxInstructionsBytes / 1024)} KB
                        </span>
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        <Button size="sm" variant="text" disabled={instructionsLocked || (!savedInstructions && !instructionsDraft) || savingInstructions} onClick={handleClearInstructions}>
                            {l("清空", "Clear")}
                        </Button>
                        <Button size="sm" variant="primary" loading={savingInstructions} disabled={instructionsLocked || !instructionsDirty || instructionsOverLimit} onClick={() => void handleSaveInstructions()}>
                            {l("保存说明", "Save Instructions")}
                        </Button>
                    </div>
                </div>
            </div>

            <div className="settings-group grid grid-cols-1 gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <h3 className="text-sm font-medium">{l("快捷指令", "Quick Commands")}</h3>
                        <span className="text-xs tabular-nums text-foreground/60">{prompts.length} / {snapshot?.maxPrompts || 64}</span>
                    </div>
                    <Button size="sm" icon={<Plus size={15} />} disabled={prompts.length >= (snapshot?.maxPrompts || 64)} onClick={openCreatePrompt}>
                        {l("新建指令", "New Command")}
                    </Button>
                </div>
                {prompts.length === 0 ? (
                    <div className="py-5 text-center">
                        <p className="text-sm">{l("还没有快捷指令", "No quick commands yet")}</p>
                        <p className="mt-1 text-xs text-foreground/60">{l("新建后，在对话框输入 / 调用。", "Create one, then type / in chat to invoke it.")}</p>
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
                                        {item.truncated && <StatusBadge variant="filled" tone="warning" label={l("文件超限", "File too large")} />}
                                    </div>
                                    <div className="truncate text-xs leading-5 text-foreground/65">{item.content}</div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                    <Button
                                        size="sm"
                                        variant="text"
                                        disabled={Boolean(item.truncated)}
                                        aria-label={l(`编辑 /${item.name}`, `Edit /${item.name}`)}
                                        icon={<Pencil className="size-4 text-foreground/60" />}
                                        onClick={() => openEditPrompt(item)}
                                    />
                                    <Button
                                        size="sm"
                                        variant="text"
                                        className="group"
                                        aria-label={l(`删除 /${item.name}`, `Delete /${item.name}`)}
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
                title={editingOriginalName ? l("编辑快捷指令", "Edit Quick Command") : l("新建快捷指令", "New Quick Command")}
                variant="form"
                width={560}
                okText={l("保存指令", "Save Command")}
                cancelText={l("取消", "Cancel")}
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
                                {l("指令名称", "Command Name")}
                            </label>
                            <Input
                                id="assistant-prompt-name"
                                prefix="/"
                                disabled={Boolean(editingOriginalName) || savingPrompt}
                                value={promptNameDraft}
                                onChange={(event) => setPromptNameDraft(event.target.value)}
                                placeholder={l("例如 shot", "e.g. shot")}
                                maxLength={64}
                            />
                            {promptNameDraft && !promptSlugValid ? (
                                <p className="text-xs text-red-500">{l("以字母或数字开头，可含 - 和 _，不能使用 skill。", "Start with a letter or number; only - and _ allowed; 'skill' is reserved.")}</p>
                            ) : duplicateCreateConflict ? (
                                <p className="text-xs text-red-500">{l(`/${normalizedPromptSlug} 已存在，请换一个名称。`, `/${normalizedPromptSlug} already exists. Pick another name.`)}</p>
                            ) : null}
                        </div>
                        <div className="grid min-w-0 content-start gap-1.5">
                            <label htmlFor="assistant-prompt-desc" className="text-xs font-medium">
                                {l("简短说明", "Description")} <span className="text-foreground/55">{l("（可选）", "(Optional)")}</span>
                            </label>
                            <Input
                                id="assistant-prompt-desc"
                                disabled={savingPrompt}
                                value={promptDescDraft}
                                onChange={(event) => setPromptDescDraft(event.target.value)}
                                placeholder={l("例如，分镜拆解", "e.g., Storyboard breakdown")}
                                maxLength={160}
                            />
                        </div>
                    </div>
                    <div className="grid min-w-0 gap-1.5">
                        <label htmlFor="assistant-prompt-content" className="text-xs font-medium">
                            {l("提示词模板", "Prompt Template")}
                        </label>
                        <TextArea
                            id="assistant-prompt-content"
                            rows={5}
                            disabled={savingPrompt}
                            value={promptContentDraft}
                            onChange={(event) => setPromptContentDraft(event.target.value)}
                            placeholder={l("例如，将 $1 拆成分镜表，标注景别、运镜和时长。", "e.g., Break $1 into a storyboard table with framing, camera movement, and duration.")}
                        />
                        <details className="text-xs leading-5 text-foreground/65">
                            <summary className="cursor-pointer hover:text-foreground">{l("如何使用参数", "How to use arguments")}</summary>
                            <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                                <code>$1</code><span>{l("第一个参数", "First argument")}</span>
                                <code>{"${2:-6}"}</code><span>{l("第二个参数，默认值为 6", "Second argument, defaulting to 6")}</span>
                                <code>$ARGUMENTS</code><span>{l("全部参数", "All arguments")}</span>
                            </div>
                            <div className="mt-1">{l("不填占位符时，参数会追加到提示词末尾。", "If no placeholder is provided, arguments are appended to the end.")}</div>
                        </details>
                    </div>
                </div>
            </AppModal>
        </section>
    );
}
