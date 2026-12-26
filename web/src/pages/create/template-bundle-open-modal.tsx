import { FolderDown } from "lucide-react";

import { AppModal } from "@/components/ui/product/app-modal";
import type { TemplateBundleOpenRequest } from "./showcase-template-import";
import { Button } from "@/components/ui/base/buttons";

type Props = {
    template: TemplateBundleOpenRequest | null;
    importing: boolean;
    onCancel: () => void;
    onConfirm: (template: TemplateBundleOpenRequest) => void | Promise<void>;
};

export function TemplateBundleOpenModal({
    template,
    importing,
    onCancel,
    onConfirm,
}: Props) {
    return (
        <AppModal
            open={Boolean(template)}
            variant="confirm"
            width={440}
            title="在 BeefTV 中打开官方画布"
            onCancel={onCancel}
            footer={
                template ? (
                    <>
                        <Button variant="text" onClick={onCancel}>
                            {importing ? "取消导入" : "暂不导入"}
                        </Button>
                        <Button
                            variant="primary"
                            loading={importing}
                            icon={<FolderDown size={15} aria-hidden="true" />}
                            onClick={() => void onConfirm(template)}
                        >
                            {importing ? "正在导入画布…" : "导入并打开画布"}
                        </Button>
                    </>
                ) : null
            }
        >
            {template ? (
                <div className="flex flex-col gap-3.5" data-testid="template-bundle-open-modal">
                    <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <span
                                className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[length:var(--fs-caption)] font-medium"
                                style={{
                                    background: "var(--surface-hover)",
                                    color: "var(--user-ink)",
                                }}
                            >
                                官方示例画布
                            </span>
                            {template.nodesLabel ? (
                                <span
                                    className="rounded-full border px-2 py-0.5 text-[length:var(--fs-caption)]"
                                    style={{ borderColor: "var(--border)", color: "var(--user-ink-muted)" }}
                                >
                                    {template.nodesLabel}
                                </span>
                            ) : null}
                            {template.sizeLabel ? (
                                <span
                                    className="rounded-full border px-2 py-0.5 text-[length:var(--fs-caption)] tabular-nums"
                                    style={{ borderColor: "var(--border)", color: "var(--user-ink-muted)" }}
                                >
                                    {template.sizeLabel}
                                </span>
                            ) : null}
                        </div>

                        <div
                            className="text-[15px] font-semibold leading-snug"
                            style={{ color: "var(--user-ink)" }}
                        >
                            {template.title}
                        </div>

                        <p
                            className="m-0 text-[13px] leading-relaxed"
                            style={{ color: "var(--user-ink-muted)" }}
                        >
                            {template.subtitle}
                        </p>
                    </div>

                    <div
                        className="rounded-lg border px-3 py-2 text-[12px] leading-relaxed"
                        style={{
                            borderColor: "var(--border)",
                            background: "var(--bg-secondary)",
                            color: "var(--user-ink-muted)",
                        }}
                    >
                        将从官方加速地址下载并导入到你的本地工作区。导入查看节点、提示词与示例素材完全免费，不会触发生成扣费。
                    </div>
                </div>
            ) : null}
        </AppModal>
    );
}
