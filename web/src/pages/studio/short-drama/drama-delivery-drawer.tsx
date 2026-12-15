import { App, Button, Checkbox, Tag } from "antd";
import copy from "copy-to-clipboard";
import { CheckCircle2, Copy, Film, ShieldCheck, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { updateProjectUnit, type ProjectDetail, type ProjectUnit } from "@/services/api/projects";
import type { CanvasNodeData } from "@/types/canvas";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import {
    PREFLIGHT_COMPLIANCE_ITEMS,
    WECHAT_13_SUBMISSION_FIELDS,
    computeEpisodeProgress,
} from "./drama-diagnostics";
import "./short-drama-studio.css";

type DramaDeliveryDrawerProps = {
    open: boolean;
    onClose: () => void;
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    canvasNodes?: readonly CanvasNodeData[];
    onRefresh: () => Promise<void>;
    onAskAgentPrecheck: () => void;
    onAskAgentDeliver?: () => void;
    onOpenTimeline?: () => void;
};

export function isDeliveredCanvasVideoNode(node: CanvasNodeData): boolean {
    if (node.type !== "video") return false;
    const meta = node.metadata as Record<string, unknown> | undefined;
    if (!Boolean(meta?.content || meta?.storageKey) || meta?.status === "loading" || meta?.status === "error") return false;
    return meta?.taskType === "timeline_render" || meta?.derivedKind === "video_label";
}

export function DramaDeliveryDrawer({
    open,
    onClose,
    detail,
    activeUnit,
    canvasNodes,
    onRefresh,
    onAskAgentPrecheck,
    onAskAgentDeliver,
    onOpenTimeline,
}: DramaDeliveryDrawerProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [openingTimeline, setOpeningTimeline] = useState(false);
    const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
    const [markingDelivered, setMarkingDelivered] = useState(false);

    const progress = useMemo(() => computeEpisodeProgress(detail), [detail]);
    const activeSummary = useMemo(
        () => progress.perUnit.find((item) => item.unitId === activeUnit?.id),
        [progress.perUnit, activeUnit?.id],
    );
    const liveCanvasSignals = useMemo(() => {
        const readyVideos = (canvasNodes || []).filter((node) => {
            if (node.type !== "video") return false;
            const meta = node.metadata as Record<string, unknown> | undefined;
            return Boolean(meta?.content || meta?.storageKey) && meta?.status !== "loading" && meta?.status !== "error";
        });
        const shotVideos = readyVideos.filter((node) => {
            const meta = node.metadata as Record<string, unknown> | undefined;
            return meta?.derivedKind !== "video_label" && meta?.taskType !== "timeline_render";
        });
        const hdFinalVideos = readyVideos.filter((node) => {
            const meta = node.metadata as Record<string, unknown> | undefined;
            if (meta?.taskType === "timeline_render") return true;
            if (meta?.derivedKind === "video_label") return false;
            const w = Number(meta?.naturalWidth ?? meta?.width ?? 0);
            const h = Number(meta?.naturalHeight ?? meta?.height ?? 0);
            return w > 0 && h > 0 && Math.min(w, h) >= 1080;
        });
        const hasAiLabel = readyVideos.some((node) => {
            const meta = node.metadata as Record<string, unknown> | undefined;
            return meta?.derivedKind === "video_label" || Boolean(meta?.labelText);
        });
        return {
            shotCount: Math.max(activeSummary?.shotCount ?? 0, shotVideos.length),
            trialCount: Math.max(activeSummary?.trial480pCount ?? 0, shotVideos.length),
            hdCount: Math.max(activeSummary?.upscaled1080pCount ?? 0, hdFinalVideos.length),
            autoChecked: {
                "ai-label-pill": hasAiLabel,
            } as Record<string, boolean>,
        };
    }, [activeSummary?.shotCount, activeSummary?.trial480pCount, activeSummary?.upscaled1080pCount, canvasNodes]);

    const handleOpenTimeline = async () => {
        if (onOpenTimeline) {
            onClose();
            onOpenTimeline();
            return;
        }
        if (!activeUnit) return;
        setOpeningTimeline(true);
        try {
            const targetPath = await openOrCreateCanvasForUnit(detail, activeUnit, { panel: "timeline" });
            await onRefresh();
            onClose();
            navigate(targetPath);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "打开时间线失败");
        } finally {
            setOpeningTimeline(false);
        }
    };

    const handleToggleDelivered = async () => {
        if (!activeUnit) return;
        setMarkingDelivered(true);
        try {
            const nextStatus = activeUnit.status === "completed" ? "ready" : "completed";
            await updateProjectUnit(detail.project.id, activeUnit.id, {
                title: activeUnit.title,
                sourceText: activeUnit.sourceText,
                status: nextStatus,
            });
            await onRefresh();
            message.success(nextStatus === "completed" ? "已标记本集交付" : "已恢复本集为制作中");
        } catch (err) {
            message.error(err instanceof Error ? err.message : "更新状态失败");
        } finally {
            setMarkingDelivered(false);
        }
    };

    const handleCopy13Fields = () => {
        const header = `【微信短剧 12-01 备案表预填】项目：${detail.project.name}（${activeUnit?.title || "第1集"}）`;
        copy(`${header}\n${WECHAT_13_SUBMISSION_FIELDS.join("\n")}`);
        message.success("已复制 13 项微短剧投稿表模板");
    };

    return (
        <AppDrawer
            open={open}
            onClose={onClose}
            title="时间线精剪与 0 元过审交付"
            size={560}
        >
            <div className="sds-drawer-stack sds-drawer-scope">
                <div className="sds-delivery-hero">
                    <div>
                        <strong>{activeUnit?.title || "当前分集"}</strong>
                        <p className="sds-muted-text sds-tabular">
                            分镜 {liveCanvasSignals.shotCount} 镜 · 已出片 {liveCanvasSignals.trialCount} · 1080p 成片 {liveCanvasSignals.hdCount}
                        </p>
                    </div>
                    <Tag color={activeUnit?.status === "completed" ? "green" : "blue"}>
                        {activeUnit?.status === "completed" ? "已交付" : "制作中"}
                    </Tag>
                </div>

                <div className="sds-inline-actions">
                    <Button
                        type="primary"
                        icon={<Film className="size-4" />}
                        loading={openingTimeline}
                        onClick={() => void handleOpenTimeline()}
                    >
                        进入时间线精剪 (-14 LUFS)
                    </Button>
                    <Button
                        icon={<Sparkles className="size-4" />}
                        onClick={() => {
                            onAskAgentPrecheck();
                            onClose();
                        }}
                    >
                        让 Agent 执行 0 元体检
                    </Button>
                    {onAskAgentDeliver ? (
                        <Button
                            icon={<CheckCircle2 className="size-4" />}
                            onClick={() => {
                                onAskAgentDeliver();
                                onClose();
                            }}
                        >
                            Agent 加角标并合成片
                        </Button>
                    ) : null}
                    <Button loading={markingDelivered} onClick={() => void handleToggleDelivered()}>
                        {activeUnit?.status === "completed" ? "恢复制作中" : "标记本集已交付"}
                    </Button>
                </div>

                <div className="sds-checklist-wrap">
                    <div className="sds-checklist-head">
                        <strong>
                            <ShieldCheck className="size-4 inline mr-1.5" />
                            四项 0 元过审自检清单
                        </strong>
                        <Button size="small" icon={<Copy className="size-3.5" />} onClick={handleCopy13Fields}>
                            复制微信 12-01 13项表
                        </Button>
                    </div>
                    {PREFLIGHT_COMPLIANCE_ITEMS.map((item) => (
                        <div key={item.id} className="sds-checklist-item">
                            <Checkbox
                                checked={item.id in checkedItems ? Boolean(checkedItems[item.id]) : Boolean(liveCanvasSignals.autoChecked[item.id])}
                                onChange={(e) => setCheckedItems((prev) => ({ ...prev, [item.id]: e.target.checked }))}
                            >
                                <strong>{item.title}</strong>
                            </Checkbox>
                            <p className="sds-muted-text">{item.description}</p>
                        </div>
                    ))}
                </div>

                <div className="sds-submission-box">
                    <div className="sds-checklist-head">
                        <strong>微信短剧 12-01 提交核对条目</strong>
                        <Tag color="green">
                            <CheckCircle2 className="size-3 inline mr-1" />
                            0 元本地打包支持
                        </Tag>
                    </div>
                    <ol className="sds-submission-list">
                        {WECHAT_13_SUBMISSION_FIELDS.map((field) => (
                            <li key={field}>{field}</li>
                        ))}
                    </ol>
                </div>
            </div>
        </AppDrawer>
    );
}
