import { ChevronRight, Copy, CornerDownLeft, Tags } from "lucide-react";
import type { ReactNode } from "react";

import { useCopyText } from "@/hooks/use-copy-text";
import type { CanvasTheme } from "@/lib/canvas-theme";

type Props = {
    kind: "图片" | "视频";
    testIdPrefix: "canvas-image" | "canvas-video";
    theme: CanvasTheme;
    prompt: string;
    promptChanged?: boolean;
    rows: Array<{ label: string; value: string; changed?: boolean }>;
    headerAction?: ReactNode;
    onRestore?: () => void;
    onOpenNodeInfo?: () => void;
    nodeInfoLabel?: string;
};

export function formatDateTimeExact(iso?: string): string {
    if (!iso) return "未记录";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function CanvasMediaInfoSidebar({
    kind, testIdPrefix, theme, prompt, promptChanged, rows, headerAction, onRestore, onOpenNodeInfo, nodeInfoLabel = "节点信息",
}: Props) {
    const copyText = useCopyText();
    const details = rows.filter(row => row.changed || (row.value && row.value !== "未记录"));
    const showPrompt = Boolean(prompt || promptChanged);
    return (
        <aside
            aria-label="生成信息面板"
            data-testid={`${testIdPrefix}-info-sidebar`}
            className="media-viewer-info"
        >
            <div className="viewer-info-heading">
                <h2 className="viewer-heading">{kind}信息</h2>
                {headerAction}
            </div>
            <div data-canvas-wheel-scroll className="viewer-info-scroll thin-scrollbar">
                {showPrompt ? (
                    <section>
                        <div className="viewer-prompt-heading">
                            <span>提示词</span>
                            {promptChanged ? (
                                <span
                                    data-testid={`${testIdPrefix}-prompt-diff-badge`}
                                    className="rounded px-1.5 py-0.5"
                                    style={{ background: theme.accent.warningSoft, color: theme.accent.warningText }}
                                >
                                    有调整
                                </span>
                            ) : null}
                            {prompt ? (
                                <button
                                    type="button"
                                    data-testid={`${testIdPrefix}-copy-prompt`}
                                    className="viewer-tool"
                                    onClick={() => copyText(prompt, "提示词已复制")}
                                >
                                    <Copy className="size-3.5" />复制
                                </button>
                            ) : null}
                        </div>
                        <div data-testid={`${testIdPrefix}-prompt-box`} className="viewer-prompt thin-scrollbar">
                            {prompt || "无提示词"}
                        </div>
                    </section>
                ) : null}
                {details.length ? (
                    <dl className="viewer-specs">
                        {details.map(row => (
                            <div key={row.label}>
                                <dt>{row.label}</dt>
                                <dd>
                                    {row.changed ? (
                                        <span className="mr-1.5 inline-block size-1.5 rounded-full bg-amber-500 align-middle" title="与另一对比图不同" />
                                    ) : null}
                                    {row.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                ) : !showPrompt ? <p className="viewer-info-empty">暂无{kind}信息</p> : null}
                {onRestore ? (
                    <button
                        type="button"
                        data-testid={`${testIdPrefix}-restore-params`}
                        className="viewer-tool viewer-restore"
                        onClick={onRestore}
                    >
                        <CornerDownLeft className="size-3.5" />回填此版提示词与参数
                    </button>
                ) : null}
                {onOpenNodeInfo ? (
                    <button
                        type="button"
                        data-testid={`${testIdPrefix}-open-node-info`}
                        className="viewer-tool viewer-node-link"
                        onClick={onOpenNodeInfo}
                    >
                        <Tags className="size-3.5" />
                        {nodeInfoLabel}
                        <ChevronRight className="ml-auto size-3.5" />
                    </button>
                ) : null}
            </div>
        </aside>
    );
}
