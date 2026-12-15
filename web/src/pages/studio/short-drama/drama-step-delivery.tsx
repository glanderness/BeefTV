import { App, Button, Checkbox, Tag } from "antd";
import copy from "copy-to-clipboard";
import { CheckCircle2, ClipboardCheck, Copy, Film, ShieldCheck, SlidersHorizontal, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { updateProjectUnit, type ProjectDetail, type ProjectUnit } from "@/services/api/projects";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import {
    PREFLIGHT_COMPLIANCE_ITEMS,
    WECHAT_13_SUBMISSION_FIELDS,
    computeEpisodeProgress,
    findStaleShots,
} from "./drama-diagnostics";

type DramaStepDeliveryProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    onRefresh: () => Promise<void>;
};

export function DramaStepDelivery({ detail, activeUnit, onRefresh }: DramaStepDeliveryProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();

    const [openingTimeline, setOpeningTimeline] = useState(false);
    const [complianceOpen, setComplianceOpen] = useState(false);
    const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
    const [markingCompleted, setMarkingCompleted] = useState(false);

    const progress = useMemo(() => computeEpisodeProgress(detail), [detail]);
    const staleReport = useMemo(() => findStaleShots(detail), [detail]);

    const currentUnitProgress = useMemo(
        () => progress.perUnit.find((item) => item.unitId === activeUnit?.id),
        [activeUnit?.id, progress.perUnit],
    );

    const handleOpenTimeline = async () => {
        setOpeningTimeline(true);
        try {
            const path = await openOrCreateCanvasForUnit(detail, activeUnit, { panel: "timeline" });
            void navigate(path);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "打开画布时间线失败");
        } finally {
            setOpeningTimeline(false);
        }
    };

    const handleMarkUnitDelivered = async () => {
        if (!activeUnit) return;
        setMarkingCompleted(true);
        try {
            const nextStatus = activeUnit.status === "completed" ? "ready" : "completed";
            await updateProjectUnit(detail.project.id, activeUnit.id, {
                title: activeUnit.title,
                sourceText: activeUnit.sourceText,
                status: nextStatus,
            });
            await onRefresh();
            message.success(nextStatus === "completed" ? "本集已标记为已交付" : "已恢复为分镜就绪状态");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新交付状态失败");
        } finally {
            setMarkingCompleted(false);
        }
    };

    const handleCopySubmissionTemplate = () => {
        const lines = [
            `【微短剧 AI 制作投稿预填表】`,
            `项目名称：${detail.project.name}`,
            `当前分集：${activeUnit?.title || "全剧"}`,
            `目标画幅：${detail.project.aspectRatio || "9:16"}`,
            `分镜总数：${currentUnitProgress?.shotCount ?? progress.totalShots} 镜`,
            `主要角色数：${progress.characterCount} 个`,
            "",
            ...WECHAT_13_SUBMISSION_FIELDS,
        ];
        copy(lines.join("\n"));
        message.success("已复制 13 项投稿预填表清单到剪贴板");
    };

    const checklistRows = [
        {
            id: "script",
            label: "剧本与前 3 秒钩子定稿",
            done: Boolean(currentUnitProgress?.hasScript),
            detail: currentUnitProgress?.hasScript ? `${activeUnit?.wordCount ?? 0} 字` : "请在 Step 1 保存剧本文本",
        },
        {
            id: "bible",
            label: "角色三视图与专属音色锁定",
            done: progress.readyCharacters > 0,
            detail: `${progress.readyCharacters} / ${progress.characterCount} 角色就绪`,
        },
        {
            id: "shots",
            label: "分镜拆解与版本一致性检查",
            done: (currentUnitProgress?.shotCount ?? 0) > 0 && staleReport.staleShots.length === 0,
            detail:
                staleReport.staleShots.length > 0
                    ? `仍有 ${staleReport.staleShots.length} 个过期旧镜头待重拍`
                    : `本集共 ${currentUnitProgress?.shotCount ?? 0} 镜`,
        },
        {
            id: "upscale",
            label: "480p 试样与 2× 超分升清",
            done: (currentUnitProgress?.upscaled1080pCount ?? 0) > 0,
            detail: `已升清 ${currentUnitProgress?.upscaled1080pCount ?? 0} 镜（推荐 flashvsr-plus-beeftv）`,
        },
    ];

    const completedPreflightCount = PREFLIGHT_COMPLIANCE_ITEMS.filter((item) => checkedItems[item.id]).length;

    return (
        <div className="sds-delivery-stack">
            <section className="sds-panel">
                <div className="sds-panel-header">
                    <div>
                        <h2 className="sds-panel-title">三层混音排轨、过审预检与交付</h2>
                        <p className="sds-panel-desc">
                            将定稿镜头送入画布时间线，按真实时长自动铺好视觉轨 + 台词轨 + 独立 BGM 轨并启用 -14 LUFS 响度均衡。
                        </p>
                    </div>
                    <div className="sds-inline-actions">
                        <Button
                            icon={<ShieldCheck className="size-3.5" />}
                            onClick={() => setComplianceOpen(true)}
                        >
                            0 元过审预检与 12-01 抽屉（{completedPreflightCount}/{PREFLIGHT_COMPLIANCE_ITEMS.length}）
                        </Button>
                        <Button
                            type="primary"
                            icon={<SlidersHorizontal className="size-3.5" />}
                            loading={openingTimeline}
                            onClick={() => void handleOpenTimeline()}
                        >
                            进入画布时间线精剪（-14 LUFS）
                        </Button>
                    </div>
                </div>

                <div className="sds-checklist-grid">
                    {checklistRows.map((row) => (
                        <div key={row.id} className="sds-checklist-card" data-done={row.done ? "true" : "false"}>
                            <div className="sds-checklist-head">
                                <CheckCircle2 className={row.done ? "size-4 text-emerald-500" : "size-4 opacity-35"} />
                                <strong>{row.label}</strong>
                            </div>
                            <span className="sds-muted-stat">{row.detail}</span>
                        </div>
                    ))}
                </div>

                <div className="sds-timeline-guide-box">
                    <div className="sds-diag-title-row">
                        <Film className="size-4 shrink-0" />
                        <strong>画布时间线精剪与三层音画交付说明</strong>
                    </div>
                    <ol className="sds-guide-steps">
                        <li>点击上方「进入画布时间线精剪（-14 LUFS）」会自动打开或创建当前分集的关联画布并唤起多轨时间线弹窗。</li>
                        <li>在时间线内按 `durationMs` 对齐「视觉轨 + 角色台词轨 + BGM 轨」，勾选导出选项中的「响度均衡（-14 LUFS）」。</li>
                        <li>导出前在时间线或合规抽屉执行免费本地 `media.check` + `whisper.cpp` 台词检查，并免费叠加「AI生成」角标。</li>
                    </ol>
                    <div className="sds-panel-footer">
                        <span className="sds-muted-stat">
                            当前分集状态：{activeUnit?.status === "completed" ? "已交付" : "制作中"}
                        </span>
                        <Button
                            loading={markingCompleted}
                            disabled={!activeUnit}
                            onClick={() => void handleMarkUnitDelivered()}
                        >
                            {activeUnit?.status === "completed" ? "取消已交付标记" : "标记本集已交付"}
                        </Button>
                    </div>
                </div>
            </section>

            <section className="sds-panel">
                <div className="sds-panel-header">
                    <div>
                        <h2 className="sds-panel-title">0 元平台过审与合规交付清单</h2>
                        <p className="sds-panel-desc">全部检查均支持本地 0 元优先执行，出片前顺手过一遍抖音 / 红果 / 微信短剧规范。</p>
                    </div>
                    <Button size="small" icon={<Copy className="size-3.5" />} onClick={handleCopySubmissionTemplate}>
                        复制 13 项投稿表
                    </Button>
                </div>
                <div className="sds-compliance-list">
                    {PREFLIGHT_COMPLIANCE_ITEMS.map((item) => {
                        const checked = Boolean(checkedItems[item.id]);
                        return (
                            <div key={item.id} className="sds-compliance-row">
                                <Checkbox
                                    checked={checked}
                                    onChange={(e) =>
                                        setCheckedItems((prev) => ({ ...prev, [item.id]: e.target.checked }))
                                    }
                                >
                                    <strong>{item.title}</strong>
                                </Checkbox>
                                <div className="sds-inline-actions">
                                    <Tag color="green">{item.costLabel}</Tag>
                                    <Tag>{item.toolHint}</Tag>
                                </div>
                                <p className="sds-compliance-desc">{item.description}</p>
                            </div>
                        );
                    })}
                </div>
            </section>

            <AppDrawer
                open={complianceOpen}
                onClose={() => setComplianceOpen(false)}
                title="0 元过审预检 & 微信 12-01 投稿交付"
                rootClassName="short-drama-studio-page"
                size="min(520px, 100vw)"
            >
                <div className="sds-drawer-body">
                    <div className="sds-drawer-section">
                        <div className="sds-diag-title-row">
                            <Sparkles className="size-4 shrink-0" />
                            <strong>四项 0 元本地合规体检</strong>
                        </div>
                        {PREFLIGHT_COMPLIANCE_ITEMS.map((item) => (
                            <label key={item.id} className="sds-drawer-check-item">
                                <Checkbox
                                    checked={Boolean(checkedItems[item.id])}
                                    onChange={(e) =>
                                        setCheckedItems((prev) => ({ ...prev, [item.id]: e.target.checked }))
                                    }
                                />
                                <div>
                                    <div className="sds-inline-actions">
                                        <strong>{item.title}</strong>
                                        <Tag color="green">{item.costLabel}</Tag>
                                    </div>
                                    <p className="sds-compliance-desc">{item.description}</p>
                                </div>
                            </label>
                        ))}
                    </div>

                    <div className="sds-drawer-section">
                        <div className="sds-panel-header">
                            <div className="sds-diag-title-row">
                                <ClipboardCheck className="size-4 shrink-0" />
                                <strong>微信短剧 12-01 AI 证明与 13 项投稿表</strong>
                            </div>
                            <Button size="small" icon={<Copy className="size-3.5" />} onClick={handleCopySubmissionTemplate}>
                                一键复制
                            </Button>
                        </div>
                        <p className="sds-compliance-desc">
                            配合画布插件 `beeftv-drama-delivery`，可导出 30–45 秒 AI 制作过程证明视频（MP4）并提交以下 13 项核对信息：
                        </p>
                        <ol className="sds-submission-list">
                            {WECHAT_13_SUBMISSION_FIELDS.map((field) => (
                                <li key={field}>{field}</li>
                            ))}
                        </ol>
                    </div>
                </div>
            </AppDrawer>
        </div>
    );
}
