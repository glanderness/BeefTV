import { Button, Tooltip } from "antd";
import { Lock, ShieldCheck, Unlock } from "lucide-react";

import { entityCardVersionLabel } from "@/lib/entity-card";

type Props = {
    mode: "create" | "edit";
    version: number;
    locked: boolean;
    projectExclusive: boolean;
    disabled?: boolean;
    onToggleLocked: (next: boolean) => void;
};

export function EntityCardVersionLockBar({
    mode,
    version,
    locked,
    projectExclusive,
    disabled = false,
    onToggleLocked,
}: Props) {
    const versionLabel = entityCardVersionLabel(version);
    const lockTooltip = mode === "edit" && locked
        ? "已锁定保护：外貌、参考图、音色与专属标记已冻结，解锁后可修改并自动升版"
        : "定稿后可锁定冻结形象；后续每次修改核心设定、参考图或声音都会自动升版";

    return (
        <div className="flex flex-wrap items-center gap-1.5" data-entity-version-lock-bar="true">
            <span className="inline-flex items-center rounded bg-foreground/[.08] px-1.5 py-0.5 text-xs font-semibold tabular-nums text-foreground">
                {versionLabel}
            </span>
            {projectExclusive ? (
                <span
                    className="inline-flex items-center gap-1 rounded bg-sky-500/12 px-1.5 py-0.5 text-xs font-medium text-sky-700 dark:text-sky-300"
                    title="已标记为本项目专属主体"
                >
                    <ShieldCheck className="size-3" />
                    <span>专属</span>
                </span>
            ) : null}
            <Tooltip title={lockTooltip}>
                <Button
                    size="small"
                    disabled={disabled}
                    type={locked ? "primary" : "default"}
                    ghost={locked}
                    icon={locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />}
                    onClick={() => onToggleLocked(!locked)}
                >
                    {locked ? "解锁编辑" : "锁定定稿"}
                </Button>
            </Tooltip>
        </div>
    );
}

export function EntityCardVersionNotice({
    mode,
    version,
    locked,
    referencedShotCount,
}: {
    mode: "create" | "edit";
    version: number;
    locked: boolean;
    referencedShotCount: number;
}) {
    if (mode !== "edit") return null;
    if (locked) {
        return (
            <p className="m-0 rounded-md border border-amber-500/25 bg-amber-500/[.07] px-2.5 py-1.5 text-xs leading-5 text-amber-800 dark:text-amber-200">
                已定稿锁定：参考图、声音与视觉设定已冻结，助手与外部工具不可修改；如需调整请先点「解锁编辑」。
            </p>
        );
    }
    if (referencedShotCount > 0) {
        return (
            <p className="m-0 rounded-md border border-border bg-foreground/[.025] px-2.5 py-1.5 text-xs leading-5 text-[var(--user-ink-muted)]">
                画布已有 {referencedShotCount} 个镜头引用此卡，修改参考图、声音或外貌设定后将自动升版为 {entityCardVersionLabel(version + 1)}。
            </p>
        );
    }
    return null;
}
