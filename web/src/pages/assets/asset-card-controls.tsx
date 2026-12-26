import { Popover } from "@/components/ui/base/popover";
import { useState, type ComponentPropsWithRef } from "react";

import { Trash2 } from "lucide-react";
import { Tooltip, type TooltipProps } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";

const hintProps: Partial<TooltipProps> = {
    delay: 250,
    closeDelay: 0,
    trigger: "hover",
};

export function AssetCardAction({ hint, onClick, ...props }: ComponentPropsWithRef<"button"> & { hint: string | null }) {
    const [open, setOpen] = useState(false);
    return (
        <Tooltip {...hintProps} title={hint} open={open && !!hint} onOpenChange={setOpen}>
            <button
                type="button"
                title=""
                {...props}
                onClick={(event) => {
                    setOpen(false);
                    onClick?.(event);
                }}
            />
        </Tooltip>
    );
}

export function AssetCardSelect({ title, selected, onSelect }: {
    title: string;
    selected: boolean;
    onSelect: (selected: boolean) => void;
}) {
    return (
        <Tooltip {...hintProps} title={selected ? "取消选择" : "选择素材"}>
            <input
                type="checkbox"
                title=""
                className="assets-select-check"
                checked={selected}
                aria-label={`选择 ${title}`}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => onSelect(event.target.checked)}
            />
        </Tooltip>
    );
}

export function AssetCardDelete({ title, open, pending, onOpenChange, onConfirm, note }: {
    title: string;
    open: boolean;
    pending: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => Promise<void>;
    note?: string;
}) {
    return (
        <Popover
            open={open}
            onOpenChange={(next) => { if (!pending) onOpenChange(next); }}
            trigger="click"
            placement="top"
            arrow={false}
            classNames={{ root: "asset-delete-confirm-popover" }}
            content={(
                <div className="asset-delete-confirm-content">
                    <p>确定删除「{title}」吗？删除后不可恢复。{note}</p>
                    <div className="asset-delete-confirm-actions">
                        <Button size="sm" disabled={pending} onClick={() => onOpenChange(false)}>取消</Button>
                        <Button size="sm" danger loading={pending} onClick={() => void onConfirm()}>永久删除</Button>
                    </div>
                </div>
            )}
        >
            <AssetCardAction
                className="is-danger"
                aria-label={`永久删除 ${title}`}
                aria-expanded={open}
                hint={open ? null : "永久删除"}
            >
                <Trash2 className="size-4" />
            </AssetCardAction>
        </Popover>
    );
}
