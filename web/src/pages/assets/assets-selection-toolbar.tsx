import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";

export function AssetsSelectionToolbar({ label, count, onClear, onDelete, selectionAction, children }: {
    label: string;
    count: number;
    onClear: () => void;
    onDelete: () => void;
    selectionAction?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className="assets-batch-bar" role="toolbar" aria-label={label}>
            <div className="assets-batch-selection" role="group" aria-label="选择素材">
                <span className="assets-batch-count">已选择 <strong>{count}</strong> 个素材</span>
                {selectionAction}
                <button type="button" onClick={onClear}>取消选择</button>
            </div>
            <div className="assets-batch-actions" role="group" aria-label="处理选中素材">
                {children}
                <button type="button" className="assets-batch-delete" onClick={onDelete}>
                    <Trash2 size={14} aria-hidden="true" />
                    永久删除
                </button>
            </div>
        </div>
    );
}
