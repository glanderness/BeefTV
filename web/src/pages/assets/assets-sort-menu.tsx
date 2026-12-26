import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ArrowDownAZ, ArrowDownUp, ArrowDownWideNarrow, ArrowUpNarrowWide, Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { AssetSortOrder } from "./assets-shared";

const sorts = {
    updated_desc: { label: "时间倒序", icon: ArrowDownWideNarrow },
    updated_asc: { label: "时间正序", icon: ArrowUpNarrowWide },
    name_asc: { label: "名称排序", icon: ArrowDownAZ },
};

type SortMenuProps = {
    sort: AssetSortOrder;
    timeOnly?: boolean;
    onSortChange: (sort: AssetSortOrder) => void;
};

export function AssetsSortMenu({ sort, onSortChange, timeOnly = false }: SortMenuProps) {
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const description = `资产排序，${sorts[sort].label}`;
    const keys: AssetSortOrder[] = ["updated_desc", "updated_asc"];
    if (!timeOnly) keys.push("name_asc");
    const items: MenuProps["items"] = keys.map((key) => {
        const { label, icon: Icon } = sorts[key];
        return {
            key,
            label,
            icon: <Icon />,
            role: "menuitemradio",
            "aria-checked": sort === key,
            extra: sort === key && <Check className="size-4" />,
            onClick: () => onSortChange(key),
        };
    });

    // Cancel pending focus if the user dismisses the menu before it paints.
    useEffect(() => {
        if (!open) return;
        const frame = requestAnimationFrame(() => {
            document.getElementById(menuId)?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [menuId, open]);

    const closeMenu = () => {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
    };

    return (
        <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{
                id: menuId,
                items,
                onClick: ({ domEvent }) => {
                    // Enter would otherwise click the newly refocused trigger and reopen the menu.
                    domEvent.preventDefault();
                    closeMenu();
                },
            }}
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen && document.getElementById(menuId)?.contains(document.activeElement)) closeMenu();
                else setOpen(nextOpen);
            }}
        >
            <button ref={trigger} type="button" className="assets-header-compact-button assets-sort-trigger"
                title={description} aria-label={description} aria-haspopup="menu" aria-controls={open ? menuId : undefined} aria-expanded={open}>
                <ArrowDownUp className="size-4" />
            </button>
        </Dropdown>
    );
}
