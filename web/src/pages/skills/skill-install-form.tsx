import { Form, type FormProps } from "@/components/ui/base/form";
import { Upload, type UploadFile } from "@/components/ui/base/upload";
import { Select } from "@/components/ui/base/select";
import { GitBranch, UploadCloud } from "lucide-react";
import { Switch } from "@/components/ui/base/switch";
import { WorkspaceForm } from "@/components/ui/product/workspace-form";
import { fallbackSkillCategories } from "./skill-catalog";
import { Input } from "@/components/ui/base/input";

export type InstallMode = "markdown" | "zip" | "github";
export type InstallFormValues = {
    name?: string;
    description?: string;
    tag: string;
    is_public: boolean;
    url?: string;
    ref?: string;
    subdir?: string;
    autoUpdate: boolean;
    files?: UploadFile[];
};

type SkillInstallFormProps = Pick<FormProps<InstallFormValues>, "form" | "id" | "initialValues" | "onFinish"> & {
    mode: InstallMode;
    installing: boolean;
    localRuntime: boolean;
};

/** Import owns its source fields; the shared form owns binding, errors and focus. */
export function SkillInstallForm({ form, id, initialValues, onFinish, mode, installing, localRuntime }: SkillInstallFormProps) {
    return <WorkspaceForm<InstallFormValues> form={form} id={id} name={id} initialValues={initialValues}
        className="skill-install-form" disabled={installing} aria-busy={installing} onFinish={onFinish}>
        {mode === "github" ? (
            <Form.Item name="url" label="GitHub 地址" rules={[{ required: true, message: "请填写 GitHub 仓库地址" }, { type: "url", message: "请输入有效链接" }]}>
                <Input disabled={installing} type="url" inputMode="url" spellCheck={false} prefix={<GitBranch className="size-4 text-foreground/35" />} placeholder="https://github.com/owner/repository" />
            </Form.Item>
        ) : (
            <Form.Item name="files" valuePropName="fileList" getValueFromEvent={({ fileList }: { fileList: UploadFile[] }) => fileList.slice(-1)}
                rules={[{ required: true, type: "array", min: 1, message: `请选择一个 ${mode === "zip" ? "ZIP 技能包" : "Markdown 文件"}` }]}>
                <Upload.Dragger disabled={installing} accept={mode === "zip" ? ".zip,application/zip" : ".md,.markdown,text/markdown"}
                    maxCount={1}
                    beforeUpload={(file) => {
                        if (file.size > 200 * 1024 * 1024) {
                            form?.setFields([{ name: "files", errors: ["技能文件超过 200MB，请精简后重新选择。"] }]);
                            return Upload.LIST_IGNORE;
                        }
                        return false;
                    }}>
                    <div className="flex items-center justify-center gap-2 text-sm font-medium">
                        <UploadCloud className="size-5 shrink-0 text-muted-foreground" />
                        拖入或选择 {mode === "zip" ? "ZIP 技能包" : "Markdown 文件"}
                    </div>
                    {mode === "zip" && <p className="mt-1 text-xs text-muted-foreground">根目录或唯一子目录须包含 SKILL.md</p>}
                </Upload.Dragger>
            </Form.Item>
        )}
        <div className="skill-install-fields">
            {mode === "github" ? <>
                <Form.Item name="ref" label="分支或标签"><Input disabled={installing} spellCheck={false} placeholder="默认分支" /></Form.Item>
                <Form.Item name="subdir" label="技能子目录"><Input disabled={installing} spellCheck={false} placeholder="单个技能可留空" /></Form.Item>
            </> : <>
                <Form.Item name="name" label="覆盖名称"><Input disabled={installing} maxLength={80} autoComplete="off" placeholder="自动读取名称" /></Form.Item>
                <Form.Item name="description" label="覆盖简介"><Input disabled={installing} maxLength={1024} autoComplete="off" placeholder="自动读取简介" /></Form.Item>
            </>}
            <Form.Item name="tag" label="技能分类" rules={[{ required: true, message: "请选择技能分类" }]}>
                <Select disabled={installing} options={fallbackSkillCategories} />
            </Form.Item>
        </div>
        {(!localRuntime || mode === "github") && <div className="skill-install-options">
            {!localRuntime && <Form.Item name="is_public" label="公开状态" valuePropName="checked" extra="公开后其他用户可使用">
                <Switch disabled={installing} aria-label="公开状态" checkedChildren="公开" unCheckedChildren="私有" />
            </Form.Item>}
            {mode === "github" && <Form.Item name="autoUpdate" label="自动同步" valuePropName="checked" extra="每 6 小时检查一次更新">
                <Switch disabled={installing} aria-label="自动同步" checkedChildren="开启" unCheckedChildren="关闭" />
            </Form.Item>}
        </div>}
    </WorkspaceForm>;
}
