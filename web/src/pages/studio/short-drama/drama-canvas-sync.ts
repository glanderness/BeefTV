import { createCanvasNode, createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { createCanvasLink, type ProjectDetail, type ProjectShot, type ProjectUnit, type ShotRevision } from "@/services/api/projects";
import { createLocalCanvasProject } from "@/services/local-workspace-repository";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function findLinkedCanvasIdForUnit(detail: ProjectDetail, unitId: string): string | undefined {
    const unitLink = detail.canvasUnitLinks.find((link) => link.unitId === unitId);
    if (unitLink?.canvasId) return unitLink.canvasId;
    return detail.canvases[0]?.id;
}

export function buildSeededUnitCanvasNodes(
    unit: ProjectUnit,
    shots: ProjectShot[],
    revisionById: Map<string, ShotRevision>,
): CanvasNodeData[] {
    const nodes: CanvasNodeData[] = [];

    if (unit.sourceText.trim()) {
        const chapterNode = createCanvasNode(CanvasNodeType.Text, { x: 260, y: 240 }, {
            content: unit.sourceText,
            prompt: unit.sourceText,
            status: "success",
            workflowKind: "script",
            workflowTitle: "分集剧本",
            workflowDescription: unit.title,
            chapterId: unit.id,
            chapterTitle: unit.title,
            fontSize: 14,
        });
        chapterNode.title = `剧本 · ${unit.title}`;
        chapterNode.width = 420;
        chapterNode.height = 280;
        nodes.push(chapterNode);
    }

    if (shots.length > 0) {
        const rows = shots
            .slice()
            .sort((a, b) => a.position - b.position)
            .map((shot, index) => {
                const rev = shot.currentRevisionId ? revisionById.get(shot.currentRevisionId) : undefined;
                return createStoryboardRow(index + 1, {
                    id: shot.id,
                    durationSeconds: Math.max(1, Math.round((rev?.durationMs || shot.durationMs || 4000) / 1000)),
                    plotDescription: rev?.plotDescription || shot.description,
                    dialogue: rev?.dialogue || "",
                    shotSize: rev?.shotSize || "",
                    camera: rev?.cameraAngle || "",
                    motion: rev?.cameraMovement || "",
                    performanceBlocking: rev?.action || "",
                    imageGenerationPrompt: rev?.imagePrompt || "",
                    videoMotionPrompt: rev?.videoPrompt || "",
                    negativePrompt: rev?.negativePrompt || "",
                    continuityOut: rev?.continuityNotes || "",
                });
            });

        const scriptNode = createCanvasNode(CanvasNodeType.Script, { x: 980, y: 280 }, {
            status: "idle",
            workflowKind: "storyboard",
            workflowTitle: `${unit.title} · 分镜表`,
            chapterId: unit.id,
            chapterTitle: unit.title,
            storyboard: {
                rows,
                visibleColumns: ["shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"],
                referenceNodeIds: [],
            },
        });
        scriptNode.title = `分镜表 · ${unit.title}`;
        nodes.push(scriptNode);
    }

    return nodes;
}

export async function openOrCreateCanvasForUnit(
    detail: ProjectDetail,
    unit: ProjectUnit | undefined,
    options?: { panel?: "timeline" },
): Promise<string> {
    const targetUnit = unit || detail.units[0];
    if (targetUnit) {
        const linked = detail.canvasUnitLinks.find((link) => link.unitId === targetUnit.id);
        if (linked?.canvasId) {
            return options?.panel === "timeline"
                ? `/canvas/${encodeURIComponent(linked.canvasId)}?panel=timeline`
                : `/canvas/${encodeURIComponent(linked.canvasId)}`;
        }
    }
    if (detail.canvases[0]?.id && !targetUnit) {
        const id = detail.canvases[0].id;
        return options?.panel === "timeline"
            ? `/canvas/${encodeURIComponent(id)}?panel=timeline`
            : `/canvas/${encodeURIComponent(id)}`;
    }

    const unitShots = targetUnit
        ? detail.shots.filter((shot) => shot.unitId === targetUnit.id)
        : detail.shots;
    const revisionById = new Map(detail.shotRevisions.map((rev) => [rev.id, rev]));
    const seededNodes = targetUnit ? buildSeededUnitCanvasNodes(targetUnit, unitShots, revisionById) : [];
    const canvasTitle = targetUnit
        ? `${detail.project.name} · ${targetUnit.title}`
        : `${detail.project.name} · 分镜精修`;

    const { id } = await createLocalCanvasProject(
        canvasTitle,
        detail.project.id,
        seededNodes.length > 0 ? { nodes: seededNodes, connections: [] } : undefined,
    );

    if (targetUnit) {
        await createCanvasLink(detail.project.id, {
            canvasId: id,
            unitId: targetUnit.id,
            role: "storyboard",
        });
    }

    return options?.panel === "timeline"
        ? `/canvas/${encodeURIComponent(id)}?panel=timeline`
        : `/canvas/${encodeURIComponent(id)}`;
}
