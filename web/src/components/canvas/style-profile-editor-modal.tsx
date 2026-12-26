import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { Image, Save, Sparkles } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { createStyleProfileSnapshot, styleProfileValidationMessage, type StyleProfileSnapshot } from "@/lib/canvas/style-profile";
import { Button } from "@/components/ui/base/buttons";
import { Input, TextArea } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

type StyleProfileEditorModalProps = {
    open: boolean;
    initialProfile: StyleProfileSnapshot | null;
    saving?: boolean;
    saveError?: string;
    onClose: () => void;
    onSave: (profile: StyleProfileSnapshot, applyToProject: boolean) => void;
};

export function StyleProfileEditorModal({ open, initialProfile, saving = false, saveError, onClose, onSave }: StyleProfileEditorModalProps) {
    const { message, modal } = useFeedback();
    const [draft, setDraft] = useState<StyleProfileSnapshot | null>(initialProfile);
    const [baseline, setBaseline] = useState("");

    useEffect(() => {
        if (!open) return;
        const next = initialProfile ? createStyleProfileSnapshot(initialProfile) : null;
        setDraft(next);
        setBaseline(next ? JSON.stringify(next) : "");
    }, [initialProfile, open]);

    const validationMessage = useMemo(() => (draft ? styleProfileValidationMessage(draft) : "风格草稿不存在"), [draft]);
    if (!draft) return null;

    const dirty = JSON.stringify(draft) !== baseline;
    const isCreateMode = !initialProfile?.prompt?.trim();
    const update = (patch: Partial<StyleProfileSnapshot>) => setDraft((current) => (current ? { ...current, ...patch } : current));
    const requestClose = () => {
        if (!dirty) {
            onClose();
            return;
        }
        modal.confirm({
            title: "放弃未保存的风格修改？",
            content: "名称、简介与画风描述中的改动都会丢失。",
            okText: "放弃修改",
            cancelText: "继续编辑",
            okButtonProps: { danger: true },
            onOk: onClose,
        });
    };
    const submit = (applyToProject: boolean) => {
        if (validationMessage) {
            message.error(validationMessage);
            return;
        }
        onSave(createStyleProfileSnapshot({ ...draft, source: "user" }), applyToProject);
    };

    return (
        <AppModal
            rootClassName="style-profile-editor-modal"
            open={open}
            title={null}
            footer={null}
            centered
            width="min(920px, calc(100vw - 24px))"
            onCancel={requestClose}
            flush
        >
            <div className="flex max-h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
                <header className="flex min-h-14 items-center border-b border-border px-4 pr-12 sm:px-5 sm:pr-14">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-foreground/5">
                            <Sparkles className="size-3.5" />
                        </span>
                        <div className="min-w-0">
                            <h2 className="truncate text-sm font-semibold">{isCreateMode ? "新建画风" : "编辑画风"}</h2>
                            <p className="mt-0.5 truncate text-xs text-foreground/50">应用后会自动带入当前画布的图片与视频生成（手动与助手同步生效）</p>
                        </div>
                    </div>
                </header>

                <div className="style-profile-editor-workspace grid min-h-0 flex-1 lg:grid-cols-[280px_minmax(0,1fr)]">
                    <aside className="style-profile-editor-preview thin-scrollbar min-h-0 overflow-y-auto border-b border-border bg-foreground/[0.03] lg:border-b-0 lg:border-r">
                        <div className="relative aspect-video overflow-hidden border-b border-border bg-foreground/5">
                            {draft.coverUrl ? (
                                <CachedResourceImage
                                    src={resolveEmbeddedAssetUrl(draft.coverUrl)}
                                    previewSize={512}
                                    eager
                                    alt={`${draft.title || "未命名风格"}封面`}
                                    className="h-full w-full object-cover"
                                    fallback={<div className="grid h-full place-items-center text-foreground/25"><Image className="size-7" /></div>}
                                />
                            ) : (
                                <div className="grid h-full place-items-center text-foreground/25"><Image className="size-7" /></div>
                            )}
                            <span className="absolute bottom-2.5 left-2.5 rounded bg-background/85 px-2 py-0.5 text-xs font-medium backdrop-blur">我的风格</span>
                        </div>
                        <div className="space-y-2.5 p-4">
                            <h3 className="text-sm font-semibold">{draft.title || "未命名风格"}</h3>
                            <p className="text-xs leading-5 text-foreground/55">{draft.description || "填一句适用题材或画面气质，方便日后挑选。"}</p>
                            <div className="flex flex-wrap gap-1.5">
                                {draft.tags.length ? (
                                    draft.tags.map((tag) => (
                                        <span key={tag} className="rounded bg-foreground/10 px-2 py-0.5 text-xs text-foreground/65">{tag}</span>
                                    ))
                                ) : (
                                    <span className="text-xs text-foreground/40">暂无标签</span>
                                )}
                            </div>
                        </div>
                    </aside>

                    <main className="thin-scrollbar min-h-0 overflow-y-auto p-4 sm:p-5">
                        <div className="space-y-4">
                            <Field label="风格名称">
                                <Input
                                    maxLength={80}
                                    showCount
                                    value={draft.title}
                                    placeholder="例如：东方志怪 · 工笔暗彩"
                                    onChange={(event) => update({ title: event.target.value })}
                                />
                            </Field>
                            <Field label="核心画风描述（生图 / 生视频自动带入）">
                                <TextArea
                                    value={draft.prompt}
                                    autoSize={{ minRows: 5, maxRows: 10 }}
                                    placeholder="写清视觉媒介、色彩光影与成片质感，例如：35mm 胶片电影实拍，潮湿雨夜霓虹冷蓝与钠灯暖黄高对比，真实皮肤纹理与自然颗粒"
                                    onChange={(event) => update({ prompt: event.target.value })}
                                />
                            </Field>
                            <Field label="一句话简介（可选）">
                                <Input
                                    maxLength={500}
                                    value={draft.description}
                                    placeholder="说明适合什么题材或氛围，方便在风格库辨识"
                                    onChange={(event) => update({ description: event.target.value })}
                                />
                            </Field>
                            <div className="grid gap-4 sm:grid-cols-2">
                                <Field label="标签（可选）">
                                    <Select
                                        mode="tags"
                                        maxCount={20}
                                        tokenSeparators={[",", "，"]}
                                        value={draft.tags}
                                        placeholder="输入后回车"
                                        onChange={(tags) => update({ tags })}
                                    />
                                </Field>
                                <Field label="封面图 URL（可选）">
                                    <Input
                                        value={draft.coverUrl || ""}
                                        placeholder="粘贴图片链接（可选）"
                                        onChange={(event) => update({ coverUrl: event.target.value })}
                                    />
                                </Field>
                            </div>
                        </div>
                    </main>
                </div>

                <footer className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    {saveError ? (
                        <p className="text-xs text-red-500" role="alert" aria-live="assertive">
                            {saveError}
                        </p>
                    ) : (
                        <p className={`text-xs ${validationMessage && dirty ? "text-red-500" : "text-foreground/50"}`}>
                            {validationMessage || "保存后进入“我的风格”；点“保存并应用”会立即更新当前画布画风"}
                        </p>
                    )}
                    <div className="flex shrink-0 flex-wrap justify-end gap-2">
                        <Button onClick={requestClose}>取消</Button>
                        <Button icon={<Save className="size-3.5" />} disabled={Boolean(validationMessage)} loading={saving} onClick={() => submit(false)}>保存到我的风格</Button>
                        <Button variant="primary" icon={<Sparkles className="size-3.5" />} disabled={Boolean(validationMessage)} loading={saving} onClick={() => submit(true)}>保存并应用</Button>
                    </div>
                </footer>
            </div>
        </AppModal>
    );
}

function Field({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
    return (
        <label className={`flex flex-col gap-1.5 ${className}`}>
            <span className="text-xs font-medium text-foreground/65">{label}</span>
            {children}
        </label>
    );
}
