import { Box, Play, Sparkles, UserPlus } from "lucide-react";

type DirectorV2EmptyGuideProps = {
    onLoadSampleScene: () => void;
    onAddFirstActor: () => void;
    onOpenPropGenerator: () => void;
    onDismiss: () => void;
};

/**
 * Non-blocking cold-start card shown on a brand-new empty 3D Director Stage so newcomers
 * immediately understand how to start (load a working 2-shot demo, add an actor, or drop in a 3D prop).
 */
export function DirectorV2EmptyGuide({
    onLoadSampleScene,
    onAddFirstActor,
    onOpenPropGenerator,
    onDismiss,
}: DirectorV2EmptyGuideProps) {
    return (
        <div
            data-testid="director-v2-empty-guide"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-none absolute inset-0 z-[3] flex items-center justify-center p-4"
        >
            <div className="director-glass-panel director-popover-enter pointer-events-auto flex w-[min(440px,100%)] flex-col gap-3 rounded-2xl p-4 text-[12px]">
                <div className="flex flex-col gap-1">
                    <div className="inline-flex items-center gap-1.5 text-[14px] font-semibold">
                        <Sparkles className="size-4" />
                        <span>3 步搭好你的 3D 分镜</span>
                    </div>
                    <p className="text-[12px] leading-relaxed" style={{ color: "var(--director-hud-muted)" }}>
                        摆好角色、道具与机位后免费导出白模视频，再交给视频模型出电影成片。
                    </p>
                </div>

                <div className="flex flex-col gap-2">
                    <button
                        type="button"
                        onClick={onLoadSampleScene}
                        className="director-btn-spring flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left"
                        style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                    >
                        <div className="flex flex-col gap-0.5">
                            <span className="text-[13px] font-semibold">一键载入示例场：街头双人对峙（2 镜）</span>
                            <span className="text-[11px] opacity-80">自动摆好场景、双角色与双机位，可直接点播放体验</span>
                        </div>
                        <Play className="size-4 shrink-0" />
                    </button>

                    <div className="grid grid-cols-2 gap-2">
                        <button
                            type="button"
                            onClick={onAddFirstActor}
                            className="director-btn-spring flex items-center gap-2 rounded-xl border px-3 py-2 text-left"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            <UserPlus className="size-4 shrink-0" />
                            <div className="flex min-w-0 flex-col">
                                <span className="text-[12px] font-medium">添加第一个角色</span>
                                <span className="truncate text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                                    可直接拖拽站位
                                </span>
                            </div>
                        </button>

                        <button
                            type="button"
                            onClick={onOpenPropGenerator}
                            className="director-btn-spring flex items-center gap-2 rounded-xl border px-3 py-2 text-left"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            <Box className="size-4 shrink-0" />
                            <div className="flex min-w-0 flex-col">
                                <span className="text-[12px] font-medium">生成 3D 道具</span>
                                <span className="truncate text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                                    商品/机车环拍锁形
                                </span>
                            </div>
                        </button>
                    </div>
                </div>

                <div className="flex items-center justify-between pt-0.5 text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                    <span>切到「俯视 / 环绕」可直接拖动相机调构图</span>
                    <button
                        type="button"
                        onClick={onDismiss}
                        className="underline hover:opacity-80"
                    >
                        从空场开始
                    </button>
                </div>
            </div>
        </div>
    );
}
