import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { Blocks, Check, Keyboard } from "lucide-react";
import { l } from "@/i18n";
import { Component, useRef, useState, type ReactNode } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import type { PluginTimelineContext } from "@/lib/plugins/plugin-types";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { useFeedback } from "@/components/ui/product/feedback";

class TimelinePluginSlotBoundary extends Component<
    { pluginId: string; children: ReactNode },
    { failed: boolean }
> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch(error: Error) {
        console.warn(`[timeline-plugin-slot] Plugin "${this.props.pluginId}" failed to render:`, error);
    }
    render() {
        return this.state.failed ? null : this.props.children;
    }
}

function TimelinePluginRenderItem({
    renderFn,
    context,
}: {
    renderFn: (ctx: PluginTimelineContext) => ReactNode;
    context: PluginTimelineContext;
}) {
    return <>{renderFn(context)}</>;
}

const TIMELINE_SHORTCUT_ITEMS: ReadonlyArray<{ keys: string; zh: string; en: string }> = [
    { keys: "Space", zh: "播放 / 暂停预览", en: "Play / pause preview" },
    { keys: "Q", zh: "向左裁剪（裁掉播放头左侧）", en: "Ripple trim start to playhead" },
    { keys: "W", zh: "向右裁剪（裁掉播放头右侧）", en: "Ripple trim end to playhead" },
    { keys: "Ctrl / ⌘ + B", zh: "在播放头处分割片段", en: "Split clip at playhead" },
    { keys: "← / →", zh: "后退 / 前进一帧，按住 Shift 跳转 1 秒", en: "Step 1 frame (Shift for 1s)" },
    { keys: "Ctrl / ⌘ + Wheel", zh: "以指针为中心缩放时间轴", en: "Zoom timeline at cursor" },
    { keys: "Delete / Backspace", zh: "删除当前选中片段", en: "Delete selected clip(s)" },
    { keys: "Ctrl / ⌘ + Z", zh: "撤销（加 Shift 重做）", en: "Undo (Shift to redo)" },
    { keys: "Shift / ⌘ Click · Marquee", zh: "多选片段并一起拖动或批量删除", en: "Multi-select clips to move or delete" },
];

export function CanvasTimelineHeaderActions({
    context,
    exporting,
    showShortcuts,
    onShowShortcuts,
    onMenuOpenChange,
}: {
    context: PluginTimelineContext;
    exporting: boolean;
    showShortcuts: boolean;
    onShowShortcuts: (shown: boolean) => void;
    onMenuOpenChange?: (shown: boolean) => void;
}) {
    const { message } = useFeedback();
    const trigger = useRef<HTMLButtonElement>(null);
    const pluginActions = usePluginSlot("timeline.toolbar");
    const pluginExports = usePluginSlot("timeline.export");
    const [pluginBusy, setPluginBusy] = useState(false);

    const busy = exporting || pluginBusy;
    const actions: NonNullable<MenuProps["items"]> = [];
    const customControls: ReactNode[] = [];
    for (const { payload, entryId, pluginId } of pluginActions) {
        if (payload.render) {
            customControls.push(
                <TimelinePluginSlotBoundary key={entryId} pluginId={pluginId}>
                    <TimelinePluginRenderItem renderFn={payload.render} context={context} />
                </TimelinePluginSlotBoundary>,
            );
            continue;
        }
        try {
            const active = payload.active?.(context);
            actions.push({
                key: `action:${entryId}`,
                title: payload.title,
                disabled: busy || payload.disabled?.(context),
                icon: payload.icon ?? <Blocks className="size-3.5" />,
                label: (
                    <span className="flex items-center gap-2" data-timeline-plugin-action={`${pluginId}:${payload.id}`}>
                        {payload.label}{active && <Check aria-label={l("已启用", "Enabled")} size={14} />}
                    </span>
                ),
                onClick: () => {
                    setPluginBusy(true);
                    void Promise.resolve()
                        .then(() => payload.onClick?.(context))
                        .catch(error => message.error(error instanceof Error ? error.message : l(`插件「${payload.label}」执行失败`, `Plugin "${payload.label}" failed`)))
                        .finally(() => setPluginBusy(false));
                },
            });
        } catch (err) {
            console.warn(`[timeline.toolbar] Plugin "${pluginId}" predicate threw:`, err);
        }
    }
    const menuItems: NonNullable<MenuProps["items"]> = [
        ...pluginExports.map((entry) => {
            const payload = entry.payload;
            let disabled = exporting || pluginBusy;
            try {
                if (!disabled && typeof payload.disabled === "function") {
                    disabled = Boolean(payload.disabled(context));
                }
            } catch (err) {
                console.warn(`[timeline.export] Plugin "${entry.pluginId}" disabled predicate threw:`, err);
                disabled = true;
            }
            return {
                key: `plugin:${entry.entryId}`,
                icon: payload.icon ?? <Blocks className="size-3.5" />,
                disabled,
                label: (
                    <div className="flex flex-col py-0.5">
                        <span>{payload.label}</span>
                        {payload.description ? <span className="text-xs text-[var(--user-ink-muted)]">{payload.description}</span> : null}
                    </div>
                ),
                onClick: () => {
                    setPluginBusy(true);
                    void Promise.resolve()
                        .then(() => payload.onExport(context))
                        .catch((error) => {
                            message.error(error instanceof Error ? error.message : l(`导出「${payload.label}」失败`, `Export "${payload.label}" failed`));
                        })
                        .finally(() => setPluginBusy(false));
                },
            };
        }),
        ...actions,
    ];

    return (
        <div className="timeline-header-actions">
            <button type="button" ref={trigger} className="timeline-output-trigger" aria-label={l("快捷键", "Shortcuts")}
                title={l("查看剪辑快捷键", "Timeline shortcuts")} aria-haspopup="dialog" onClick={() => onShowShortcuts(true)}>
                <Keyboard size={15} /><span>{l("快捷键", "Shortcuts")}</span>
            </button>
            {(menuItems.length > 0 || customControls.length > 0) && (
                <Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "timeline-export-popup" }} onOpenChange={onMenuOpenChange}
                    align={{ overflow: { shiftX: true, adjustY: true } }}
                    popupRender={customControls.length ? menu => (
                        <div className="flex max-h-[70dvh] flex-col gap-1 overflow-auto">
                            {menuItems.length > 0 && menu}
                            {customControls}
                        </div>
                    ) : undefined}
                    menu={{ items: menuItems, style: { maxWidth: "calc(100vw - 32px)", maxHeight: "70dvh", overflowY: "auto", whiteSpace: "normal" } }}>
                    <button type="button" className="timeline-output-trigger" disabled={busy} title={l("剪辑扩展", "Extensions")}
                        aria-label={l("剪辑扩展", "Extensions")} aria-haspopup="menu" data-timeline-export-menu="true">
                        <Blocks size={15} /><span>{l("扩展", "Extensions")}</span>
                    </button>
                </Dropdown>
            )}
            <AppModal title={l("剪辑快捷键", "Timeline Shortcuts")} open={showShortcuts} onCancel={() => onShowShortcuts(false)}
                footer={null} width={460} scrollBody afterClose={() => trigger.current?.focus()}>
                <dl className="flex flex-col gap-3 text-sm">
                    {TIMELINE_SHORTCUT_ITEMS.map(({ keys, zh, en }) => (
                        <div key={keys} className="flex items-center justify-between gap-3">
                            <dt>{l(zh, en)}</dt>
                            <dd className="shrink-0"><kbd className="rounded border border-current/20 px-1.5 py-0.5 text-xs">{keys}</kbd></dd>
                        </div>
                    ))}
                </dl>
            </AppModal>
        </div>
    );
}
