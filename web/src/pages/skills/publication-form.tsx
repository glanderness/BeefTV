import { Form, type FormInstance } from "@/components/ui/base/form";
import { Radio } from "@/components/ui/base/radio";
import { Select } from "@/components/ui/base/select";
import { useRef } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import type { PublicationTarget, SkillMetadata } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";
import { getCapabilityOptions, requirementLabel, unsupportedRequirements } from "./market-copy";
import { useI18n } from "@/i18n";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";
import { Input, TextArea } from "@/components/ui/base/input";

export type PublicationFormValues = Omit<SkillMetadata, "skillId"> & PublicationTarget & { localSkillId: string };

type Props = {
    form: FormInstance<PublicationFormValues>;
    open: boolean;
    editing: boolean;
    busy: boolean;
    error: string;
    skills: Skill[];
    selectSkill: (id: string) => void;
    submit: (values: PublicationFormValues) => void;
    close: () => void;
    create: () => void;
};

export function PublicationForm({ form, open, editing, busy, error, skills, selectSkill, submit, close, create }: Props) {
    const { isEn, l } = useI18n();
    const requirements = Form.useWatch("requirements", form) || [];
    const target = Form.useWatch("publicationTarget", form);
    const extra = useRef<HTMLDetailsElement>(null);
    const eligible = skills.filter(skill => skill.sourceType !== "market");
    const available = eligible.length > 0;
    return (
        <AppModal variant="form" width={640} className="publication-editor" open={open}
            title={editing ? "修改投稿" : "新建投稿"} onCancel={close} closable={!busy} keyboard={!busy} mask={{ closable: false }}
            footer={<>
                {error ? <Callout tone="error" title={error} /> : available && <span className="publication-hint">仅生成本机草稿，确认后才会上传</span>}
                <Button variant="text" disabled={busy} onClick={close}>取消</Button>
                {available ? <Button variant="primary" aria-label="预览文件" loading={busy} onClick={() => form.submit()}>预览文件</Button> :
                    <Button variant="primary" onClick={create}>创建技能</Button>}
            </>}>
            {editing && <p className="publication-hint">沿用原稿的文件和版本，修改后另存为新草稿。</p>}
            {!available ? <p>暂无可投稿的技能。请先创建技能，或在「已安装」中创建私人副本。</p> :
                <Form form={form} layout="vertical" className="publication-form" disabled={busy}
                    initialValues={{ versionLabel: "1.0.0", requirements: [], sourceUrl: "", publicationTarget: "new" }}
                    onFinish={submit} onFinishFailed={({ errorFields }) => {
                        if (extra.current && errorFields.some(field => ["sourceUrl", "requirements"].includes(String(field.name[0])))) {
                            extra.current.open = true;
                        }
                    }} scrollToFirstError={{ focus: true, block: "center" }}>
                    <div className="publication-pair">
                        <Form.Item name="localSkillId" label="本机技能" rules={[{ required: true, message: "请选择一个技能" }]}>
                            <Select showSearch={{ optionFilterProp: "label" }} placeholder="搜索或选择技能" disabled={editing || busy}
                                options={eligible.map(skill => ({ value: skill.skillId, label: skill.skillName }))}
                                onChange={id => {
                                    selectSkill(id);
                                    const skill = eligible.find(item => item.skillId === id);
                                    form.setFieldValue("requirements", skill?.requirements ?? []);
                                    if (extra.current && (skill?.marketRelease || skill?.originalSkillId || skill?.requirements?.length)) extra.current.open = true;
                                }} />
                        </Form.Item>
                        <Form.Item name="publicationTarget" label="投稿目标" rules={[{ required: true, message: "请选择投稿目标" }]}>
                            <Radio.Group block disabled={busy} optionType="button" buttonStyle="solid" options={[
                                { value: "new", label: "发布新技能" }, { value: "existing", label: "更新已有技能" },
                            ]} />
                        </Form.Item>
                    </div>
                    {target === "existing" && <Form.Item name="marketSkillId" label="市场技能编号"
                        rules={[{ required: true, whitespace: true, message: "请填写你已发布的市场技能编号" },
                            { validator: (_, value) => value && value === form.getFieldValue("localSkillId") ? Promise.reject(new Error("请填写市场编号，不能使用本机编号")) : Promise.resolve() }]}>
                        <Input disabled={busy} placeholder="从官网已发布技能的链接中复制编号" />
                    </Form.Item>}
                    <Form.Item name="name" label="公开名称" rules={[{ required: true, whitespace: true, message: "请填写公开名称" }]}>
                        <Input disabled={busy} placeholder="在技能市场展示的名称" maxLength={80} />
                    </Form.Item>
                    <Form.Item name="description" label="技能简介" rules={[{ required: true, whitespace: true, message: "请填写技能简介" }]}>
                        <TextArea disabled={busy} autoSize={{ minRows: 2, maxRows: 4 }} maxLength={1024} placeholder="适合什么场景，需要什么输入，能生成什么" />
                    </Form.Item>
                    <div className="publication-pair">
                        <Form.Item name="versionLabel" label="版本" rules={[{ required: true, whitespace: true, message: "请填写版本" }]}><Input disabled={busy} maxLength={64} /></Form.Item>
                        <Form.Item name="license" label="许可证" rules={[{ required: true, message: "请选择你有权采用的许可证" }]}>
                            <Select disabled={busy} placeholder="选择许可证" options={["MIT", "Apache-2.0", "CC-BY-4.0", "CC-BY-SA-4.0", "CC0-1.0"].map(value => ({ value, label: value }))} />
                        </Form.Item>
                    </div>
                    <details ref={extra} open={editing || Boolean(form.getFieldValue("sourceUrl") || form.getFieldValue("requirementNotes") || requirements.length)}>
                        <summary>来源与使用条件</summary>
                        <Form.Item name="sourceUrl" label="来源链接" extra="改写他人技能时，请选择「发布新技能」并注明来源。" rules={[{ type: "url", message: "请填写完整链接" }]}>
                            <Input disabled={busy} placeholder="https://" />
                        </Form.Item>
                        <Form.Item name="requirements" label={l("所需工具与运行能力", "Required Capabilities")} extra={l("勾选仅桌面端能力（如 BYOK / 本机 MCP / 桌面控制）后，网页版会自动过滤。", "Desktop-only capabilities (BYOK, local MCP, desktop control) are automatically filtered out on Web.")} rules={[{ validator: (_, value: string[] = []) => unsupportedRequirements(value).length ? Promise.reject(new Error("请移除未确认的能力，纯文字技能可留空")) : Promise.resolve() }]}>
                            <Select disabled={busy} mode="multiple" allowClear placeholder={l("纯文字或双端通用可留空", "Leave empty for Web & Desktop")} options={[...getCapabilityOptions(isEn), ...unsupportedRequirements(requirements).map(value => ({ value, label: requirementLabel(value) }))]} />
                        </Form.Item>
                        <Form.Item name="requirementNotes" label="模型、素材和费用说明">
                            <TextArea disabled={busy} rows={2} maxLength={1000} placeholder="例如，生成视频时按所选模型计费" />
                        </Form.Item>
                    </details>
                </Form>}
        </AppModal>
    );
}
