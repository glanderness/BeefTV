import { useEffect, useState } from "react";
import { FolderKanban, Images, MousePointer2, Plus, PlusCircle, Type, X } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { useI18n } from "@/i18n";

export function CanvasLinkedProjectEmptyState({ projectName, hasChapter, onAddFirstChapter, onOpenAssets, onAddText }: { projectName: string; hasChapter: boolean; onAddFirstChapter: () => void; onOpenAssets: () => void; onAddText: () => void }) {
    const { l } = useI18n();
    const theme = canvasThemes[useActiveTheme()];
    return (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center px-4 pb-16 pt-20">
            <div className="pointer-events-auto w-full max-w-[440px] rounded-lg border p-3 shadow-sm backdrop-blur" data-canvas-no-zoom style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                <div className="flex items-center gap-2.5"><span className="grid size-8 shrink-0 place-items-center rounded-md" style={{ background: theme.toolbar.itemHover, color: theme.node.muted }}><FolderKanban className="size-4" /></span><div className="min-w-0"><h2 className="truncate text-sm font-semibold">{projectName}</h2><p className="mt-0.5 text-[var(--fs-label)]" style={{ color: theme.node.muted }}>{l("项目画布为空", "Project canvas is empty")}</p></div></div>
                <div className="mt-3 grid grid-cols-3 gap-1.5">
                    <button type="button" disabled={!hasChapter} onClick={onAddFirstChapter} className="flex h-9 min-w-0 items-center justify-center gap-1 rounded-md border px-2 text-[var(--fs-label)] font-medium disabled:opacity-35" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}><Plus className="size-3.5 shrink-0" /><span className="truncate">{l("添加首章", "Add Chapter")}</span></button>
                    <button type="button" onClick={onOpenAssets} className="flex h-9 min-w-0 items-center justify-center gap-1 rounded-md border px-2 text-[var(--fs-label)] font-medium" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}><Images className="size-3.5 shrink-0" /><span className="truncate">{l("项目资产", "Project Assets")}</span></button>
                    <button type="button" onClick={onAddText} className="flex h-9 min-w-0 items-center justify-center gap-1 rounded-md border px-2 text-[var(--fs-label)] font-medium" style={{ borderColor: theme.node.stroke, background: theme.node.fill }}><Type className="size-3.5 shrink-0" /><span className="truncate">{l("新建文本", "New Text")}</span></button>
                </div>
            </div>
        </div>
    );
}

export function CanvasFreeformEmptyState({ commands, onOpenAssistant, assistantWorking = false, awaitingDecision = false }: { commands: CanvasCreateCommand[]; onOpenAssistant?: () => void; assistantWorking?: boolean; awaitingDecision?: boolean }) {
    const { l } = useI18n();
    const theme = canvasThemes[useActiveTheme()];
    const [connectionsHintOpen, setConnectionsHintOpen] = useState(true);
    useEffect(() => {
        try {
            setConnectionsHintOpen(window.localStorage.getItem("canvas:connections-hint-dismissed") !== "1");
        } catch {
            // 本地存储不可用时保留首次提示，不影响画布操作。
        }
    }, []);
    const commandById = new Map(commands.map((command) => [command.id, command]));
    return (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center px-4 pb-20 pt-24">
            <div className="pointer-events-none select-none flex w-full max-w-[984px] flex-col items-center justify-center text-center" style={{ color: theme.node.text }}>
                {assistantWorking ? (
                    <div className="flex items-center justify-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium backdrop-blur-md" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.muted }}>
                        <span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                        <span>{awaitingDecision
                            ? l("等待你在右侧确认选择…", "Waiting for your choice in the sidebar…")
                            : l("导演正在为你搭建画布与分镜…", "Director is building your canvas & storyboard…")}</span>
                    </div>
                ) : (
                    <>
                        <div className="relative -top-2 flex items-center justify-center gap-1.5 text-sm font-medium tracking-tight">
                            <span className="relative inline-grid size-5 place-items-center" aria-hidden="true">
                                <PlusCircle className="size-[18px] opacity-80" />
                                <MousePointer2 className="absolute -bottom-1 -right-1 size-3.5 fill-current stroke-[1.5]" />
                            </span>
                            <span>{l("双击画布", "Double-click canvas")} <span className="mx-1 opacity-45">·</span> {l("自由生成节点", "Create a node")}</span>
                        </div>
                        {onOpenAssistant ? (
                            <button
                                type="button"
                                className="pointer-events-auto mt-1.5 rounded-md px-2.5 py-1 text-xs opacity-70 transition-opacity hover:opacity-100"
                                style={{ color: theme.node.muted }}
                                onDoubleClick={(event) => event.stopPropagation()}
                                onClick={onOpenAssistant}
                            >
                                {l("或让助手搭个草案", "or ask the assistant to draft")} <span className="ml-1 opacity-70">⌘J</span>
                            </button>
                        ) : null}
                    </>
                )}
                <button type="button" aria-label={l("添加第一项", "Add first item")} className="sr-only" tabIndex={-1} onClick={() => commandById.get("text")?.onClick()} />
            </div>
            {connectionsHintOpen && !assistantWorking ? (
                <div
                    className="canvas-connections-hint pointer-events-auto absolute bottom-[calc(var(--canvas-inset-y,16px)+48px)] left-[var(--canvas-inset-x,16px)] z-[var(--z-toolbar)] flex min-w-[218px] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium shadow-md backdrop-blur-md max-sm:hidden"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                >
                    <span>{l("点击可显示/隐藏画布上的连线", "Click to show or hide connections")}</span>
                    <button
                        type="button"
                        aria-label={l("关闭连线提示", "Dismiss connection hint")}
                        className="grid size-4 shrink-0 place-items-center rounded-full opacity-70 transition hover:bg-foreground/10 hover:opacity-100"
                        onClick={() => {
                            setConnectionsHintOpen(false);
                            try { window.localStorage.setItem("canvas:connections-hint-dismissed", "1"); } catch { /* ignore */ }
                        }}
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}
        </div>
    );
}
