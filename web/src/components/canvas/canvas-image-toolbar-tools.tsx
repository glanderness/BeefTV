import type { ReactNode } from "react";
import { l } from "@/i18n";
import { Brush, Camera, Clapperboard, Copy, FileText, Globe2, Grid2x2, Layers, Lock, LockOpen, Maximize2, Palette, PencilLine, Crop, Scissors, SlidersHorizontal, Smile, Sun, Upload, UserRound, Scaling } from "lucide-react";

import type { CanvasNodeData } from "@/types/canvas";
import type { NodeToolbarGroup } from "@/lib/canvas/tool-registry";
import type { CanvasWorkflowContribution } from "@/lib/canvas/workflow-capability";

type ImageNodeActionToolId = "copyPrompt" | "reversePrompt" | "replace" | "resize" | "annotation" | "colorGrade" | "maskEdit" | "emotion" | "portraitTexture" | "crop" | "split" | "matting" | "layerSplit" | "upscale" | "superResolve" | "angle" | "lighting" | "directorStage" | "panorama" | "view" | "saveAsCharacter";

type ImageToolHandlers = {
    onUpload: (node: CanvasNodeData) => void;
    onToggleFreeResize: (node: CanvasNodeData) => void;
    onAnnotate: (node: CanvasNodeData) => void;
    onColorGrade?: (node: CanvasNodeData) => void;
    onMaskEdit: (node: CanvasNodeData) => void;
    onEmotion: (node: CanvasNodeData) => void;
    onPortraitTexture: (node: CanvasNodeData) => void;
    onCrop: (node: CanvasNodeData) => void;
    onMatting?: (node: CanvasNodeData) => void;
    onLayerSplit?: (node: CanvasNodeData) => void;
    onUpscale: (node: CanvasNodeData) => void;
    onSuperResolve: (node: CanvasNodeData) => void;
    onAngle: (node: CanvasNodeData) => void;
    onLighting: (node: CanvasNodeData) => void;
    onDirectorStage?: (node: CanvasNodeData) => void;
    onPanorama: (node: CanvasNodeData) => void;
    onViewImage: (node: CanvasNodeData) => void;
    onCopyPrompt: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
    onSaveAsCharacter?: (node: CanvasNodeData) => void;
};

type ImageToolDefinition = {
    workflow?: CanvasWorkflowContribution;
    id: ImageNodeActionToolId;
    label: string | ((node: CanvasNodeData) => string);
    icon: (node: CanvasNodeData) => ReactNode;
    group: NodeToolbarGroup;
    order: number;
    section?: string;
    description?: string;
    active?: (node: CanvasNodeData) => boolean;
    disabled?: (node: CanvasNodeData) => boolean;
    run: (node: CanvasNodeData, handlers: ImageToolHandlers) => void;
};

const imageToolDefinitions: ImageToolDefinition[] = [
    {
        id: "copyPrompt",
        get section() { return l("生成信息", "Generation Info"); },
        get label() { return l("复制提示词", "Copy Prompt"); },
        icon: () => <Copy className="size-3.5" />,
        group: "more",
        order: 50,
        run: (node, handlers) => handlers.onCopyPrompt(node),
    },
    {
        id: "reversePrompt",
        workflow: { mode: "recipe", outputType: "text" },
        get section() { return l("生成信息", "Generation Info"); },
        get label() { return l("反推提示词", "Reverse Prompt"); },
        icon: () => <FileText className="size-3.5" />,
        group: "more",
        order: 60,
        run: (node, handlers) => handlers.onReversePrompt(node),
    },
    {
        id: "replace",
        get label() { return l("替换图片", "Replace Image"); },
        icon: () => <Upload className="size-3.5" />,
        group: "more",
        get section() { return l("素材", "Assets"); },
        order: 45,
        run: (node, handlers) => handlers.onUpload(node),
    },
    {
        id: "resize",
        label: (node) => node.metadata?.freeResize ? l("锁定宽高比", "Lock Aspect Ratio") : l("解除宽高比锁定", "Unlock Aspect Ratio"),
        get section() { return l("节点管理", "Node Management"); },
        active: (node) => !node.metadata?.freeResize,
        disabled: (node) => Boolean(node.metadata?.locked),
        icon: (node) => (node.metadata?.freeResize ? <LockOpen className="size-3.5" /> : <Lock className="size-3.5" />),
        group: "more",
        order: 70,
        run: (node, handlers) => handlers.onToggleFreeResize(node),
    },
    {
        id: "annotation",
        workflow: { mode: "manual", reason: "标注需要手绘，请在画布完成后作为固定参考输入" },
        get section() { return l("基础编辑", "Basic Edit"); },
        get description() { return l("添加标记，另存为新图片", "Add markups and save as a new image"); },
        get label() { return l("标注", "Annotate"); },
        icon: () => <PencilLine className="size-3.5" />,
        group: "process",
        order: 15,
        run: (node, handlers) => handlers.onAnnotate(node),
    },
    {
        id: "colorGrade",
        workflow: { mode: "manual", reason: "基础调色可在画布实时预览并保存为新图片或调色节点" },
        get section() { return l("基础编辑", "Basic Edit"); },
        get description() { return l("调节亮度、对比度、饱和度与色相", "Adjust brightness, contrast, saturation, and hue"); },
        get label() { return l("调色", "Color Grade"); },
        icon: () => <Palette className="size-3.5" />,
        group: "process",
        order: 18,
        run: (node, handlers) => handlers.onColorGrade?.(node),
    },
    {
        id: "maskEdit",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("局部重绘", "Inpaint"); },
        get description() { return l("涂抹要修改的区域，生成新图片", "Brush the area to edit and generate a new image"); },
        icon: () => <Brush className="size-3.5" />,
        group: "primary",
        order: 10,
        run: (node, handlers) => handlers.onMaskEdit(node),
    },
    {
        id: "emotion",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("表情调整", "Expression"); },
        get section() { return l("人像调整", "Portrait"); },
        get description() { return l("调整人物表情，生成新图片", "Adjust facial expression and generate a new image"); },
        icon: () => <Smile className="size-3.5" />,
        group: "portrait",
        order: 50,
        run: (node, handlers) => handlers.onEmotion(node),
    },
    {
        id: "portraitTexture",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("质感调整", "Texture"); },
        get section() { return l("人像调整", "Portrait"); },
        get description() { return l("设置肤质、光影与融合，再执行生成", "Tune skin texture, lighting, and blending before generating"); },
        icon: () => <SlidersHorizontal className="size-3.5" />,
        group: "portrait",
        order: 60,
        run: (node, handlers) => handlers.onPortraitTexture(node),
    },
    {
        id: "crop",
        workflow: { operationId: "image.crop", outputType: "image" },
        get label() { return l("裁切", "Crop"); },
        get section() { return l("构图与尺寸", "Framing & Size"); },
        get description() { return l("保留所选区域，生成新图片", "Keep the selected area as a new image"); },
        icon: () => <Crop className="size-3.5" />,
        group: "process",
        order: 10,
        run: (node, handlers) => handlers.onCrop(node),
    },
    {
        id: "matting",
        get label() { return l("智能抠图", "Remove Background"); },
        get description() { return l("一键去除背景，生成透明底 PNG", "Remove background into a transparent PNG"); },
        icon: () => <Scissors className="size-3.5" />,
        group: "process",
        order: 40,
        run: (node, handlers) => handlers.onMatting?.(node),
    },
    {
        id: "layerSplit",
        get label() { return l("图层拆分", "Split Layers"); },
        icon: () => <Layers className="size-3.5" />,
        group: "process",
        order: 42,
        run: (node, handlers) => handlers.onLayerSplit?.(node),
    },
    {
        id: "split",
        workflow: { operationId: "image.split", outputType: "image" },
        get label() { return l("宫格切分", "Grid Split"); },
        get section() { return l("拆分与标记", "Split & Markup"); },
        get description() { return l("按行列拆成多个图片节点", "Split into multiple image nodes by rows and columns"); },
        icon: () => <Grid2x2 className="size-3.5" />,
        group: "process",
        order: 45,
        run: () => undefined,
    },
    {
        id: "upscale",
        workflow: { operationId: "image.resize", outputType: "image" },
        get label() { return l("调整尺寸", "Resize"); },
        get section() { return l("构图与尺寸", "Framing & Size"); },
        get description() { return l("插值放大像素尺寸，不是 AI 超分", "Resize pixels with interpolation (not AI upscale)"); },
        icon: () => <Scaling className="size-3.5" />,
        group: "process",
        order: 20,
        run: (node, handlers) => handlers.onUpscale(node),
    },
    {
        id: "angle",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("多角度", "Camera Angle"); },
        get section() { return l("视角", "Camera & Light"); },
        get description() { return l("调整摄影机角度，生成新视角", "Change camera angle to generate a new view"); },
        icon: () => <Camera className="size-3.5" />,
        group: "viewpoint",
        order: 20,
        run: (node, handlers) => handlers.onAngle(node),
    },
    {
        id: "directorStage",
        get label() { return l("进 3D 导演片场", "Open 3D Director Stage"); },
        get section() { return l("视角", "Camera & Light"); },
        get description() { return l("用该图一键重建 3D 片场并安排角色走位与运镜", "Rebuild a 3D stage from this image for blocking and camera moves"); },
        icon: () => <Clapperboard className="size-3.5" />,
        group: "viewpoint",
        order: 25,
        run: (node, handlers) => handlers.onDirectorStage?.(node),
    },
    {
        id: "lighting",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("打光", "Lighting"); },
        get section() { return l("视角", "Camera & Light"); },
        get description() { return l("调整光线方向、亮度与光效，生成新图片", "Adjust lighting direction, intensity, and mood"); },
        icon: () => <Sun className="size-3.5" />,
        group: "lighting",
        order: 30,
        run: (node, handlers) => handlers.onLighting(node),
    },
    {
        id: "view",
        get label() { return l("预览", "Preview"); },
        icon: () => <Maximize2 className="size-3.5" />,
        group: "utility",
        order: 10,
        run: (node, handlers) => handlers.onViewImage(node),
    },
    {
        id: "panorama",
        workflow: { mode: "recipe", outputType: "image" },
        get label() { return l("全景图", "Panorama"); },
        get section() { return l("视角", "Camera & Light"); },
        get description() { return l("基于该图片创建 360° 全景查看节点", "Create a 360° panorama viewer node from this image"); },
        icon: () => <Globe2 className="size-3.5" />,
        group: "panorama",
        order: 80,
        run: (node, handlers) => handlers.onPanorama(node),
    },
    {
        id: "saveAsCharacter",
        get label() { return l("存为角色卡", "Save as Character"); },
        get section() { return l("主体复用", "Entity Reuse"); },
        get description() { return l("创建跨镜头可复用的角色定妆卡", "Create a reusable character card across shots"); },
        icon: () => <UserRound className="size-3.5" />,
        group: "process",
        order: 90,
        disabled: (node) => !node.metadata?.content && !node.metadata?.storageKey,
        run: (node, handlers) => handlers.onSaveAsCharacter?.(node),
    },
];

export function buildImageToolbarTools(node: CanvasNodeData, handlers: ImageToolHandlers) {
    return imageToolDefinitions
        .filter((tool) => (tool.id !== "layerSplit" || handlers.onLayerSplit) && (tool.id !== "matting" || handlers.onMatting) && (tool.id !== "colorGrade" || handlers.onColorGrade) && (tool.id !== "directorStage" || handlers.onDirectorStage) && (tool.id !== "saveAsCharacter" || handlers.onSaveAsCharacter))
        .map((tool) => ({
        id: tool.id,
        label: resolveToolText(tool.label, node),
        icon: tool.icon(node),
        group: tool.group,
        order: tool.order,
        section: tool.section,
        description: tool.description,
        active: tool.active?.(node),
        disabled: tool.disabled?.(node),
        onClick: () => tool.run(node, handlers),
    }));
}

export function listImageWorkflowTools(node: CanvasNodeData) {
    return imageToolDefinitions.filter(tool => tool.workflow || ["process", "portrait", "viewpoint", "lighting", "panorama"].includes(tool.group)).map(tool => ({
        id: `image.${tool.id}`, label: resolveToolText(tool.label, node), icon: tool.icon(node),
        workflow: tool.workflow || { mode: "manual" as const }, description: tool.description,
    }));
}

function resolveToolText(value: string | ((node: CanvasNodeData) => string), node: CanvasNodeData) {
    return typeof value === "function" ? value(node) : value;
}
