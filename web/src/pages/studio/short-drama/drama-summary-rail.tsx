import { Button, Progress } from "antd";
import { AlertTriangle, CheckCircle2, ExternalLink, Film, UserRound } from "lucide-react";

import type { ProjectDetail, ProjectUnit } from "@/services/api/projects";
import type { EpisodeProgressSummary, StaleShotsReport } from "./drama-diagnostics";

type DramaSummaryRailProps = {
    detail: ProjectDetail;
    activeUnit: ProjectUnit | undefined;
    progress: EpisodeProgressSummary | null;
    staleReport: StaleShotsReport | null;
    openingCanvas: boolean;
    onSelectUnit: (unitId: string) => void;
    onOpenCanvas: () => void;
};

export function DramaSummaryRail({
    detail,
    activeUnit,
    progress,
    staleReport,
    openingCanvas,
    onSelectUnit,
    onOpenCanvas,
}: DramaSummaryRailProps) {
    return (
        <aside className="sds-summary-rail" aria-label="剧集进度与成本策略">
            <div className="sds-summary-card">
                <div className="sds-summary-head">
                    <strong>{detail.project.name}</strong>
                    <span className="sds-tabular">{progress?.completionPercent ?? 0}%</span>
                </div>
                <Progress percent={progress?.completionPercent ?? 0} showInfo={false} size="small" />
                <dl className="sds-metric-list">
                    <div>
                        <dt>分集剧本</dt>
                        <dd className="sds-tabular">
                            {progress?.scriptReadyUnits ?? 0} / {progress?.totalUnits ?? 0}
                        </dd>
                    </div>
                    <div>
                        <dt>定妆角色</dt>
                        <dd className="sds-tabular">
                            {progress?.readyCharacters ?? 0} / {progress?.characterCount ?? 0}
                        </dd>
                    </div>
                    <div>
                        <dt>480p 试样</dt>
                        <dd className="sds-tabular">
                            {progress?.trial480pShots ?? 0} / {progress?.totalShots ?? 0}
                        </dd>
                    </div>
                    <div>
                        <dt>2× 超分定稿</dt>
                        <dd className="sds-tabular">
                            {progress?.upscaled1080pShots ?? 0} / {progress?.totalShots ?? 0}
                        </dd>
                    </div>
                </dl>
            </div>

            {staleReport && staleReport.staleShots.length > 0 ? (
                <div className="sds-summary-alert">
                    <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                    <div>
                        <strong>{staleReport.staleShots.length} 个旧镜头版本漂移</strong>
                        <p>主角卡更新后，建议到 Step 3 核对并重拍首帧。</p>
                    </div>
                </div>
            ) : (
                <div className="sds-summary-ok">
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
                    <span>资产版本与当前分镜状态一致</span>
                </div>
            )}

            <div className="sds-summary-card">
                <div className="sds-summary-head">
                    <strong>分集矩阵</strong>
                    <Film className="size-3.5" />
                </div>
                <div className="sds-episode-matrix">
                    {(progress?.perUnit || []).map((unit) => (
                        <button
                            key={unit.unitId}
                            type="button"
                            className="sds-matrix-row"
                            data-active={unit.unitId === activeUnit?.id ? "true" : "false"}
                            onClick={() => onSelectUnit(unit.unitId)}
                        >
                            <span className="truncate">{unit.title}</span>
                            <span className="sds-tabular">{unit.shotCount}镜</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className="sds-summary-card">
                <div className="sds-summary-head">
                    <strong>默认成本漏斗</strong>
                    <UserRound className="size-3.5" />
                </div>
                <ul className="sds-cost-list">
                    <li>
                        日常首帧：<code>gpt-image-2.5</code>
                    </li>
                    <li>
                        主角三视图：<code>gpt-image-2.6</code>
                    </li>
                    <li>
                        480p 对白/试样：<code>minimax-h3-beeftv</code> / <code>seedance-2.5</code>
                    </li>
                    <li>
                        2× 升清 1080p：<code>flashvsr-plus-beeftv</code>
                    </li>
                    <li>
                        高潮动作镜：<code>kling-4.0</code>
                    </li>
                </ul>
                <Button
                    block
                    size="small"
                    icon={<ExternalLink className="size-3.5" />}
                    loading={openingCanvas}
                    onClick={onOpenCanvas}
                >
                    进入关联无限画布
                </Button>
            </div>
        </aside>
    );
}
