import { Dropdown } from "@/components/ui/base/dropdown";
import { Form } from "@/components/ui/base/form";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { SkillGuideModal } from "./skill-guide-modal";
import { SkillReleaseMarkdown } from "./market-file-preview";
import { type Draft, kinds, skillType } from "./skill-library";
import { WorkspaceForm } from "@/components/ui/product/workspace-form";
import { Bold, BookOpen, Heading1, Heading2, Heading3, List, ListOrdered, Maximize2, Minimize2, Minus, Paperclip, Plus, Sparkles, X } from "lucide-react";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import "./skill-editor.css";
import { useEffect, useRef, useState } from "react";

import { fallbackSkillCategories } from "@/pages/skills/skill-catalog";
import { getCapabilityOptions } from "@/pages/skills/market-copy";
import { useI18n } from "@/i18n";
import { generateSkillDraft } from "@/lib/canvas/skill-drafting";
import { navigateToSettings } from "@/lib/settings-navigation";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { createSkill, updateSkill, validateSkillInstructionBytes, type Skill, type SkillMutationInput, type SkillShowcaseMedia } from "@/services/api/skills";
import { skillFailureMessage } from "./skill-feedback";
import { Button } from "@/components/ui/base/buttons";
import { Input, TextArea } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const formats = [
    [Bold, "加粗", "**", "**"],
    [ListOrdered, "有序列表", "1. "],
    [List, "无序列表", "- "],
    [Heading1, "一级标题", "# "],
    [Heading2, "二级标题", "## "],
    [Heading3, "三级标题", "### "],
] as const;

type SkillFormValues = Omit<SkillMutationInput, "isPrivate"> & { is_public: boolean; kind: string };
function notes(values: SkillFormValues) {
    return (values.kind && values.kind !== "Skill" ? "类型：" + values.kind + "\n" : "") + (values.extraInfo || "");
}

export function SkillEditorDrawer({ open, skill, draft, onDraft, onClose, onSaved }: { draft?: Draft; onDraft?: (draft: Draft) => void; open: boolean; skill: Skill | null; onClose: () => void; onSaved: (skill: Skill) => void }) {
    const { l, isEn } = useI18n();
    const { message, modal } = useFeedback();
    const [form] = Form.useForm<SkillFormValues>();
    const advancedRef = useRef<HTMLDetailsElement>(null);
    const startWithAssistant = !skill && (!draft || Boolean(draft.idea && !draft.values.instruction));
    const [guideOpen, setGuideOpen] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(startWithAssistant);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState("");
    const [dirty, setDirty] = useState(false);
    const [draftIdea, setDraftIdea] = useState("");
    const [drafting, setDrafting] = useState(false);
    const effectiveConfig = useEffectiveConfig();
    const isPackageSkill = Boolean(skill && skill.sourceType !== "markdown" && skill.sourceType !== "builtin" && skill.sourceType !== "");

    useEffect(() => {
        if (!open) return;
        form.setFieldsValue({
            skillName: skill?.skillName || "",
            description: skill?.description || "",
            instruction: skill?.instruction || "",
            tag: skill?.tag || "creative",
            is_public: false,
            markdownUrl: skill?.markdownUrl || skill?.sourceUrl || "",
            showcaseMedia: skill?.showcaseMedia || [],
            ...draft?.values,
            kind: skillType(draft?.values.extraInfo || skill?.extraInfo).kind,
            extraInfo: skillType(draft?.values.extraInfo || skill?.extraInfo).notes,
            requirements: draft?.values.requirements ?? skill?.requirements ?? [],
        });
        setDirty(false);
        setFailure("");
        setDraftIdea(draft?.idea || "");
        setGuideOpen(false);
        setAssistantOpen(startWithAssistant);
        setExpanded(false);
        setPreview(false);
    }, [form, open, skill, draft, startWithAssistant]);

    const requestClose = () => {
        if (saving || drafting) return;
        if (!dirty) {
            onClose();
            return;
        }
        modal.confirm({ title: "放弃未保存的修改？", content: "当前填写内容不会保留。", okText: "放弃修改", okButtonProps: { danger: true }, cancelText: "继续编辑", onOk: onClose });
    };

    const submit = async (values: SkillFormValues) => {
        setFailure("");
        setSaving(true);
        try {
            const input: SkillMutationInput = {
                skillName: values.skillName,
                description: values.description,
                instruction: values.instruction || "",
                tag: values.tag,
                isPrivate: true,
                markdownUrl: values.markdownUrl || "",
                showcaseMedia: (values.showcaseMedia || []).map((item) => ({ ...item, showcaseUri: item.showcaseUri || "" })),
                extraInfo: notes(values),
                requirements: values.requirements || [],
            };
            const result = skill ? await updateSkill(skill.skillId, input) : await createSkill(input);
            setDirty(false);
            message.success(skill ? "技能已更新" : "技能已创建");
            onSaved(result.skill);
        } catch (error) {
            setFailure(skillFailureMessage(error, "技能保存失败", "当前表单仍保留，请检查必填项和连接后重试。"));
        } finally {
            setSaving(false);
        }
    };

    const draftFromIdea = async () => {
        const idea = draftIdea.trim();
        if (!idea) {
            message.warning("请先描述你想沉淀的技能");
            return;
        }
        if (!useConfigStore.getState().isAiConfigReady(effectiveConfig, effectiveConfig.model)) {
            message.info("尚未配置可用的文本模型，请先到设置页配置");
            navigateToSettings({ section: "models", continueCreation: true });
            return;
        }
        setFailure("");
        setDrafting(true);
        try {
            const draft = await generateSkillDraft(idea, effectiveConfig);
            form.setFieldsValue({
                skillName: draft.skillName || "",
                description: draft.description || "",
                instruction: draft.instruction || "",
                ...(draft.tag ? { tag: draft.tag } : {}),
            });
            setDirty(true);
            setAssistantOpen(false);
            setPreview(false);
            message.success("草稿已生成，请检查并调整后保存");
        } catch (error) {
            setFailure(skillFailureMessage(error, "起草失败", "请检查文本模型配置后重试，也可直接填写指令。"));
        } finally {
            setDrafting(false);
        }
    };

    const kind = Form.useWatch("kind", form);
    const notesLimit = 2000 - (kind && kind !== "Skill" ? kind.length + 4 : 0);
    const name = Form.useWatch("skillName", form) || "";
    const description = Form.useWatch("description", form) || "";
    const instruction = Form.useWatch("instruction", form) || "";
    const [preview, setPreview] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const title = skill ? "编辑技能" : "创建技能";
    const submitLabel = skill ? "保存修改" : "创建技能";
    const busy = saving || drafting;
    const [reference, setReference] = useState("");
    const [adding, setAdding] = useState(false);
    const insert = (prefix: string, suffix = "") => {
        const input = scrollRef.current?.querySelector<HTMLTextAreaElement>(".sk-document textarea");
        const start = input?.selectionStart ?? instruction.length,
            end = input?.selectionEnd ?? start;
        const value = instruction.slice(0, start) + prefix + instruction.slice(start, end) + suffix + instruction.slice(end);
        form.setFieldValue("instruction", value);
        setDirty(true);
        requestAnimationFrame(() => {
            input?.focus();
            input?.setSelectionRange(start + prefix.length, end + prefix.length);
        });
    };
    const saveDraft = () => {
        const values = form.getFieldsValue(true);
        try {
            onDraft?.({ id: draft?.id || crypto.randomUUID(), updatedAt: new Date().toISOString(), idea: draftIdea, values: { ...values, extraInfo: notes(values), isPrivate: true } });
            setDirty(false);
            message.success("草稿已保存到本机");
        } catch {
            setFailure("草稿保存失败，请检查本机存储空间");
        }
    };
    return (
        <AppModal
            flush
            className="sk-editor"
            width={expanded ? "min(1120px, 100%)" : "min(760px, 100%)"}
            styles={{ mask: { backdropFilter: "blur(7px)" } }}
            open={open}
            mask={{ closable: !dirty && !saving && !drafting }}
            closable={false}
            footer={null}
            onCancel={() => (expanded ? setExpanded(false) : requestClose())}
            aria-label={title}
        >
            <div className={"sk-builder" + (expanded ? " is-wide" : "")}>
                <header>
                    <h2>{title}</h2>
                    {!isPackageSkill && (
                        <Button
                            variant="text"
                            size="sm"
                            shape="round"
                            aria-label="技能编写指南"
                            aria-haspopup="dialog"
                            icon={<BookOpen size={15} />}
                            onClick={() => setGuideOpen(true)}
                        >
                            <span className="sk-guide-label">编写指南</span>
                        </Button>
                    )}
                    {!isPackageSkill && !expanded && (
                        <Button
                            size="sm"
                            variant={assistantOpen ? "default" : "text"}
                            shape="round"
                            icon={<Sparkles size={15} />}
                            aria-expanded={assistantOpen}
                            disabled={busy}
                            onClick={() => {
                                setAssistantOpen(!assistantOpen);
                                scrollRef.current?.scrollTo(0, 0);
                            }}
                        >
                            AI 起草
                        </Button>
                    )}
                    <Button variant="text" shape="circle" aria-label="关闭技能编辑" disabled={busy} onClick={requestClose} icon={<X size={18} />} />
                </header>
                <div className="skill-editor-content" ref={scrollRef}>
                    {assistantOpen && !expanded && !isPackageSkill && (
                        <section className="sk-copilot" aria-label="技能创建助手">
                            <TextArea
                                autoFocus
                                aria-label="技能想法"
                                variant="borderless"
                                placeholder="描述你的想法，例如把小说改成分镜脚本，保留人物对白。"
                                autoSize={{ minRows: 2, maxRows: 5 }}
                                value={draftIdea}
                                disabled={busy}
                                maxLength={notesLimit}
                                onChange={(e) => {
                                    setDraftIdea(e.target.value);
                                    setDirty(true);
                                }}
                            />
                            <div>
                                <small>使用当前文本模型，按模型配置计费</small>
                                <Button
                                    size="sm"
                                    shape="round"
                                    aria-label="生成草稿"
                                    aria-busy={drafting}
                                    loading={drafting}
                                    disabled={!draftIdea.trim() || busy}
                                    onClick={() => {
                                        if (instruction || name || description) modal.confirm({ title: "用新草稿替换当前内容？", content: "技能名称、调用规则和正文会被替换。", okText: "生成并替换", cancelText: "取消", onOk: draftFromIdea });
                                        else void draftFromIdea();
                                    }}
                                >
                                    {drafting ? "正在起草…" : "生成草稿"}
                                </Button>
                            </div>
                        </section>
                    )}
                    <WorkspaceForm
                        form={form}
                        className="skill-editor-form"
                        noValidate
                        aria-busy={saving || drafting}
                        disabled={saving || drafting}
                        onFinish={submit}
                        onFinishFailed={({ errorFields }) => {
                            setFailure("");
                            setExpanded(false);
                            if (errorFields.some((field) => field.name[0] === "instruction")) setPreview(false);
                            if (advancedRef.current && errorFields.some((field) => ["tag", "markdownUrl", "showcaseMedia", "extraInfo"].includes(String(field.name[0])))) advancedRef.current.open = true;
                            requestAnimationFrame(() => form.scrollToField(errorFields[0].name, { focus: true, block: "center" }));
                        }}
                        scrollToFirstError={false}
                        onValuesChange={() => setDirty(true)}
                    >
                        <div className="sk-fields">
                            <Form.Item name="skillName" label="技能名称" rules={[{ required: true, whitespace: true, message: "请填写技能名称" }]}>
                                <Input showCount maxLength={Math.max(30, skill?.skillName.length || 0, name.length)} placeholder="例如，小说改编分镜" />
                            </Form.Item>
                            <Form.Item name="kind" label="类型">
                                <Select disabled={isPackageSkill || busy} options={kinds.map((value) => ({ value, label: value === "Skill" ? "技能" : value }))} />
                            </Form.Item>
                        </div>
                        <Form.Item name="description" label="调用规则" rules={[{ required: true, whitespace: true, message: "请填写调用规则" }]}>
                            <TextArea
                                showCount
                                rows={2}
                                maxLength={Math.max(200, skill?.description.length || 0, draft?.values.description?.length || 0, description.length)}
                                placeholder="何时使用这个技能？例如，当用户提供小说片段并需要分镜脚本时。"
                            />
                        </Form.Item>
                        {isPackageSkill ? (
                            <p className="skill-editor-note">多文件技能包可编辑基本信息，修改正文请重新导入。</p>
                        ) : (
                            <>
                                <div className="sk-editor-title">
                                    <h3>技能内容</h3>
                                    <SegmentedControl
                                        size="sm"
                                        ariaLabel="内容模式"
                                        value={preview ? "preview" : "edit"}
                                        onChange={(mode) => setPreview(mode === "preview")}
                                        options={[
                                            { value: "edit", label: "编辑", title: "编辑 Markdown" },
                                            { value: "preview", label: "预览" },
                                        ]}
                                    />
                                    <Button
                                        size="sm"
                                        variant="text"
                                        aria-label={expanded ? "收起内容" : "展开内容"}
                                        title={expanded ? "收起内容" : "展开内容"}
                                        onClick={() => setExpanded(!expanded)}
                                        icon={expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                                    />
                                </div>
                                <div className="sk-document">
                                    {!preview && (
                                        <div className="sk-format-tools">
                                            {formats.map(([Icon, label, prefix, suffix]) => (
                                                <Button variant="text" size="sm" key={label} title={label} aria-label={label} icon={<Icon size={16} />} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(prefix, suffix)} />
                                            ))}
                                            <Dropdown
                                                trigger={["click"]}
                                                menu={{
                                                    items: [
                                                        {
                                                            key: "add",
                                                            label: "新建文本参考",
                                                            onClick: () => {
                                                                setReference("");
                                                                setAdding(true);
                                                            },
                                                        },
                                                        {
                                                            key: "media",
                                                            label: "添加图片或视频链接",
                                                            onClick: () => {
                                                                if (advancedRef.current) {
                                                                    setExpanded(false);
                                                                    advancedRef.current.open = true;
                                                                    requestAnimationFrame(() => advancedRef.current?.scrollIntoView({ block: "nearest" }));
                                                                }
                                                            },
                                                        },
                                                    ],
                                                }}
                                            >
                                                <Button variant="text" size="sm" aria-label="添加参考文件" title="添加参考文件" icon={<Paperclip size={15} />}>
                                                    <span className="sk-reference-label">添加参考</span>
                                                </Button>
                                            </Dropdown>
                                        </div>
                                    )}
                                    {preview && <div className="sk-edit-preview">{instruction.trim() ? <SkillReleaseMarkdown content={instruction} /> : <span>填写技能内容后，即可在这里预览。</span>}</div>}
                                    <Form.Item hidden={preview} name="instruction" rules={[{ validator: validateSkillInstructionBytes }]}>
                                        <TextArea aria-label="技能内容" autoSize placeholder="写下具体步骤、注意事项和输出格式，支持 Markdown。" />
                                    </Form.Item>
                                </div>
                            </>
                        )}
                        <details ref={advancedRef} className="skill-editor-disclosure skill-editor-advanced">
                            <summary>更多设置</summary>
                            <div className="skill-editor-advanced-content">
                                <Form.Item name="tag" label="分类" rules={[{ required: true, message: "请选择技能分类" }]}>
                                    <Select disabled={busy} options={fallbackSkillCategories.map(({ value, label }) => ({ value, label }))} />
                                </Form.Item>
                                <Form.Item
                                    name="requirements"
                                    label={l("所需运行能力", "Required Capabilities")}
                                    extra={l("留空表示网页版与桌面端均可用；勾选桌面端能力后网页版会自动隐藏。", "Leave empty for Web + Desktop. Selecting a Desktop-only capability automatically hides it on Web.")}
                                >
                                    <Select
                                        mode="multiple"
                                        allowClear
                                        disabled={isPackageSkill || busy}
                                        placeholder={l("默认网页与桌面通用", "Works on Web & Desktop")}
                                        options={getCapabilityOptions(isEn)}
                                    />
                                </Form.Item>
                                <Form.Item name="markdownUrl" label="来源链接" rules={[{ type: "url", message: "请输入有效的 HTTP(S) 链接" }]}>
                                    <Input type="url" inputMode="url" spellCheck={false} placeholder="https://" />
                                </Form.Item>
                                <Form.List name="showcaseMedia">
                                    {(fields, { add, remove }) => (
                                        <section aria-labelledby="skill-media-title">
                                            <div className="mb-3 flex items-center justify-between">
                                                <h3 id="skill-media-title" className="text-sm font-medium">
                                                    展示媒体
                                                </h3>
                                                <Button size="sm" disabled={fields.length >= 8} icon={<Plus className="size-4" />} onClick={() => add(emptyMedia())}>
                                                    添加媒体
                                                </Button>
                                            </div>
                                            <div className="space-y-2">
                                                {fields.map((field) => (
                                                    <div key={field.key} className="grid grid-cols-[80px_minmax(0,1fr)_32px] gap-2">
                                                        <Form.Item name={[field.name, "type"]} className="mb-0" rules={[{ required: true, message: "选择类型" }]}>
                                                            <Select
                                                                disabled={busy}
                                                                aria-label={`媒体 ${field.name + 1} 类型`}
                                                                options={[
                                                                    { value: "image", label: "图片" },
                                                                    { value: "video", label: "视频" },
                                                                ]}
                                                            />
                                                        </Form.Item>
                                                        <Form.Item
                                                            name={[field.name, "showcaseUrl"]}
                                                            className="mb-0"
                                                            rules={[
                                                                { required: true, message: "请填写媒体链接" },
                                                                { type: "url", message: "链接格式无效" },
                                                            ]}
                                                        >
                                                            <Input aria-label={`媒体 ${field.name + 1} 链接`} type="url" inputMode="url" spellCheck={false} placeholder="https://example.com/media" />
                                                        </Form.Item>
                                                        <Button aria-label="移除媒体" title="移除媒体" icon={<Minus className="size-4" />} onClick={() => remove(field.name)} />
                                                        <Form.Item name={[field.name, "showcaseUri"]} hidden>
                                                            <Input />
                                                        </Form.Item>
                                                    </div>
                                                ))}
                                            </div>
                                        </section>
                                    )}
                                </Form.List>

                                <Form.Item name="extraInfo" label="补充信息" className="mt-5" rules={[{ max: notesLimit, message: `最多 ${notesLimit} 个字符` }]}>
                                    <TextArea autoSize={{ minRows: 2, maxRows: 5 }} maxLength={2000} placeholder="版本说明、依赖工具或使用注意事项" />
                                </Form.Item>
                            </div>
                        </details>
                    </WorkspaceForm>
                </div>
                {failure && (
                    <div className="sk-editor-error" role="alert">
                        {failure}
                    </div>
                )}
                <footer>
                    {!skill && onDraft && (
                        <Button variant="text" shape="round" disabled={busy || !dirty} onClick={saveDraft}>
                            保存草稿
                        </Button>
                    )}
                    <Button variant="primary" shape="round" aria-label={submitLabel} aria-busy={saving} loading={saving} disabled={drafting} onClick={() => form.submit()}>
                        {submitLabel}
                    </Button>
                </footer>
            </div>
            <SkillGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
            <AppModal
                variant="form"
                title="新建文本参考"
                open={adding}
                onCancel={() => setAdding(false)}
                okText="添加到正文"
                okButtonProps={{ disabled: !reference.trim() }}
                onOk={() => {
                    form.setFieldValue("instruction", instruction + "\n\n## 参考资料\n" + reference);
                    setDirty(true);
                    setPreview(false);
                    setAdding(false);
                    requestAnimationFrame(() => form.getFieldInstance("instruction")?.focus({ cursor: "end" }));
                }}
            >
                <TextArea rows={6} value={reference} onChange={(e) => setReference(e.target.value)} />
            </AppModal>
        </AppModal>
    );
}

function emptyMedia(): SkillShowcaseMedia {
    return { type: "image", showcaseUri: "", showcaseUrl: "" };
}
