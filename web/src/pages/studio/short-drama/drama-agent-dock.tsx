import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useNavigate } from "react-router";

import { buildCanvasAgentMentionReferences } from "@/lib/canvas/canvas-resource-references";
import { navigateToSettings } from "@/lib/settings-navigation";
import type { AssistantComposerRequest } from "@/pages/canvas/canvas-assistant-director-actions";
import { CanvasAssistantSidebar } from "@/pages/canvas/canvas-assistant-sidebar";
import { useCanvasAssistant } from "@/pages/canvas/use-canvas-assistant";
import { useCanvasAssistantContinuation } from "@/pages/canvas/use-canvas-assistant-continuation";
import { useCanvasAssistantProposal } from "@/pages/canvas/use-canvas-assistant-proposal";
import type { Skill } from "@/services/api/skills";
import {
    openLocalCanvasProjectFromBackend,
    refreshLocalCanvasProjectIfChanged,
} from "@/services/local-workspace-repository";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { ProjectDetail, ProjectUnit } from "@/services/api/projects";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";

const EMPTY_NODES: CanvasNodeData[] = [];
const EMPTY_CONNECTIONS: CanvasConnection[] = [];

type DramaAgentDockProps = {
    open: boolean;
    shellRef: RefObject<HTMLDivElement | null>;
    detail: ProjectDetail | null;
    activeUnit: ProjectUnit | undefined;
    linkedCanvasId: string;
    pendingRequest: AssistantComposerRequest | null;
    onOpenChange: (open: boolean) => void;
    onConsumeRequest: (requestId: number) => void;
    onRefreshProject: () => Promise<void>;
    onBindCanvasId: (canvasId: string) => void;
};

export function DramaAgentDock({
    open,
    shellRef,
    detail,
    activeUnit,
    linkedCanvasId,
    pendingRequest,
    onOpenChange,
    onConsumeRequest,
    onRefreshProject,
    onBindCanvasId,
}: DramaAgentDockProps) {
    const navigate = useNavigate();
    const [addedSkills, setAddedSkills] = useState<Skill[]>([]);
    const localProjects = useCanvasStore((state) => state.projects);
    const [dockable, setDockable] = useState(() => (typeof window !== "undefined" ? window.innerWidth >= 1100 : true));
    useLayoutEffect(() => {
        const el = shellRef.current;
        if (!el) return;
        const update = () => setDockable(el.clientWidth >= 920);
        update();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, [shellRef]);

    const activeCanvas = useMemo(
        () => (linkedCanvasId ? localProjects.find((item) => item.id === linkedCanvasId) ?? null : null),
        [linkedCanvasId, localProjects],
    );
    const nodes = activeCanvas?.nodes ?? EMPTY_NODES;
    const connections = activeCanvas?.connections ?? EMPTY_CONNECTIONS;
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const connectionsRef = useRef(connections);
    connectionsRef.current = connections;
    const references = useMemo(() => buildCanvasAgentMentionReferences(nodes), [nodes]);

    useEffect(() => {
        if (!linkedCanvasId) return;
        if (!activeCanvas || activeCanvas.summaryOnly) {
            void openLocalCanvasProjectFromBackend(linkedCanvasId).catch(() => undefined);
        }
    }, [linkedCanvasId, activeCanvas]);

    const assistant = useCanvasAssistant({
        canvasId: linkedCanvasId,
        alwaysOpen: true,
        onCanvasChanged: async (changedId) => {
            if (changedId) {
                await refreshLocalCanvasProjectIfChanged(changedId).catch(() => undefined);
            }
            await onRefreshProject();
        },
    });

    const prevStreamingRef = useRef(false);
    useEffect(() => {
        if (prevStreamingRef.current && !assistant.streaming) {
            void onRefreshProject();
        }
        prevStreamingRef.current = assistant.streaming;
    }, [assistant.streaming, onRefreshProject]);

    const prevAssistantOpenRef = useRef(assistant.open);
    useEffect(() => {
        if (prevAssistantOpenRef.current !== assistant.open) {
            prevAssistantOpenRef.current = assistant.open;
            if (!assistant.open && open) {
                onOpenChange(false);
            }
        }
    }, [assistant.open, open, onOpenChange]);

    useEffect(() => {
        if (open && !assistant.open) {
            assistant.setOpen(true);
        } else if (!open && assistant.open) {
            assistant.setOpen(false);
        }
    }, [open, assistant]);

    const continuation = useCanvasAssistantContinuation(assistant, Boolean(linkedCanvasId));

    const { runAssistantProposal, assistantProposalFeedback, runningProposalIds } = useCanvasAssistantProposal({
        projectId: linkedCanvasId,
        addedSkills,
        nodesRef,
        connectionsRef,
        handledProposals: assistant.handledProposals,
        markProposalHandled: assistant.markProposalHandled,
        continuationSessionId: assistant.sessionId,
        continuePlan: Boolean(assistant.plan?.items.some((item) => item.status !== "done")),
        onContinuationArmed: continuation.refresh,
        onMandateUpdated: (mandate) => {
            if (mandate !== undefined) assistant.applyActiveMandate(mandate);
            else void assistant.refreshMandate();
        },
    });

    const handleEnsureCanvas = useCallback(async () => {
        if (linkedCanvasId) return linkedCanvasId;
        if (!detail || !activeUnit) return "";
        const canvasUrl = await openOrCreateCanvasForUnit(detail, activeUnit);
        const canvasId = decodeURIComponent(canvasUrl.replace(/^\/canvas\//, "").split(/[?#]/)[0] || "");
        if (canvasId) {
            onBindCanvasId(canvasId);
            await onRefreshProject();
        }
        return canvasId;
    }, [linkedCanvasId, detail, activeUnit, onBindCanvasId, onRefreshProject]);

    if (!open) return null;

    return (
        <CanvasAssistantSidebar
            layout="sidebar"
            assistant={assistant}
            continuation={linkedCanvasId ? continuation : undefined}
            canvasTitle={detail ? `${detail.project.name}${activeUnit ? ` · ${activeUnit.title}` : ""}` : "短剧导演 Agent"}
            dockable={dockable}
            readOnly={false}
            selectedNodeIds={[]}
            references={references}
            nodes={nodes}
            proposalFeedback={assistantProposalFeedback}
            runningProposalIds={runningProposalIds}
            pendingComposerRequest={pendingRequest}
            onConsumeComposerRequest={onConsumeRequest}
            onEnsureCanvas={handleEnsureCanvas}
            onSkillsLoaded={setAddedSkills}
            onLocateNodes={() => {
                if (linkedCanvasId) {
                    navigate(`/canvas/${encodeURIComponent(linkedCanvasId)}`);
                }
            }}
            onOpenInCanvas={
                linkedCanvasId
                    ? () => navigate(`/canvas/${encodeURIComponent(linkedCanvasId)}`, { state: { openAssistant: true } })
                    : undefined
            }
            onRunProposal={runAssistantProposal}
            onOpenModelSettings={() => navigateToSettings({ section: "models" })}
        />
    );
}
