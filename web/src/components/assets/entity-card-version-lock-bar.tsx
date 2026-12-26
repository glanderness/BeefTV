import { Switch } from "@/components/ui/base/switch";
import { Tooltip } from "@/components/ui/base/tooltip";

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
    character, locked, projectExclusive, disabled, compact, onToggleLocked, onToggleProjectExclusive,
}: Props) {
    const scopeLabel = character ? "设定、参考图与音色" : "设定与参考图";
    return (
        <div className="entity-version" data-entity-version-lock-bar="true">
            <div className="entity-version-actions">
                {!compact && (
                    <Tooltip title="标记为项目专属，跨剧复用时会提示风险">
                        <label>
                            <Switch
                                size="sm"
                                checked={projectExclusive}
                                disabled={disabled}
                                aria-label="本项目专属"
                                onChange={onToggleProjectExclusive}
                            />
                            本项目专属
                        </label>
                    </Tooltip>
                )}
                <Tooltip title={`关闭后，AI 助手不能未经确认自动修改此卡的${scopeLabel}；你本人随时可以直接编辑保存`}>
                    <label>
                        <Switch
                            size="sm"
                            checked={!locked}
                            disabled={disabled}
                            aria-label="允许 AI 助手自动修改"
                            onChange={(allowAi) => onToggleLocked(!allowAi)}
                        />
                        允许 AI 助手自动修改
                    </label>
                </Tooltip>
            </div>
        </div>
    );
}
