import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ArrowDownAZ, ArrowDownUp, ArrowDownWideNarrow, ArrowUpNarrowWide, Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useI18n } from "@/i18n";
import type { AssetSortOrder } from "./assets-shared";

const sortIcons = {
    updated_desc: ArrowDownWideNarrow,
    updated_asc: ArrowUpNarrowWide,
    name_asc: ArrowDownAZ,
};

type SortMenuProps = {
    sort: AssetSortOrder;
    timeOnly?: boolean;
    onSortChange: (sort: AssetSortOrder) => void;
};

export function AssetsSortMenu({ sort, onSortChange, timeOnly = false }: SortMenuProps) {
    const { l } = useI18n();
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const sortLabels: Record<AssetSortOrder, string> = {
        updated_desc: l("时间倒序", "Newest first"),
        updated_asc: l("时间正序", "Oldest first"),
        name_asc: l("名称排序", "Name A–Z"),
    };
    const description = l(`资产排序，${sortLabels[sort]}`, `Sort assets, ${sortLabels[sort]}`);
    const keys: AssetSortOrder[] = ["updated_desc", "updated_asc"];
    if (!timeOnly) keys.push("name_asc");
    const items: MenuProps["items"] = keys.map((key) => {
        const label = sortLabels[key];
        const Icon = sortIcons[key];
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
