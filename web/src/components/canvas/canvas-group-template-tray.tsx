import { Popconfirm } from "@/components/ui/base/popconfirm";
import { Download, Layers3, Pencil, Play, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    downloadGroupTemplateFile,
    GROUP_TEMPLATE_FILE_EXT,
    parseGroupTemplateFile,
    type CanvasGroupTemplate,
} from "@/lib/canvas/canvas-group-template";
import { useFeedback } from "@/components/ui/product/feedback";

type CanvasGroupTemplateTrayProps = {
    templates: CanvasGroupTemplate[];
    builtinTemplates?: CanvasGroupTemplate[];
    loading?: boolean;
    query: string;
    theme: CanvasTheme;
    onInsertTemplate: (template: CanvasGroupTemplate) => void;
    onImportTemplate: (template: CanvasGroupTemplate) => Promise<void>;
    onRenameTemplate: (id: string, title: string) => Promise<void>;
    onDeleteTemplate: (id: string) => Promise<void>;
};

export function CanvasGroupTemplateTray({
    templates,
    builtinTemplates = [],
    loading = false,
    query,
    theme,
    onInsertTemplate,
    onImportTemplate,
    onRenameTemplate,
    onDeleteTemplate,
}: CanvasGroupTemplateTrayProps) {
    const { message } = useFeedback();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [importing, setImporting] = useState(false);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState("");

    const matchesQuery = (item: CanvasGroupTemplate) => {
        if (!query) return true;
        return [item.title, item.description || "", ...(item.tags || [])]
            .join(" ")
            .toLowerCase()
            .includes(query);
    };

    const filteredBuiltins = builtinTemplates.filter(matchesQuery);
    const filtered = templates.filter(matchesQuery);
    const hasAny = filteredBuiltins.length > 0 || filtered.length > 0;

    const handleFileSelected = async (file?: File | null) => {
        if (!file) return;
        if (file.size > 1024 * 1024) {
            message.error("模板文件超过 1 MB 上限，无法导入");
            if (fileInputRef.current) fileInputRef.current.value = "";
            return;
        }
        setImporting(true);
        try {
            const raw = await file.text();
            const parsed = parseGroupTemplateFile(raw);
            await onImportTemplate(parsed);
            onInsertTemplate(parsed);
            message.success(`已导入模板「${parsed.title}」并插入当前画布`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "导入分组模板失败");
        } finally {
            setImporting(false);
            if (fileInputRef.current) fileInputRef.current.value = "";
        }
    };

    const commitRename = async (item: CanvasGroupTemplate) => {
        const nextTitle = renameDraft.trim();
        setRenamingId(null);
        if (!nextTitle || nextTitle === item.title) return;
        try {
            await onRenameTemplate(item.id, nextTitle);
            message.success("模板已重命名");
        } catch {
            message.error("重命名模板失败");
        }
    };

    const renderTemplateCard = (item: CanvasGroupTemplate, readOnlyBuiltin: boolean) => (
        <div
            key={item.id}
            data-canvas-group-template-card={item.id}
            className="group flex flex-col gap-2 rounded-xl border p-2.5 transition-colors"
            style={{ borderColor: theme.toolbar.border, background: theme.spatial.surface }}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                    {!readOnlyBuiltin && renamingId === item.id ? (
                        <input
                            autoFocus
                            value={renameDraft}
                            className="h-6 w-full rounded border bg-transparent px-1.5 text-xs font-semibold outline-none"
                            style={{ borderColor: theme.frame.activeStroke, color: theme.node.text }}
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            onBlur={() => void commitRename(item)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") void commitRename(item);
                                if (event.key === "Escape") setRenamingId(null);
                            }}
                        />
                    ) : (
                        <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold" title={item.title}>
                                {item.title}
                            </span>
                            {readOnlyBuiltin ? (
                                <span
                                    className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                                    style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}
                                >
                                    官方
                                </span>
                            ) : null}
                        </div>
                    )}
                    {item.description ? (
                        <div className="mt-0.5 line-clamp-2 text-[11px] opacity-65">{item.description}</div>
                    ) : null}
                </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] opacity-65">
                <span>{item.nodeCount} 节点</span>
                <span>·</span>
                <span>{item.connectionCount} 连线</span>
                {item.runnableCount > 0 ? (
                    <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-0.5">
                            <Play className="size-2.5" />
                            {item.runnableCount} 可运行
                        </span>
                    </>
                ) : null}
                {(item.inputSlotCount || 0) > 0 ? (
                    <>
                        <span>·</span>
                        <span>{item.inputSlotCount} 个可替换槽位</span>
                    </>
                ) : null}
                {(item.tags || []).filter((tag) => !readOnlyBuiltin || tag !== "官方").slice(0, 3).map((tag) => (
                    <span
                        key={tag}
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{ background: theme.accent.primarySoft, color: theme.node.text }}
                    >
                        {tag}
                    </span>
                ))}
            </div>

            <div className="flex items-center gap-1.5 pt-0.5">
                <button
                    type="button"
                    className="flex h-7 flex-1 items-center justify-center gap-1 rounded-lg text-xs font-semibold transition hover:opacity-90 active:scale-[0.98]"
                    style={{ background: theme.node.text, color: theme.canvas.background }}
                    onClick={() => onInsertTemplate(item)}
                >
                    <Plus className="size-3.5" />
                    <span>插入画布</span>
                </button>
                <button
                    type="button"
                    className="grid size-7 shrink-0 place-items-center rounded-lg border opacity-75 transition hover:opacity-100"
                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                    title="导出 .beeftv-group.json 分享"
                    aria-label="导出分组模板"
                    onClick={() => {
                        downloadGroupTemplateFile(item);
                        message.success(`已导出「${item.title}${GROUP_TEMPLATE_FILE_EXT}」`);
                    }}
                >
                    <Download className="size-3.5" />
                </button>
                {!readOnlyBuiltin ? (
                    <>
                        <button
                            type="button"
                            className="grid size-7 shrink-0 place-items-center rounded-lg border opacity-75 transition hover:opacity-100"
                            style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                            title="重命名模板"
                            aria-label="重命名模板"
                            onClick={() => {
                                setRenameDraft(item.title);
                                setRenamingId(item.id);
                            }}
                        >
                            <Pencil className="size-3.5" />
                        </button>
                        <Popconfirm
                            title={`删除模板「${item.title}」？`}
                            description="不会影响已插入到画布中的分组。"
                            okText="删除"
                            cancelText="取消"
                            onConfirm={() => void onDeleteTemplate(item.id)}
                        >
                            <button
                                type="button"
                                className="grid size-7 shrink-0 place-items-center rounded-lg border opacity-70 transition hover:text-red-400 hover:opacity-100"
                                style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                                title="删除模板"
                                aria-label="删除模板"
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </Popconfirm>
                    </>
                ) : null}
            </div>
        </div>
    );

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2" data-agent-quick-quote="off">
            <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="text-[11px] opacity-60">可填空复刻模板与我的分组</span>
                <button
                    type="button"
                    disabled={importing}
                    className="flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition hover:brightness-110 disabled:opacity-50"
                    style={{ borderColor: theme.toolbar.border, background: theme.spatial.surface, color: theme.node.text }}
                    onClick={() => fileInputRef.current?.click()}
                >
                    <Upload className="size-3" />
                    <span>{importing ? "导入中..." : "导入模板"}</span>
                </button>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept={`.json,${GROUP_TEMPLATE_FILE_EXT}`}
                    className="hidden"
                    onChange={(event) => void handleFileSelected(event.target.files?.[0])}
                />
            </div>

            {loading ? (
                <div className="grid flex-1 place-items-center text-xs opacity-55">正在加载分组模板...</div>
            ) : !hasAny ? (
                <div
                    className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center"
                    style={{ borderColor: theme.toolbar.border }}
                >
                    <Layers3 className="size-6 opacity-40" />
                    <div className="text-xs font-medium opacity-80">
                        {query ? "未找到匹配的分组模板" : "还没有保存的分组模板"}
                    </div>
                    <p className="m-0 text-[11px] leading-relaxed opacity-55">
                        {query
                            ? "换个关键词试试，或清空搜索查看全部模板。"
                            : "在画布中右键任意分组 →「存为分组模板」，即可跨项目一键插入复用；也可以点右上角「导入模板」载入他人分享的文件。"}
                    </p>
                </div>
            ) : (
                <div className="thin-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
                    {filteredBuiltins.length > 0 ? (
                        <div className="space-y-2">
                            <div className="flex items-center gap-1 px-0.5 text-[11px] font-medium opacity-70">
                                <Sparkles className="size-3" />
                                <span>官方复刻模板</span>
                            </div>
                            {filteredBuiltins.map((item) => renderTemplateCard(item, true))}
                        </div>
                    ) : null}

                    {filtered.length > 0 ? (
                        <div className="space-y-2">
                            {filteredBuiltins.length > 0 ? (
                                <div className="flex items-center gap-1 px-0.5 text-[11px] font-medium opacity-70">
                                    <Layers3 className="size-3" />
                                    <span>我的分组模板</span>
                                </div>
                            ) : null}
                            {filtered.map((item) => renderTemplateCard(item, false))}
                        </div>
                    ) : null}
                </div>
            )}
        </div>
    );
}
