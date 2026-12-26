import { Popover } from "@/components/ui/base/popover";
import { AlertCircle } from "lucide-react";
import { useState } from "react";

import type { StaleEntityVersionNotice } from "@/lib/entity-card";
import { Button } from "@/components/ui/base/buttons";

export function StaleEntityBadge({
    items,
    readOnly,
    onDismiss,
    onRegenerate,
}: {
    items: StaleEntityVersionNotice[];
    readOnly?: boolean;
    onDismiss?: () => void;
    onRegenerate?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const summary = items.map((item) => item.title).join("、");
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            trigger="click"
            placement="bottomRight"
            content={
                <div
                    className="flex max-w-[260px] flex-col gap-2 text-xs"
                    data-canvas-no-zoom="true"
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                >
                    <p className="m-0 leading-relaxed">
                        所引用的主体卡「<strong>{summary}</strong>」已更新，当前画面仍基于旧设定生成。
                    </p>
                    {!readOnly && (onDismiss || onRegenerate) ? (
                        <div className="flex items-center justify-end gap-1.5">
                            {onDismiss ? (
                                <Button
                                    size="sm"
                                    onClick={() => {
                                        onDismiss();
                                        setOpen(false);
                                    }}
                                >
                                    忽略提醒
                                </Button>
                            ) : null}
                            {onRegenerate ? (
                                <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => {
                                        onRegenerate();
                                        setOpen(false);
                                    }}
                                >
                                    按新版重生成
                                </Button>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            }
        >
            <button
                type="button"
                data-stale-entity-badge="true"
                className="pointer-events-auto inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-amber-600/60 bg-amber-700/95 px-2 text-xs font-medium text-white shadow-sm hover:bg-amber-700"
                title={`所引用的主体卡（${summary}）已更新，点击查看操作`}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
            >
                <AlertCircle className="size-3" />
                <span>主体卡已更新</span>
            </button>
        </Popover>
    );
}
