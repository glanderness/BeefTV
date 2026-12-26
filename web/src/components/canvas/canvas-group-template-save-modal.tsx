import { useEffect, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { Switch } from "@/components/ui/base/switch";
import { Input, TextArea } from "@/components/ui/base/input";

type CanvasGroupTemplateSaveModalProps = {
    open: boolean;
    defaultTitle: string;
    nodeCount: number;
    connectionCount: number;
    runnableCount: number;
    inputSlotCount?: number;
    saving?: boolean;
    onCancel: () => void;
    onConfirm: (payload: {
        title: string;
        description: string;
        tags: string[];
        clearGeneratedResults: boolean;
    }) => void;
};

export function CanvasGroupTemplateSaveModal({
    open,
    defaultTitle,
    nodeCount,
    connectionCount,
    runnableCount,
    inputSlotCount = 0,
    saving = false,
    onCancel,
    onConfirm,
}: CanvasGroupTemplateSaveModalProps) {
    const [title, setTitle] = useState(defaultTitle);
    const [description, setDescription] = useState("");
    const [tagsText, setTagsText] = useState("");
    const [clearGeneratedResults, setClearGeneratedResults] = useState(true);

    useEffect(() => {
        if (!open) return;
        setTitle(defaultTitle || "未命名分组模板");
        setDescription("");
        setTagsText("");
        setClearGeneratedResults(true);
    }, [defaultTitle, open]);

    const handleSubmit = () => {
        const cleanTitle = title.trim() || defaultTitle || "未命名分组模板";
        const tags = tagsText
            .split(/[,，、\s]+/)
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 8);
        onConfirm({
            title: cleanTitle,
            description: description.trim(),
            tags,
            clearGeneratedResults,
        });
    };

    return (
        <AppModal
            open={open}
            title="存为分组模板"
            okText="保存到模板库"
            cancelText="取消"
            confirmLoading={saving}
            width={440}
            centered
            destroyOnHidden
            onCancel={onCancel}
            onOk={handleSubmit}
        >
            <div className="space-y-4 pt-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-black/8 bg-black/[0.03] px-3 py-2 text-xs text-black/65 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/70">
                    <span>包含 {nodeCount} 个节点</span>
                    <span>·</span>
                    <span>{connectionCount} 条连线</span>
                    {runnableCount > 0 ? (
                        <>
                            <span>·</span>
                            <span>{runnableCount} 个可运行生成节点</span>
                        </>
                    ) : null}
                </div>

                {inputSlotCount > 0 ? (
                    <div
                        className="rounded-lg border px-3 py-2 text-xs leading-relaxed"
                        style={{
                            borderColor: "var(--btn-outline-border)",
                            backgroundColor: "var(--surface-card)",
                            color: "color-mix(in srgb, var(--foreground) 72%, transparent)",
                        }}
                    >
                        已保留 {inputSlotCount} 个外部参考槽位，插入新画布后自动生成待替换节点并连好线。
                    </div>
                ) : null}

                <div className="space-y-1.5">
                    <label className="block text-xs font-medium opacity-80">模板名称</label>
                    <Input
                        value={title}
                        maxLength={60}
                        placeholder="例如：漫剧首帧转视频起手组"
                        onChange={(event) => setTitle(event.target.value)}
                        onPressEnter={handleSubmit}
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="block text-xs font-medium opacity-80">用途说明（可选）</label>
                    <TextArea
                        value={description}
                        maxLength={160}
                        rows={2}
                        placeholder="一句话记录这套节点链路适合做什么、怎么改提示词"
                        onChange={(event) => setDescription(event.target.value)}
                    />
                </div>

                <div className="space-y-1.5">
                    <label className="block text-xs font-medium opacity-80">标签（可选，空格或逗号分隔）</label>
                    <Input
                        value={tagsText}
                        maxLength={80}
                        placeholder="例如：漫剧 分镜 有声短片"
                        onChange={(event) => setTagsText(event.target.value)}
                    />
                </div>

                <div className="flex items-start justify-between gap-3 rounded-lg border border-black/8 px-3 py-2.5 dark:border-white/10">
                    <div className="space-y-0.5">
                        <div className="text-xs font-medium">仅保留骨架与提示词（推荐）</div>
                        <div className="text-[11px] opacity-60">
                            清空已生成的成品图/视频，保留所有提示词、模型参数、连线与上传参考图，跨项目复用更轻量。
                        </div>
                    </div>
                    <Switch size="sm" checked={clearGeneratedResults} onChange={setClearGeneratedResults} />
                </div>
            </div>
        </AppModal>
    );
}
