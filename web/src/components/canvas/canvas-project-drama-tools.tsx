import { useEffect, useMemo, useState } from "react";
import { Clapperboard, FileText, ShieldCheck, UsersRound } from "lucide-react";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { getProjectUnit, type ProjectDetail, type ProjectUnit } from "@/services/api/projects";
import type { CanvasNodeData } from "@/types/canvas";
import { DramaCastStrip } from "@/pages/studio/short-drama/drama-cast-strip";
import { DramaDeliveryDrawer, isDeliveredCanvasVideoNode } from "@/pages/studio/short-drama/drama-delivery-drawer";
import {
    buildDramaAgentActionPrompt,
    detectScriptPitfalls,
    diagnoseOpeningHook,
    findStaleShots,
} from "@/pages/studio/short-drama/drama-diagnostics";
import { DramaScriptDrawer } from "@/pages/studio/short-drama/drama-script-drawer";

type CanvasProjectDramaToolsProps = {
    canvasId?: string;
    detail: ProjectDetail;
    canvasNodes?: readonly CanvasNodeData[];
    onOpenTimeline?: () => void;
    onRequestAssistantDraft?: (text: string, nodeIds?: string[], options?: { autoSend?: boolean }) => void;
    onRefreshProject?: () => Promise<void> | void;
};

/** 在原生画布左侧项目栏直接嵌入剧本诊断、角色定妆锁与过审交付入口，消除跨页割裂。 */
export function CanvasProjectDramaTools({
    canvasId,
    detail,
    canvasNodes,
    onOpenTimeline,
    onRequestAssistantDraft,
    onRefreshProject,
}: CanvasProjectDramaToolsProps) {
    const [scriptOpen, setScriptOpen] = useState(false);
    const [castOpen, setCastOpen] = useState(false);
    const [deliveryOpen, setDeliveryOpen] = useState(false);
    const [selectedUnitId, setSelectedUnitId] = useState("");
    const [hydratedUnits, setHydratedUnits] = useState<Record<string, ProjectUnit>>({});

    const orderedUnits = useMemo(
        () => detail.units.slice().sort((left, right) => left.position - right.position),
        [detail.units],
    );

    const linkedUnitId = useMemo(() => {
        if (canvasId) {
            const linked = detail.canvasUnitLinks.find((item) => item.canvasId === canvasId);
            if (linked?.unitId) return linked.unitId;
        }
        return orderedUnits[0]?.id || "";
    }, [canvasId, detail.canvasUnitLinks, orderedUnits]);

    const resolvedUnitId = useMemo(() => {
        if (selectedUnitId && orderedUnits.some((item) => item.id === selectedUnitId)) return selectedUnitId;
        return linkedUnitId;
    }, [linkedUnitId, orderedUnits, selectedUnitId]);

    const hydratedDetail = useMemo<ProjectDetail>(
        () => ({
            ...detail,
            units: detail.units.map((unit) => {
                const cached = hydratedUnits[unit.id];
                const matchesLatest = Boolean(
                    cached &&
                    cached.updatedAt === unit.updatedAt &&
                    cached.wordCount === unit.wordCount &&
                    cached.status === unit.status &&
                    cached.title === unit.title,
                );
                return matchesLatest ? cached : unit;
            }),
        }),
        [detail, hydratedUnits],
    );

    const activeUnit = useMemo(
        () => hydratedDetail.units.find((unit) => unit.id === resolvedUnitId) || hydratedDetail.units[0],
        [hydratedDetail.units, resolvedUnitId],
    );

    useEffect(() => {
        if (!activeUnit || activeUnit.wordCount <= 0) return;
        const cached = hydratedUnits[activeUnit.id];
        const cachedFresh = Boolean(
            cached &&
            cached.sourceText &&
            cached.updatedAt === activeUnit.updatedAt &&
            cached.wordCount === activeUnit.wordCount &&
            cached.status === activeUnit.status &&
            cached.title === activeUnit.title,
        );
        if (activeUnit.sourceText || cachedFresh) return;
        let cancelled = false;
        void getProjectUnit(detail.project.id, activeUnit.id)
            .then(({ unit }) => {
                if (cancelled) return;
                setHydratedUnits((prev) => ({ ...prev, [unit.id]: unit }));
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [activeUnit, detail.project.id, hydratedUnits]);

    const handleRefresh = async () => {
        setHydratedUnits({});
        await onRefreshProject?.();
    };

    const characters = useMemo(
        () => hydratedDetail.assets.filter((item) => item.category === "character" || Boolean(item.character)),
        [hydratedDetail.assets],
    );
    const staleReport = useMemo(() => findStaleShots(hydratedDetail), [hydratedDetail]);
    const scriptText = activeUnit?.sourceText || "";
    const hookDiag = useMemo(() => diagnoseOpeningHook(scriptText), [scriptText]);
    const pitfallCount = useMemo(() => detectScriptPitfalls(scriptText).length, [scriptText]);
    const hasScript = Boolean(scriptText.trim() || (activeUnit?.wordCount ?? 0) > 0);
    const scriptWarn = hasScript && (!hookDiag.passed || pitfallCount > 0);
    const castWarn = staleReport.affectedShotIds.length > 0;
    const isCurrentCanvasUnit = !linkedUnitId || !activeUnit || activeUnit.id === linkedUnitId;
    const hasDeliveredCanvasVideo = useMemo(
        () => Boolean(isCurrentCanvasUnit && canvasNodes?.some(isDeliveredCanvasVideoNode)),
        [canvasNodes, isCurrentCanvasUnit],
    );

    return (
        <section className="canvas-project-sidebar-drama shrink-0 border-b border-border/70 p-2" aria-label="导演工具">
            <div className="mb-1.5 flex h-5 items-center justify-between px-1 text-[var(--fs-label)] font-medium text-foreground/48">
                <span className="flex items-center gap-1.5">
                    <Clapperboard className="size-3.5" />
                    导演工具
                </span>
            </div>

            <div className="flex flex-col gap-1">
                <button
                    type="button"
                    onClick={() => {
                        setScriptOpen(true);
                        void onRefreshProject?.();
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-foreground/78 hover:bg-surface-hover"
                >
                    <FileText className="size-3.5 shrink-0 text-foreground/45" />
                    <span className="flex-1 truncate text-left">剧本诊断</span>
                    {scriptWarn ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="开场或文案存在优化建议" /> : null}
                    <span className="rounded bg-foreground/[.06] px-1.5 py-0.5 text-[var(--fs-label)] tabular-nums text-foreground/52">
                        {hasScript ? `${hookDiag.score}分` : "待写"}
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setCastOpen(true);
                        void onRefreshProject?.();
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-foreground/78 hover:bg-surface-hover"
                >
                    <UsersRound className="size-3.5 shrink-0 text-foreground/45" />
                    <span className="flex-1 truncate text-left">角色定妆</span>
                    {castWarn ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title="有镜头引用了旧版定妆" /> : null}
                    <span className="rounded bg-foreground/[.06] px-1.5 py-0.5 text-[var(--fs-label)] tabular-nums text-foreground/52">
                        {characters.length}角
                    </span>
                </button>

                <button
                    type="button"
                    onClick={() => {
                        setDeliveryOpen(true);
                        void onRefreshProject?.();
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-foreground/78 hover:bg-surface-hover"
                >
                    <ShieldCheck className="size-3.5 shrink-0 text-foreground/45" />
                    <span className="flex-1 truncate text-left">过审交付</span>
                    <span className="rounded bg-foreground/[.06] px-1.5 py-0.5 text-[var(--fs-label)] tabular-nums text-foreground/52">
                        {activeUnit?.status === "completed" ? "已交" : hasDeliveredCanvasVideo ? "已成片" : "待交付"}
                    </span>
                </button>
            </div>

            <DramaScriptDrawer
                open={scriptOpen}
                onClose={() => setScriptOpen(false)}
                detail={hydratedDetail}
                activeUnit={activeUnit}
                onSelectUnit={setSelectedUnitId}
                onRefresh={handleRefresh}
                onAskAgentPrepareBoard={
                    onRequestAssistantDraft
                        ? () =>
                              onRequestAssistantDraft(
                                  buildDramaAgentActionPrompt({
                                      kind: "script_to_canvas_board",
                                      projectId: hydratedDetail.project.id,
                                      projectName: hydratedDetail.project.name,
                                      unitId: activeUnit?.id,
                                      unitTitle: activeUnit?.title,
                                      canvasId,
                                  }),
                                  undefined,
                                  { autoSend: true },
                              )
                        : undefined
                }
            />

            <AppDrawer
                open={castOpen}
                onClose={() => setCastOpen(false)}
                title="角色定妆与音色锁定"
                size={600}
            >
                <div className="sds-drawer-stack sds-drawer-scope">
                    <DramaCastStrip
                        detail={hydratedDetail}
                        activeUnit={activeUnit}
                        staleReport={staleReport}
                        onRefresh={handleRefresh}
                        onOpenScriptDrawer={() => {
                            setCastOpen(false);
                            setScriptOpen(true);
                        }}
                        onAskAgentTurnaround={(characterName, wardrobeAnchor) => {
                            setCastOpen(false);
                            onRequestAssistantDraft?.(
                                buildDramaAgentActionPrompt({
                                    kind: "character_turnaround",
                                    projectId: hydratedDetail.project.id,
                                    projectName: hydratedDetail.project.name,
                                    unitId: activeUnit?.id,
                                    canvasId,
                                    characterName,
                                    wardrobeAnchor,
                                }),
                                undefined,
                                { autoSend: true },
                            );
                        }}
                    />
                </div>
            </AppDrawer>

            <DramaDeliveryDrawer
                open={deliveryOpen}
                onClose={() => setDeliveryOpen(false)}
                detail={hydratedDetail}
                activeUnit={activeUnit}
                canvasNodes={isCurrentCanvasUnit ? canvasNodes : undefined}
                onRefresh={handleRefresh}
                onOpenTimeline={onOpenTimeline}
                onAskAgentPrecheck={() =>
                    onRequestAssistantDraft?.(
                        buildDramaAgentActionPrompt({
                            kind: "delivery_precheck",
                            projectId: hydratedDetail.project.id,
                            projectName: hydratedDetail.project.name,
                            unitId: activeUnit?.id,
                            unitTitle: activeUnit?.title,
                            canvasId,
                        }),
                        undefined,
                        { autoSend: true },
                    )
                }
                onAskAgentDeliver={
                    onRequestAssistantDraft
                        ? () =>
                              onRequestAssistantDraft(
                                  buildDramaAgentActionPrompt({
                                      kind: "auto_deliver_episode",
                                      projectId: hydratedDetail.project.id,
                                      projectName: hydratedDetail.project.name,
                                      unitId: activeUnit?.id,
                                      unitTitle: activeUnit?.title,
                                      canvasId,
                                  }),
                                  undefined,
                                  { autoSend: true },
                              )
                        : undefined
                }
            />
        </section>
    );
}
