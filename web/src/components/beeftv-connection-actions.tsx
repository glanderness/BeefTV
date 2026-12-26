import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { ArrowUpRight, Ellipsis, RefreshCw, Unplug } from "lucide-react";
import { useLayoutEffect, useId, useRef, useState } from "react";
import type { BeefTVConnectionSummary } from "@/services/api/beeftv-connection";
import { Button } from "@/components/ui/base/buttons";

export function BeefTVConnectionActions({
    connection,
    busy,
    onConnect,
    onCancel,
    onRetry,
    onDisconnect,
    onWallet,
    onRefresh,
    refreshing,
    refreshDisabled,
}: {
    connection: BeefTVConnectionSummary | null;
    busy: boolean;
    onConnect: () => void;
    onCancel: () => void;
    onRetry: () => void;
    onDisconnect: () => void;
    onWallet: () => void;
    onRefresh: () => void;
    refreshing: boolean;
    refreshDisabled: boolean;
}) {
    const state = connection?.state || "disconnected";
    const buttonClass = "h-10 sm:h-8";
    if (state === "connecting") {
        return <Button className={buttonClass} size="sm" loading disabled>正在连接</Button>;
    }
    if (state === "pending") {
        return (
            <>
                <Button className={buttonClass} size="sm" loading={busy} onClick={onCancel}>
                    取消
                </Button>
            </>
        );
    }
    if (state === "connected" || state === "catalog_failed") {
        const actions: MenuProps["items"] = [
            state === "connected" ? { key: "refresh", label: "拉取模型", icon: <RefreshCw size={15} aria-hidden />, disabled: refreshDisabled, onClick: onRefresh } : null,
            state === "connected" ? { key: "wallet", label: "打开 BeefTV 账户", icon: <ArrowUpRight size={16} aria-hidden />, onClick: onWallet } : null,
            state === "connected" ? { type: "divider" } : null,
            { key: "disconnect", label: "断开连接", icon: <Unplug size={15} aria-hidden />, danger: true, onClick: onDisconnect },
        ];
        return (
            <>
                {state === "catalog_failed" && (
                    <Button className={buttonClass} size="sm" variant="primary" loading={busy} onClick={onRetry}>
                        重新连接
                    </Button>
                )}
                <ChannelMenu items={actions} busy={busy || refreshing} />
            </>
        );
    }
    if (state === "expired" || state === "revoked" || state === "rejected" || state === "store_error" || state === "connection_error" || state === "cancelled") {
        return (
            <Button className={buttonClass} size="sm" variant="primary" loading={busy} onClick={onRetry}>
                重新连接
            </Button>
        );
    }
    return (
        <Button className={buttonClass} size="sm" variant="primary" loading={busy} onClick={onConnect}>
            连接 BeefTV
        </Button>
    );
}

function ChannelMenu({ items, busy }: { items: MenuProps["items"]; busy: boolean }) {
    const id = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    useLayoutEffect(() => {
        if (!open) return;
        // Cancel pending focus when Escape closes the menu during its entrance.
        const frame = requestAnimationFrame(() => document.getElementById(id)?.focus());
        const dismiss = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            event.preventDefault();
            cancelAnimationFrame(frame);
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
        };
        document.addEventListener("keydown", dismiss, true);
        return () => {
            cancelAnimationFrame(frame);
            document.removeEventListener("keydown", dismiss, true);
        };
    }, [open, id]);
    return (
        <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            open={open}
            onOpenChange={setOpen}
            disabled={busy}
            menu={{
                id,
                items,
            }}
        >
            <Button
                ref={trigger}
                variant="text"
                aria-label="更多渠道操作"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                loading={busy}
                icon={<Ellipsis size={18} />}
            />
        </Dropdown>
    );
}
