import { collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";

export const GROUP_TEMPLATE_FILE_FORMAT = "beeftv-group-template";
export const GROUP_TEMPLATE_FILE_VERSION = 1;
export const GROUP_TEMPLATE_FILE_EXT = ".beeftv-group.json";

export type CanvasGroupTemplate = {
    id: string;
    title: string;
    description?: string;
    tags?: string[];
    nodeCount: number;
    connectionCount: number;
    runnableCount: number;
    createdAt: string;
    updatedAt: string;
    group: CanvasNodeData;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

export type GroupTemplateFileEnvelope = {
    format: typeof GROUP_TEMPLATE_FILE_FORMAT;
    version: typeof GROUP_TEMPLATE_FILE_VERSION;
    exportedAt: string;
    template: CanvasGroupTemplate;
};

function cloneNode(node: CanvasNodeData): CanvasNodeData {
    return JSON.parse(JSON.stringify(node)) as CanvasNodeData;
}

function cloneConnection(conn: CanvasConnection): CanvasConnection {
    return JSON.parse(JSON.stringify(conn)) as CanvasConnection;
}

function makeFreshId(prefix: string): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function stripGeneratedOutputs(node: CanvasNodeData): CanvasNodeData {
    if (
        node.type !== CanvasNodeType.Image &&
        node.type !== CanvasNodeType.Video &&
        node.type !== CanvasNodeType.Audio
    ) {
        return node;
    }
    const meta = node.metadata;
    if (!meta) return node;
    const origin = meta.resultOrigin;
    if (origin === "upload" || origin === "library" || origin === "imported") {
        return node;
    }
    const nextMeta = { ...meta } as Record<string, unknown>;
    delete nextMeta.content;
    delete nextMeta.storageKey;
    delete nextMeta.taskId;
    delete nextMeta.status;
    delete nextMeta.taskStatus;
    delete nextMeta.taskStage;
    delete nextMeta.taskProgress;
    delete nextMeta.taskOutcome;
    delete nextMeta.taskUpdatedAt;
    delete nextMeta.taskCompletedAt;
    delete nextMeta.taskFailureDiagnostics;
    delete nextMeta.error;
    delete nextMeta.errorMessage;
    delete nextMeta.errorDetails;
    delete nextMeta.imageHistory;
    delete nextMeta.videoPreview;
    delete nextMeta.previewContent;
    delete nextMeta.previewStorageKey;
    delete nextMeta.resultOrigin;
    return { ...node, metadata: nextMeta as CanvasNodeData["metadata"] };
}

export function extractGroupTemplateSnapshot(
    groupId: string,
    allNodes: CanvasNodeData[],
    allConnections: CanvasConnection[],
    options: {
        title?: string;
        description?: string;
        tags?: string[];
        clearGeneratedResults?: boolean;
    } = {},
): CanvasGroupTemplate | null {
    const group = allNodes.find((node) => node.id === groupId && node.type === CanvasNodeType.Frame);
    if (!group) return null;
    const children = allNodes.filter((node) => node.parentId === groupId);
    if (children.length === 0) return null;

    const clearGenerated = options.clearGeneratedResults ?? true;
    const title = (options.title ?? group.title ?? "").trim() || "未命名分组模板";
    const originX = group.position.x;
    const originY = group.position.y;

    const normalizedGroup = cloneNode(group);
    normalizedGroup.title = title;
    normalizedGroup.position = { x: 0, y: 0 };
    if (normalizedGroup.metadata?.frame) {
        const expandedWidth = normalizedGroup.metadata.frame.expandedWidth || normalizedGroup.width;
        const expandedHeight = normalizedGroup.metadata.frame.expandedHeight || normalizedGroup.height;
        normalizedGroup.width = expandedWidth;
        normalizedGroup.height = expandedHeight;
        normalizedGroup.metadata = {
            ...normalizedGroup.metadata,
            frame: {
                ...normalizedGroup.metadata.frame,
                collapsed: false,
                expandedWidth,
                expandedHeight,
            },
        };
        delete normalizedGroup.metadata.folder;
    }

    const childIds = new Set(children.map((node) => node.id));
    const normalizedChildren = children.map((child) => {
        const copy = cloneNode(child);
        copy.position = {
            x: Math.round(child.position.x - originX),
            y: Math.round(child.position.y - originY),
        };
        copy.parentId = normalizedGroup.id;
        return clearGenerated ? stripGeneratedOutputs(copy) : copy;
    });

    const internalConnections = allConnections
        .filter((conn) => childIds.has(conn.fromNodeId) && childIds.has(conn.toNodeId))
        .map(cloneConnection);

    const runnableCount = collectRunnableRegionPlan(
        normalizedGroup.id,
        [normalizedGroup, ...normalizedChildren],
        internalConnections,
    ).totalCount;

    const now = new Date().toISOString();
    const tags = Array.from(
        new Set((options.tags || []).map((tag) => tag.trim()).filter(Boolean)),
    ).slice(0, 8);

    return {
        id: makeFreshId("gtpl"),
        title,
        description: (options.description || "").trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
        nodeCount: normalizedChildren.length,
        connectionCount: internalConnections.length,
        runnableCount,
        createdAt: now,
        updatedAt: now,
        group: normalizedGroup,
        nodes: normalizedChildren,
        connections: internalConnections,
    };
}

export function instantiateGroupTemplate(
    template: CanvasGroupTemplate,
    targetCenter: Position,
): {
    groupId: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
} {
    const newGroupId = makeFreshId("group");
    const idMap = new Map<string, string>();
    idMap.set(template.group.id, newGroupId);
    for (const child of template.nodes) {
        idMap.set(child.id, makeFreshId("node"));
    }

    const group = cloneNode(template.group);
    const width = group.metadata?.frame?.expandedWidth || group.width || 760;
    const height = group.metadata?.frame?.expandedHeight || group.height || 480;
    const originX = Math.round(targetCenter.x - width / 2);
    const originY = Math.round(targetCenter.y - height / 2);

    group.id = newGroupId;
    group.title = template.title || group.title || "未命名分组";
    group.width = width;
    group.height = height;
    group.position = { x: originX, y: originY };
    group.metadata = {
        ...group.metadata,
        frame: {
            ...(group.metadata?.frame || {}),
            collapsed: false,
            expandedWidth: width,
            expandedHeight: height,
        },
    };

    const children = template.nodes.map((child) => {
        const copy = cloneNode(child);
        copy.id = idMap.get(child.id) || makeFreshId("node");
        copy.parentId = newGroupId;
        copy.position = {
            x: Math.round(originX + child.position.x),
            y: Math.round(originY + child.position.y),
        };
        return copy;
    });

    const connections: CanvasConnection[] = [];
    for (const conn of template.connections || []) {
        const fromNodeId = idMap.get(conn.fromNodeId);
        const toNodeId = idMap.get(conn.toNodeId);
        if (!fromNodeId || !toNodeId) continue;
        connections.push({
            ...cloneConnection(conn),
            id: makeFreshId("conn"),
            fromNodeId,
            toNodeId,
        });
    }

    return {
        groupId: newGroupId,
        nodes: [group, ...children],
        connections,
    };
}

export function serializeGroupTemplateFile(template: CanvasGroupTemplate): string {
    const envelope: GroupTemplateFileEnvelope = {
        format: GROUP_TEMPLATE_FILE_FORMAT,
        version: GROUP_TEMPLATE_FILE_VERSION,
        exportedAt: new Date().toISOString(),
        template,
    };
    return JSON.stringify(envelope, null, 2);
}

function isValidPosition(pos: unknown): pos is Position {
    if (!pos || typeof pos !== "object") return false;
    const p = pos as Record<string, unknown>;
    return typeof p.x === "number" && Number.isFinite(p.x) && typeof p.y === "number" && Number.isFinite(p.y);
}

export function parseGroupTemplateFile(rawText: string): CanvasGroupTemplate {
    if (rawText.length > 1024 * 1024) {
        throw new Error("模板文件过大（上限 1 MB），请确认导出时已清空成品媒体");
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch {
        throw new Error("模板文件不是有效的 JSON 格式");
    }
    if (!parsed || typeof parsed !== "object") {
        throw new Error("模板文件内容格式不正确");
    }
    const obj = parsed as Record<string, unknown>;
    const candidate = (obj.format === GROUP_TEMPLATE_FILE_FORMAT && obj.template && typeof obj.template === "object"
        ? obj.template
        : obj) as Record<string, unknown>;

    const rawGroup = candidate.group as Record<string, unknown> | undefined;
    if (!rawGroup || typeof rawGroup !== "object" || rawGroup.type !== CanvasNodeType.Frame || typeof rawGroup.id !== "string" || !rawGroup.id.trim()) {
        throw new Error("文件缺少有效的分组定义（仅支持 .beeftv-group.json 分组模板）");
    }
    if (!Array.isArray(candidate.nodes) || candidate.nodes.length === 0) {
        throw new Error("分组模板至少需要包含 1 个节点");
    }
    const validatedNodes: CanvasNodeData[] = [];
    for (const rawNode of candidate.nodes) {
        if (!rawNode || typeof rawNode !== "object") {
            throw new Error("模板包含无效的节点结构");
        }
        const n = rawNode as Record<string, unknown>;
        if (typeof n.id !== "string" || !n.id.trim() || typeof n.type !== "string" || !n.type.trim() || n.type === CanvasNodeType.Frame) {
            throw new Error("模板节点缺少有效 ID 或包含不允许嵌套的分组类型");
        }
        if (!isValidPosition(n.position)) {
            throw new Error("模板节点缺少有效的坐标位置");
        }
        validatedNodes.push(cloneNode(rawNode as CanvasNodeData));
    }
    const rawConns = Array.isArray(candidate.connections) ? candidate.connections : [];
    const validatedConns: CanvasConnection[] = [];
    for (const rawConn of rawConns) {
        if (!rawConn || typeof rawConn !== "object") continue;
        const c = rawConn as Record<string, unknown>;
        if (typeof c.fromNodeId !== "string" || typeof c.toNodeId !== "string") continue;
        validatedConns.push(cloneConnection(rawConn as CanvasConnection));
    }
    const groupCopy = cloneNode(rawGroup as unknown as CanvasNodeData);
    if (!isValidPosition(groupCopy.position)) {
        groupCopy.position = { x: 0, y: 0 };
    }
    const rawTitle = typeof candidate.title === "string" ? candidate.title.trim() : "";
    const rawGroupTitle = typeof groupCopy.title === "string" ? groupCopy.title.trim() : "";
    const title = rawTitle || rawGroupTitle || "导入的分组模板";
    const description = typeof candidate.description === "string" ? candidate.description.trim() || undefined : undefined;
    const tags = Array.isArray(candidate.tags)
        ? candidate.tags.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()).slice(0, 8)
        : undefined;
    const now = new Date().toISOString();
    const runnableCount = typeof candidate.runnableCount === "number" && Number.isFinite(candidate.runnableCount)
        ? candidate.runnableCount
        : collectRunnableRegionPlan(groupCopy.id, [groupCopy, ...validatedNodes], validatedConns).totalCount;
    return {
        id: makeFreshId("gtpl"),
        title,
        description,
        tags: tags && tags.length > 0 ? tags : undefined,
        nodeCount: validatedNodes.length,
        connectionCount: validatedConns.length,
        runnableCount,
        createdAt: now,
        updatedAt: now,
        group: groupCopy,
        nodes: validatedNodes,
        connections: validatedConns,
    };
}

export function downloadGroupTemplateFile(template: CanvasGroupTemplate) {
    const safeName = (template.title || "分组模板").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    const content = serializeGroupTemplateFile(template);
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}${GROUP_TEMPLATE_FILE_EXT}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
