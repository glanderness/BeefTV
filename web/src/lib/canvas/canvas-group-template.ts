import { findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { collectRunnableRegionPlan } from "@/lib/canvas/canvas-region-runner";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type Position } from "@/types/canvas";

/** Floating Frame header pills render above `frame.y` (46px scaled by inverse zoom, ~115px at 0.4x fit-view). */
export const GROUP_TEMPLATE_HEADER_HEADROOM = 128;

export const GROUP_TEMPLATE_FILE_FORMAT = "beeftv-group-template";
export const GROUP_TEMPLATE_FILE_VERSION = 1;
export const GROUP_TEMPLATE_FILE_EXT = ".beeftv-group.json";

export type CanvasGroupTemplateSlot = {
    slotId: string;
    title: string;
    nodeType: CanvasNodeType;
    slotKind?: "entity";
    entityCategory?: "character" | "environment" | "prop";
    roleHint?: string;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
};

export type CanvasGroupTemplate = {
    id: string;
    builtIn?: boolean;
    title: string;
    description?: string;
    tags?: string[];
    nodeCount: number;
    connectionCount: number;
    runnableCount: number;
    inputSlotCount?: number;
    inputSlots?: CanvasGroupTemplateSlot[];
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

function resolveTemplateSlotNodeTypeName(nodeType: string): CanvasNodeType | null {
    switch (nodeType) {
        case CanvasNodeType.Image:
        case CanvasNodeType.Drawing:
        case CanvasNodeType.ColorGrade:
        case "character":
            return CanvasNodeType.Image;
        case CanvasNodeType.Video:
            return CanvasNodeType.Video;
        case CanvasNodeType.Audio:
            return CanvasNodeType.Audio;
        case CanvasNodeType.Text:
        case CanvasNodeType.Script:
        case "prompt":
            return CanvasNodeType.Text;
        default:
            return null;
    }
}

function resolveTemplateSlotNodeType(srcNode: CanvasNodeData): CanvasNodeType | null {
    if (srcNode.type === CanvasNodeType.MediaConversion) {
        const outputKind = (srcNode.metadata?.mediaConversion?.outputKind || "").toLowerCase();
        if (outputKind === "video") return CanvasNodeType.Video;
        if (outputKind === "audio") return CanvasNodeType.Audio;
        return CanvasNodeType.Image;
    }
    return resolveTemplateSlotNodeTypeName(srcNode.type);
}

function inferTemplateSlotRoleHint(nodeType: CanvasNodeType, title: string): string {
    const low = title.trim().toLowerCase();
    if (low.includes("主角") || low.includes("角色") || low.includes("人物")) return "替换主角图";
    if (low.includes("场景") || low.includes("背景") || low.includes("环境")) return "替换场景图";
    if (low.includes("产品") || low.includes("商品") || low.includes("品牌")) return "替换商品/产品图";
    if (low.includes("原片") || low.includes("参考视频")) return "替换参考视频";
    if (nodeType === CanvasNodeType.Video) return "替换参考视频";
    if (nodeType === CanvasNodeType.Audio) return "替换参考音频";
    if (nodeType === CanvasNodeType.Text) return "替换参考文本";
    return "替换参考图";
}

function defaultSlotNodeSize(nodeType: CanvasNodeType): { width: number; height: number } {
    switch (nodeType) {
        case CanvasNodeType.Video:
            return { width: 320, height: 220 };
        case CanvasNodeType.Audio:
            return { width: 280, height: 120 };
        case CanvasNodeType.Text:
            return { width: 260, height: 160 };
        default:
            return { width: 240, height: 240 };
    }
}

function inferTemplateSlotEntityHint(category?: string): string {
    if (category === "environment") return "替换场景卡";
    if (category === "prop") return "替换道具卡";
    return "替换角色卡";
}

function resolveTemplateSlotSpec(srcNode: CanvasNodeData): {
    nodeType: CanvasNodeType | null;
    slotKind?: "entity";
    entityCategory?: "character" | "environment" | "prop";
} {
    if (srcNode.metadata?.workflowKind === "character" && srcNode.metadata?.characterAssetId) {
        const rawCat = String(srcNode.metadata.entityCategory || "").trim().toLowerCase();
        const entityCategory: "character" | "environment" | "prop" =
            rawCat === "environment" ? "environment" : rawCat === "prop" ? "prop" : "character";
        return { nodeType: CanvasNodeType.Text, slotKind: "entity", entityCategory };
    }
    return { nodeType: resolveTemplateSlotNodeType(srcNode) };
}

function remapTemplateNodeReferences(node: CanvasNodeData, idMap: Map<string, string>, dropUnmapped: boolean) {
    if (!node.metadata || idMap.size === 0) return;
    const meta = node.metadata as Record<string, unknown>;
    const rewriteMentions = (text: string): string =>
        text.replace(/@\[(node):([^\]]+)\]|@\[(node-[^:\]]+)\]/g, (full, _kind, idA, idB) => {
            const oldId = String(idA || idB || "").trim();
            const newId = idMap.get(oldId);
            return newId ? `@[node:${newId}]` : full;
        });
    if (typeof meta.prompt === "string" && meta.prompt.includes("@[")) {
        meta.prompt = rewriteMentions(meta.prompt);
    }
    if (typeof meta.composerContent === "string" && meta.composerContent.includes("@[")) {
        meta.composerContent = rewriteMentions(meta.composerContent);
    }
    for (const field of ["videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId", "generatedFromNodeId"]) {
        const oldVal = meta[field];
        if (typeof oldVal === "string" && oldVal.trim()) {
            const mapped = idMap.get(oldVal.trim());
            if (mapped) meta[field] = mapped;
        }
    }
    if (Array.isArray(meta.videoReferenceOrder)) {
        const nextOrder = meta.videoReferenceOrder
            .map((id) => {
                if (typeof id !== "string") return undefined;
                const trimmed = id.trim();
                const mapped = idMap.get(trimmed);
                if (mapped) return mapped;
                return !dropUnmapped && trimmed ? trimmed : undefined;
            })
            .filter((id): id is string => Boolean(id));
        if (nextOrder.length > 0) meta.videoReferenceOrder = nextOrder;
        else delete meta.videoReferenceOrder;
    }
}

function collectExternalInputSlots(
    allNodes: CanvasNodeData[],
    allConnections: CanvasConnection[],
    childIds: Set<string>,
    groupX: number,
    groupY: number,
): { inputSlots: CanvasGroupTemplateSlot[]; boundaryConnections: CanvasConnection[]; slotIdByOld: Map<string, string> } {
    const nodeById = new Map(allNodes.map((node) => [node.id, node]));
    const slotIdByOld = new Map<string, string>();
    const inputSlots: CanvasGroupTemplateSlot[] = [];
    const boundaryConnections: CanvasConnection[] = [];
    let nextY = 0;

    for (const conn of allConnections) {
        if (!childIds.has(conn.toNodeId) || childIds.has(conn.fromNodeId)) continue;
        const srcNode = nodeById.get(conn.fromNodeId);
        if (!srcNode) continue;
        const spec = resolveTemplateSlotSpec(srcNode);
        if (!spec.nodeType) continue;

        let slotId = slotIdByOld.get(conn.fromNodeId);
        if (!slotId) {
            slotId = `slot_${inputSlots.length + 1}`;
            slotIdByOld.set(conn.fromNodeId, slotId);
            const title = (srcNode.title || "").trim() || `参考素材 ${inputSlots.length + 1}`;
            const defaults = defaultSlotNodeSize(spec.nodeType);
            const width = Math.round(srcNode.width > 0 ? srcNode.width : defaults.width);
            const height = Math.round(srcNode.height > 0 ? srcNode.height : defaults.height);
            const offsetX = Math.round(-(width + 96));
            let offsetY = Math.round(nextY);
            if (srcNode.position.x < groupX && Math.abs(srcNode.position.y - groupY) < 1200) {
                const candidateY = Math.round(srcNode.position.y - groupY);
                if (candidateY >= nextY) {
                    offsetY = candidateY;
                }
            }
            nextY = offsetY + height + 40;
            inputSlots.push({
                slotId,
                title,
                nodeType: spec.nodeType,
                ...(spec.slotKind ? { slotKind: spec.slotKind, entityCategory: spec.entityCategory } : {}),
                roleHint: spec.slotKind === "entity"
                    ? inferTemplateSlotEntityHint(spec.entityCategory)
                    : inferTemplateSlotRoleHint(spec.nodeType, title),
                offsetX,
                offsetY,
                width,
                height,
            });
        }
        boundaryConnections.push({
            ...cloneConnection(conn),
            fromNodeId: slotId,
        });
    }
    return { inputSlots, boundaryConnections, slotIdByOld };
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
    delete nextMeta.generationSubmissionState;
    delete nextMeta.generationErrorCode;
    delete nextMeta.boundEntityVersions;
    delete nextMeta.videoDraftTaskId;
    delete nextMeta.providerAsset;
    delete nextMeta.externalAssetReferences;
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
    const { inputSlots, boundaryConnections, slotIdByOld } = collectExternalInputSlots(
        allNodes,
        allConnections,
        childIds,
        originX,
        originY,
    );
    if (slotIdByOld.size > 0) {
        for (const child of normalizedChildren) {
            remapTemplateNodeReferences(child, slotIdByOld, false);
        }
    }
    const connections = [...internalConnections, ...boundaryConnections];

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
        connectionCount: connections.length,
        runnableCount,
        inputSlotCount: inputSlots.length,
        inputSlots: inputSlots.length > 0 ? inputSlots : undefined,
        createdAt: now,
        updatedAt: now,
        group: normalizedGroup,
        nodes: normalizedChildren,
        connections,
    };
}

export function instantiateGroupTemplate(
    template: CanvasGroupTemplate,
    targetCenter: Position,
): {
    groupId: string;
    nodes: CanvasNodeData[];
    slotNodeIds: string[];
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

    const slotNodes: CanvasNodeData[] = [];
    const slotNodeIds: string[] = [];
    for (const slot of template.inputSlots || []) {
        if (!slot.slotId) continue;
        const nodeType = slot.slotKind === "entity"
            ? CanvasNodeType.Text
            : (resolveTemplateSlotNodeTypeName(slot.nodeType) ?? CanvasNodeType.Image);
        const newSlotId = makeFreshId("node");
        idMap.set(slot.slotId, newSlotId);
        slotNodeIds.push(newSlotId);
        const trimmedTitle = (slot.title || "").trim();
        const title = trimmedTitle.startsWith("[待替换]") ? trimmedTitle : `[待替换] ${trimmedTitle || "参考素材"}`;
        const defaults = defaultSlotNodeSize(nodeType);
        slotNodes.push({
            id: newSlotId,
            type: nodeType,
            title,
            position: {
                x: Math.round(originX + (Number.isFinite(slot.offsetX) ? slot.offsetX : -(defaults.width + 96))),
                y: Math.round(originY + (Number.isFinite(slot.offsetY) ? slot.offsetY : 0)),
            },
            width: Number.isFinite(slot.width) && slot.width > 0 ? slot.width : defaults.width,
            height: Number.isFinite(slot.height) && slot.height > 0 ? slot.height : defaults.height,
            metadata: {
                status: "idle",
                templateSlot: true,
                ...(slot.slotKind === "entity"
                    ? {
                          workflowKind: "character",
                          entityCategory: slot.entityCategory || "character",
                          templateSlotKind: "entity",
                          templateSlotHint: slot.roleHint || inferTemplateSlotEntityHint(slot.entityCategory),
                      }
                    : {
                          templateSlotHint: slot.roleHint || inferTemplateSlotRoleHint(nodeType, trimmedTitle),
                      }),
            },
        });
    }

    const children = template.nodes.map((child) => {
        const copy = cloneNode(child);
        copy.id = idMap.get(child.id) || makeFreshId("node");
        copy.parentId = newGroupId;
        copy.position = {
            x: Math.round(originX + child.position.x),
            y: Math.round(originY + child.position.y),
        };
        remapTemplateNodeReferences(copy, idMap, true);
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
        nodes: [group, ...slotNodes, ...children],
        slotNodeIds,
        connections,
    };
}

/**
 * Shift an instantiated template (group + external `[待替换]` slots) into open canvas space while
 * reserving vertical headroom for floating `Frame` header pills above both existing and inserted frames.
 */
export function placeGroupTemplateWithoutOverlap(
    existingNodes: CanvasNodeData[],
    templateNodes: CanvasNodeData[],
): CanvasNodeData[] {
    if (existingNodes.length === 0 || templateNodes.length === 0) return templateNodes;
    const minX = Math.min(...templateNodes.map((node) => node.position.x));
    const minY = Math.min(...templateNodes.map((node) => node.position.y));
    const maxX = Math.max(...templateNodes.map((node) => node.position.x + node.width));
    const maxY = Math.max(...templateNodes.map((node) => node.position.y + node.height));
    const footprintOrigin = { x: minX, y: minY - GROUP_TEMPLATE_HEADER_HEADROOM };
    const footprintSize = {
        width: maxX - minX,
        height: maxY - minY + GROUP_TEMPLATE_HEADER_HEADROOM,
    };
    const obstacles = existingNodes.map((node) =>
        node.type === CanvasNodeType.Frame
            ? {
                  ...node,
                  position: { x: node.position.x, y: node.position.y - GROUP_TEMPLATE_HEADER_HEADROOM },
                  height: node.height + GROUP_TEMPLATE_HEADER_HEADROOM,
              }
            : node,
    );
    const safeOrigin = findAvailableGenerationGroupPosition(obstacles, footprintOrigin, footprintSize);
    const dx = Math.round(safeOrigin.x - footprintOrigin.x);
    const dy = Math.round(safeOrigin.y - footprintOrigin.y);
    if (dx === 0 && dy === 0) return templateNodes;
    return templateNodes.map((node) => ({
        ...node,
        position: { x: node.position.x + dx, y: node.position.y + dy },
    }));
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
    const rawSlots = Array.isArray(candidate.inputSlots) ? candidate.inputSlots : [];
    const validatedSlots: CanvasGroupTemplateSlot[] = [];
    for (const rawSlot of rawSlots) {
        if (!rawSlot || typeof rawSlot !== "object") continue;
        const s = rawSlot as Record<string, unknown>;
        if (typeof s.slotId !== "string" || !s.slotId.trim()) continue;
        const slotKind = s.slotKind === "entity" ? "entity" : undefined;
        const rawCat = typeof s.entityCategory === "string" ? s.entityCategory.trim().toLowerCase() : "";
        const entityCategory: "character" | "environment" | "prop" | undefined =
            slotKind === "entity"
                ? (rawCat === "environment" ? "environment" : rawCat === "prop" ? "prop" : "character")
                : undefined;
        const nodeType = slotKind === "entity"
            ? CanvasNodeType.Text
            : typeof s.nodeType === "string"
              ? (resolveTemplateSlotNodeTypeName(s.nodeType) ?? CanvasNodeType.Image)
              : CanvasNodeType.Image;
        const defaults = defaultSlotNodeSize(nodeType);
        const title = typeof s.title === "string" && s.title.trim() ? s.title.trim() : `参考素材 ${validatedSlots.length + 1}`;
        validatedSlots.push({
            slotId: s.slotId.trim(),
            title,
            nodeType,
            ...(slotKind ? { slotKind, entityCategory } : {}),
            roleHint: typeof s.roleHint === "string" && s.roleHint.trim()
                ? s.roleHint.trim()
                : slotKind === "entity"
                  ? inferTemplateSlotEntityHint(entityCategory)
                  : inferTemplateSlotRoleHint(nodeType, title),
            offsetX: typeof s.offsetX === "number" && Number.isFinite(s.offsetX) ? s.offsetX : -(defaults.width + 96),
            offsetY: typeof s.offsetY === "number" && Number.isFinite(s.offsetY) ? s.offsetY : validatedSlots.length * 280,
            width: typeof s.width === "number" && Number.isFinite(s.width) && s.width > 0 ? s.width : defaults.width,
            height: typeof s.height === "number" && Number.isFinite(s.height) && s.height > 0 ? s.height : defaults.height,
        });
    }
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
        inputSlotCount: validatedSlots.length,
        inputSlots: validatedSlots.length > 0 ? validatedSlots : undefined,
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
