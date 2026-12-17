import { Button, Switch, Tooltip } from "antd";
import { Lock, Unlock } from "lucide-react";

type Props = {
    mode: "create" | "edit";
    character: boolean;
    locked: boolean;
    projectExclusive: boolean;
    disabled?: boolean;
    compact?: boolean;
    onToggleLocked: (next: boolean) => void;
    onToggleProjectExclusive: (next: boolean) => void;
};

export function EntityCardVersionLockBar({
    mode, character, locked, projectExclusive, disabled, compact, onToggleLocked, onToggleProjectExclusive,
}: Props) {
    const editing = mode === "edit";
    const lockScope = character ? "设定、参考图、音色和专属标记" : "设定、参考图和专属标记";
    return (
        <div className="entity-version" data-entity-version-lock-bar="true">
            <div className="entity-version-actions">
                {!compact && (
                    <Tooltip title="标记为项目专属，跨剧复用时会提示风险">
                        <label>
                            <Switch
                                size="small"
                                checked={projectExclusive}
                                disabled={disabled || (editing && locked)}
                                aria-label="本项目专属"
                                onChange={onToggleProjectExclusive}
                            />
                            本项目专属
                        </label>
                    </Tooltip>
                )}
                <Tooltip title={locked ? "解锁后可以继续修改设定" : `保存后锁定${lockScope}`}>
                    <Button
                        size="small"
                        type="text"
                        disabled={disabled}
                        icon={locked ? <Unlock size={14} /> : <Lock size={14} />}
                        onClick={() => onToggleLocked(!locked)}
                    >
                        {locked ? "解锁编辑" : "锁定定稿"}
                    </Button>
                </Tooltip>
            </div>
            {!compact && locked && (
                <span role="status">{editing ? "已锁定，解锁后可修改" : "创建后将锁定"}{lockScope}</span>
            )}
        </div>
    );
}
