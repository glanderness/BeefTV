import { AudioLines, Captions, Clapperboard, Download, Eraser, FolderPlus, Images, Image as ImageIcon, Info, Languages, LoaderCircle, Lock, MapPin, Maximize2, MessageSquare, Mic, Minus, Music2, Package, Palette, Plus, RefreshCw, Scissors, Settings2, ShieldCheck, Stamp, Trash2, Unlock, Upload, UserRound, Video, WandSparkles } from "lucide-react";

import { canRecoverOrRetryDepthCapture } from "@/lib/canvas/canvas-depth-capture";
import { canRecoverManagedToolNode } from "@/lib/canvas/canvas-ai-upscale-task";
import { isFileUploadOverlayActive } from "@/lib/canvas/canvas-file-upload";
import { canvasNodeFailureView } from "@/lib/canvas/canvas-node-failure-view";
import { registerToolbarTools, type ToolContext, type ToolDefinition } from "@/lib/canvas/tool-registry";
import { canUseVideoCropTool } from "@/services/video-resource-derive";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { entityCategoryShortLabel } from "@/lib/entity-card";
import { CanvasNodeType } from "@/types/canvas";
import { canOpenCanvasNodePromptPanel } from "@/lib/canvas/canvas-node-semantics";
import { l } from "@/i18n";

// 节点状态判定辅助函数——从 ToolContext 派生
function isImage(ctx: ToolContext) { return ctx.node?.type === CanvasNodeType.Image; }
function isVideo(ctx: ToolContext) { return ctx.node?.type === CanvasNodeType.Video; }
function isAudio(ctx: ToolContext) { return ctx.node?.type === CanvasNodeType.Audio; }
function isText(ctx: ToolContext) { return ctx.node?.type === CanvasNodeType.Text; }
function isConfig(ctx: ToolContext) { return ctx.node?.type === CanvasNodeType.Config; }
function hasMediaPayload(ctx: ToolContext) {
    return Boolean(ctx.nodeMetadata?.content || ctx.nodeMetadata?.storageKey || ctx.nodeMetadata?.previewContent);
}
function hasImage(ctx: ToolContext) { return isImage(ctx) && hasMediaPayload(ctx); }
function hasVideo(ctx: ToolContext) { return isVideo(ctx) && hasMediaPayload(ctx); }
function hasAudio(ctx: ToolContext) { return isAudio(ctx) && Boolean(ctx.nodeMetadata?.content || ctx.nodeMetadata?.storageKey); }
function isCharacterReference(ctx: ToolContext) { return isText(ctx) && ctx.nodeMetadata?.workflowKind === "character" && Boolean(ctx.nodeMetadata?.characterAssetId); }
function isStyleBoard(ctx: ToolContext) { return isText(ctx) && ctx.nodeMetadata?.workflowKind === "styleboard"; }
function entityReferenceIcon(category?: string) {
    if (category === "environment") return <MapPin className="size-3.5" />;
    if (category === "prop") return <Package className="size-3.5" />;
    return <UserRound className="size-3.5" />;
}
function isEditableText(ctx: ToolContext) { return isText(ctx) && !isCharacterReference(ctx) && !isStyleBoard(ctx); }
function canOpenDialog(ctx: ToolContext) { return isEditableText(ctx) || ((isImage(ctx) || isVideo(ctx) || isAudio(ctx)) && canOpenCanvasNodePromptPanel(ctx.node)); }
function simpleMode(ctx: ToolContext) { return ctx.workspaceMode === "simple"; }
function isImageBatchRoot(ctx: ToolContext) { return isImage(ctx) && Boolean(ctx.nodeMetadata?.isBatchRoot && ctx.nodeMetadata.batchChildIds?.length); }
function opensSavedHistory(ctx: ToolContext) { return Boolean(ctx.node && canvasNodeFailureView(ctx.node).recoveryRoute === "history"); }
function canRetry(ctx: ToolContext) {
    if (isFileUploadOverlayActive(ctx.nodeMetadata)) return false;
    if (opensSavedHistory(ctx)) return ctx.nodeMetadata?.status === "error";
    if (canRecoverManagedToolNode(ctx.node)) return ctx.nodeMetadata?.status === "error";
    if (ctx.node && canRecoverOrRetryDepthCapture(ctx.node)) return ctx.nodeMetadata?.status === "error";
    const blocked = Boolean(ctx.node && canvasNodeFailureView(ctx.node).regenerateBlocked);
    const batchHasFailures = isImageBatchRoot(ctx) && (ctx.nodeMetadata?.batchFailedCount || (ctx.nodeMetadata?.status === "error" ? 1 : 0)) > 0;
    return (ctx.nodeMetadata?.status === "error" || (batchHasFailures && ctx.nodeMetadata?.status !== "loading")) && !blocked;
}

function entityCategoryShortLabelLocalized(category?: string): string {
    const raw = entityCategoryShortLabel(category);
    if (category === "environment") return l(raw, "Scene");
    if (category === "prop") return l(raw, "Prop");
    return l(raw, "Character");
}

export const nodeHoverToolbarTools: ToolDefinition[] = [
    // 基础工具组
    {
        id: "info",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => isCharacterReference(ctx)
            ? l(`查看${entityCategoryShortLabel(ctx.nodeMetadata?.entityCategory)}详情`, `View ${entityCategoryShortLabelLocalized(ctx.nodeMetadata?.entityCategory)} Details`)
            : isStyleBoard(ctx)
              ? l("切换或编辑当前画布画风", "Switch or edit canvas style")
              : l("查看节点信息", "View node info"),
        displayLabel: (ctx) => isCharacterReference(ctx)
            ? l(`${entityCategoryShortLabel(ctx.nodeMetadata?.entityCategory)}详情`, `${entityCategoryShortLabelLocalized(ctx.nodeMetadata?.entityCategory)} Details`)
            : isStyleBoard(ctx)
              ? l("切换 / 编辑画风", "Switch / Edit Style")
              : l("节点信息", "Node Info"),
        icon: (ctx) => isCharacterReference(ctx) ? entityReferenceIcon(ctx.nodeMetadata?.entityCategory) : isStyleBoard(ctx) ? <Palette className="size-3.5" /> : <Info className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 10,
        nodeToolbar: {
            group: (ctx) => isCharacterReference(ctx) || isStyleBoard(ctx) || (!isImage(ctx) && !isVideo(ctx) && !isAudio(ctx) && !isEditableText(ctx) && !isConfig(ctx)) ? "primary" : "more",
            order: 15,
            get section() { return l("节点管理", "Node Management"); },
        },
        run: (ctx) => ctx.handlers.onNodeInfo(ctx.node!),
    },
    {
        id: "delete",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => isStyleBoard(ctx)
            ? l("仅从当前画布移除画风卡，不会删除「我的风格」中的记录", "Remove style card from this canvas only; saved styles stay intact")
            : l("移除节点", "Delete Node"),
        displayLabel: (ctx) => isStyleBoard(ctx) ? l("移除画风", "Remove Style") : l("移除节点", "Delete Node"),
        icon: <Trash2 className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 20,
        nodeToolbar: {
            group: (ctx) => isStyleBoard(ctx) ? "primary" : "more",
            order: 1000,
            get section() { return l("危险操作", "Danger Zone"); },
        },
        danger: true,
        run: (ctx) => ctx.handlers.onNodeDelete(ctx.node!),
    },
    // 节点操作工具组——通过 applicable 谓词实现上下文感知
    {
        id: "retry",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => opensSavedHistory(ctx)
            ? l("从生成历史取回原结果", "Restore result from history")
            : canRecoverManagedToolNode(ctx.node)
              ? l("查询并取回原任务结果", "Fetch original task result")
              : ctx.node && canRecoverOrRetryDepthCapture(ctx.node) && ctx.nodeMetadata?.taskStatus === "succeeded"
                ? l("恢复原任务的深度视频", "Restore depth video result")
                : isImageBatchRoot(ctx)
                  ? l("重试批次中的失败图片", "Retry failed images in batch")
                  : l("重新生成", "Regenerate"),
        displayLabel: (ctx) => opensSavedHistory(ctx)
            ? l("生成历史", "History")
            : canRecoverManagedToolNode(ctx.node)
              ? l("取回原结果", "Recover")
              : ctx.node && canRecoverOrRetryDepthCapture(ctx.node) && ctx.nodeMetadata?.taskStatus === "succeeded"
                ? l("恢复结果", "Restore")
                : isImageBatchRoot(ctx)
                  ? l("重试失败项", "Retry Failed")
                  : l("重试", "Retry"),
        icon: <RefreshCw className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 30,
        nodeToolbar: { group: "primary", order: 5 },
        applicable: canRetry,
        run: (ctx) => ctx.handlers.onNodeRetry(ctx.node!),
    },
    {
        id: "extractFrames",
        workflow: { operationId: "video.frame", outputType: "image" },
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.extractingVideoFrames ? l("正在截取关键帧", "Capturing keyframes") : l("截取当前帧、首帧或尾帧", "Capture current, first, or last frame"),
        displayLabel: (ctx) => ctx.extractingVideoFrames ? l("处理中", "Working…") : l("关键帧截取", "Keyframes"),
        icon: (ctx) => ctx.extractingVideoFrames ? <LoaderCircle className="size-3.5 animate-spin" /> : <Images className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 40,
        nodeToolbar: {
            group: "process",
            order: 10,
            get section() { return l("提取素材", "Extract"); },
            get description() { return l("选取画面，保存为图片节点", "Pick a frame and save as an image node"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.extractingVideoFrames,
        run: (ctx) => ctx.handlers.onNodeExtractVideoFrames(ctx.node!),
    },
    {
        id: "extractAudio",
        workflow: { operationId: "video.audio", outputType: "audio" },
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.extractingAudio ? l("正在分离音视频", "Extracting audio") : l("从视频中分离音频并生成独立音频节点", "Extract audio track into a separate node"),
        displayLabel: (ctx) => ctx.extractingAudio ? l("处理中", "Working…") : l("音视频分离", "Extract Audio"),
        icon: (ctx) => ctx.extractingAudio ? <LoaderCircle className="size-3.5 animate-spin" /> : <AudioLines className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 42,
        nodeToolbar: {
            group: "process",
            order: 20,
            get section() { return l("提取素材", "Extract"); },
            get description() { return l("生成音频节点，保留原视频声音", "Create an audio node while keeping original video audio"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.extractingAudio || ctx.trimmingVideo || Boolean(ctx.splittingVideoShots),
        run: (ctx) => ctx.handlers.onNodeExtractAudioFromVideo(ctx.node!),
    },
    {
        id: "trimRegenerate",
        workflow: { operationId: "video.trim", outputType: "video" },
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.trimmingVideo ? l("正在剪辑视频", "Trimming video") : l("剪辑一个或多个视频片段", "Trim one or more video clips"),
        displayLabel: (ctx) => ctx.trimmingVideo ? l("处理中", "Working…") : l("视频裁剪", "Trim"),
        icon: (ctx) => ctx.trimmingVideo ? <LoaderCircle className="size-3.5 animate-spin" /> : <Scissors className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 44,
        nodeToolbar: {
            group: "primary",
            order: 10,
            get description() { return l("截取单段或按切点拆分多段，生成独立视频节点", "Trim a clip or split at cuts into separate video nodes"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.extractingAudio || ctx.trimmingVideo || Boolean(ctx.splittingVideoShots),
        run: (ctx) => ctx.handlers.onNodeTrimVideoSegments(ctx.node!),
    },
    {
        id: "splitVideoShots",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.splittingVideoShots ? l("正在自动拆镜", "Splitting shots") : l("按切点自动拆成独立分镜视频、关键帧与分镜表", "Auto-split by scene cuts into clips, keyframes, and shot list"),
        displayLabel: (ctx) => ctx.splittingVideoShots ? l("拆镜中", "Splitting…") : l("自动拆镜", "Auto Split Shots"),
        icon: (ctx) => ctx.splittingVideoShots ? <LoaderCircle className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 45,
        nodeToolbar: {
            group: "more",
            order: 25,
            get section() { return l("提取素材", "Extract"); },
            get description() { return l("自动检测切点，一键拆出子视频与分镜表", "Detect scene cuts and split into sub-clips and shot list"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx) && Boolean(ctx.handlers.onNodeSplitVideoShots),
        disabled: (ctx) => ctx.extractingAudio || ctx.trimmingVideo || Boolean(ctx.splittingVideoShots),
        run: (ctx) => ctx.handlers.onNodeSplitVideoShots?.(ctx.node!),
    },
    {
        id: "cropVideo",
        workflow: { operationId: "video.crop", outputType: "video" },
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("裁切视频画面", "Crop video frame"); },
        get displayLabel() { return l("画面裁切", "Crop"); },
        icon: <Scissors className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46,
        // Keep the compact primary row focused on the two high-frequency
        // actions; crop remains available from the secondary menu.
        nodeToolbar: {
            group: "more",
            order: 30,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("按比例裁切视频画面", "Crop video frame to an aspect ratio"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx) && canUseVideoCropTool(),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeCropVideo(ctx.node!),
    },
    {
        id: "subtitleErase",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("消除视频画面中的烧录硬字幕，支持提取与翻译字幕", "Remove burned-in subtitles, with optional OCR extract and translation"); },
        get displayLabel() { return l("视频去字幕", "Remove Subtitles"); },
        icon: <Eraser className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.5,
        nodeToolbar: {
            group: "more",
            order: 35,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("消除画面硬字幕，可选提取字幕与 AI 翻译", "Remove burned-in subtitles with optional extract and AI translation"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeSubtitleErase(ctx.node!),
    },
    {
        id: "watermarkErase",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("消除视频画面中的台标或角标水印", "Remove channel logos or corner watermarks"); },
        get displayLabel() { return l("视频去水印", "Remove Watermark"); },
        icon: <Stamp className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.6,
        nodeToolbar: {
            group: "more",
            order: 36,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("消除台标或角标水印，保留原视频声音", "Remove logos or watermarks while keeping original audio"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeSubtitleErase(ctx.node!, "watermark"),
    },
    {
        id: "privacyProtect",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("自动追踪画面中的人脸与车牌进行打码保护", "Auto-track and blur or pixelate faces and license plates"); },
        get displayLabel() { return l("隐私打码", "Privacy Blur"); },
        icon: <ShieldCheck className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.7,
        nodeToolbar: {
            group: "more",
            order: 37,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("自动追踪人脸与车牌进行模糊或马赛克打码", "Auto-track faces and license plates with blur or mosaic"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeSubtitleErase(ctx.node!, "privacy"),
    },
    {
        id: "videoDubbing",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("根据视频画面节奏生成口型同步对白、音色与情绪配音", "Generate synced dialogue, voice, and emotion dubbing"); },
        get displayLabel() { return l("视频配音", "AI Dubbing"); },
        icon: <Mic className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.8,
        nodeToolbar: {
            group: "more",
            order: 38,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("结合画面节奏与参考音色生成独立配音音轨", "Generate a separate dubbing track matching timing and voice ref"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeVideoDubbing(ctx.node!),
    },
    {
        id: "videoTranslation",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("将中/英文视频自动翻译为目标语言并保留原音色与双语字幕", "Translate video into target languages with voice preservation and bilingual captions"); },
        get displayLabel() { return l("视频翻译", "Translate Video"); },
        icon: <Languages className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.9,
        nodeToolbar: {
            group: "more",
            order: 39,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("一键翻译配音并输出翻译视频、配音轨与双语字幕", "Output translated video, dubbing track, and bilingual subtitles"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeVideoTranslation(ctx.node!),
    },
    {
        id: "videoStemSeparation",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("自动提取视频音轨并拆分为人声、音效、背景音乐等独立音轨", "Extract and separate video audio into vocals, SFX, and music stems"); },
        get displayLabel() { return l("人声分离", "Separate Stems"); },
        icon: <AudioLines className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.92,
        nodeToolbar: {
            group: "more",
            order: 40,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("自动提取视频音轨并拆出人声、配乐与音效", "Extract audio and split vocals, music, and sound effects"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeStemSeparation(ctx.node!),
    },
    {
        id: "trimAudioSegments",
        workflow: { operationId: "audio.trim", outputType: "audio" },
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.trimmingVideo ? l("正在剪辑音频", "Trimming audio") : l("裁剪或按切点拆分音频，原音频保留不变", "Trim or split audio into new nodes while keeping the original"),
        displayLabel: (ctx) => ctx.trimmingVideo ? l("处理中", "Working…") : l("裁剪/分段", "Trim / Split"),
        icon: (ctx) => ctx.trimmingVideo ? <LoaderCircle className="size-3.5 animate-spin" /> : <Scissors className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.94,
        nodeToolbar: {
            group: "primary",
            order: 12,
            get description() { return l("免费本地裁剪或按切点拆分为多条独立音频，原音频不变", "Free local trim or split into separate audio nodes without changing the original"); },
        },
        applicable: (ctx) => hasAudio(ctx) && !isWebWorkspaceMode(),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeTrimVideoSegments(ctx.node!),
    },
    {
        id: "stemSeparation",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("将混音拆分为人声、音效、背景音乐等独立音轨", "Split audio mix into vocals, SFX, and music stems"); },
        get displayLabel() { return l("音频分轨", "Separate Stems"); },
        icon: <AudioLines className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 46.95,
        nodeToolbar: {
            group: "primary",
            order: 15,
            get description() { return l("拆分人声、音效、背景音乐并生成多条独立音频节点", "Split vocals, SFX, and music into separate audio nodes"); },
        },
        applicable: (ctx) => hasAudio(ctx) && !simpleMode(ctx),
        run: (ctx) => ctx.handlers.onNodeStemSeparation(ctx.node!),
    },
    {
        id: "depthCapture",
        workflow: { operationId: "video.depth", outputType: "video" },
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("生成近白远黑的深度动作参考视频", "Generate a grayscale depth motion reference video"); },
        get displayLabel() { return l("深度动作捕捉", "Depth Motion"); },
        icon: <WandSparkles className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 47,
        nodeToolbar: {
            group: "more",
            order: 40,
            get section() { return l("视频处理", "Video Processing"); },
            get description() { return l("提取近白远黑的深度参考视频；已连接官方算力时优先云端生成，离线自动回退本地组件", "Extract depth reference video; uses cloud when connected, falling back locally when offline"); },
        },
        applicable: (ctx) => hasVideo(ctx) && !simpleMode(ctx),
        disabled: (ctx) => ctx.trimmingVideo,
        run: (ctx) => ctx.handlers.onNodeDepthCapture(ctx.node!),
    },
    {
        id: "saveAsset",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("加入我的素材", "Add to My Assets"); },
        get displayLabel() { return l("保存到素材库", "Save to Assets"); },
        icon: <FolderPlus className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 50,
        nodeToolbar: {
            group: "more",
            order: 40,
            get section() { return l("素材", "Assets"); },
        },
        applicable: (ctx) => hasImage(ctx) || hasVideo(ctx) || isEditableText(ctx),
        run: (ctx) => ctx.handlers.onNodeSaveAsset(ctx.node!),
    },
    {
        id: "download",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => hasAudio(ctx) ? l("下载音频", "Download audio") : hasVideo(ctx) ? l("下载视频", "Download video") : l("下载图片", "Download image"),
        get displayLabel() { return l("下载", "Download"); },
        icon: <Download className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 60,
        nodeToolbar: { group: "utility", order: 20 },
        applicable: (ctx) => hasImage(ctx) || hasVideo(ctx) || hasAudio(ctx),
        run: (ctx) => ctx.handlers.onNodeDownload(ctx.node!),
    },
    {
        id: "edit",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => isEditableText(ctx) ? l("调用文本模型生成内容", "Generate with text model") : l("编辑", "Edit"),
        displayLabel: (ctx) => isEditableText(ctx) ? l("文本生成", "Generate Text") : l("生成设置", "Settings"),
        icon: <MessageSquare className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 70,
        nodeToolbar: {
            group: (ctx) => isEditableText(ctx) ? "primary" : "more",
            order: 20,
            get section() { return l("生成信息", "Generation Info"); },
        },
        applicable: canOpenDialog,
        run: (ctx) => ctx.handlers.onNodeToggleDialog(ctx.node!),
    },
    {
        id: "editText",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("放大编辑文本", "Expand text editor"); },
        get displayLabel() { return l("放大编辑", "Expand"); },
        icon: <Maximize2 className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 80,
        nodeToolbar: { group: "primary", order: 30 },
        applicable: isEditableText,
        run: (ctx) => ctx.handlers.onNodeEditText(ctx.node!),
    },
    {
        id: "generateImage",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("用文本生图", "Generate image from text"); },
        get displayLabel() { return l("生图", "Generate Image"); },
        icon: <ImageIcon className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 90,
        nodeToolbar: { group: "primary", order: 40 },
        applicable: isEditableText,
        run: (ctx) => ctx.handlers.onNodeGenerateImage(ctx.node!),
    },
    {
        id: "config",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("生成配置", "Generation Config"); },
        get displayLabel() { return l("生成配置", "Config"); },
        icon: <Settings2 className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 100,
        nodeToolbar: { group: "primary", order: 10 },
        applicable: (ctx) => isConfig(ctx) && !simpleMode(ctx),
        run: (ctx) => ctx.handlers.onNodeToggleDialog(ctx.node!),
    },
    {
        id: "decreaseFont",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("减小字号", "Decrease font size"); },
        get displayLabel() { return l("缩小", "Smaller"); },
        icon: <Minus className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 110,
        nodeToolbar: { group: "process", order: 10 },
        applicable: (ctx) => isEditableText(ctx) && !simpleMode(ctx),
        run: (ctx) => ctx.handlers.onNodeDecreaseFont(ctx.node!),
    },
    {
        id: "increaseFont",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("增大字号", "Increase font size"); },
        get displayLabel() { return l("放大", "Larger"); },
        icon: <Plus className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 120,
        nodeToolbar: { group: "process", order: 20 },
        applicable: (ctx) => isEditableText(ctx) && !simpleMode(ctx),
        run: (ctx) => ctx.handlers.onNodeIncreaseFont(ctx.node!),
    },
    {
        id: "uploadImage",
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("上传图片", "Upload Image"); },
        get displayLabel() { return l("上传图片", "Upload Image"); },
        icon: <Upload className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 130,
        nodeToolbar: { group: "primary", order: 10 },
        applicable: (ctx) => isImage(ctx) && !hasImage(ctx),
        run: (ctx) => ctx.handlers.onNodeUpload(ctx.node!),
    },
    {
        id: "uploadVideo",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => hasVideo(ctx) ? l("替换视频", "Replace Video") : l("上传视频", "Upload Video"),
        displayLabel: (ctx) => hasVideo(ctx) ? l("替换视频", "Replace Video") : l("上传视频", "Upload Video"),
        icon: <Video className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 140,
        nodeToolbar: {
            group: (ctx) => hasVideo(ctx) ? "more" : "primary",
            order: 45,
            get section() { return l("素材", "Assets"); },
        },
        // Empty video nodes are generation composers, not upload targets. Keep
        // the upload affordance only for an existing video where it is a
        // deliberate "replace" action; the empty node should expose its
        // prompt composer below the node instead of an upload action above it.
        applicable: hasVideo,
        run: (ctx) => ctx.handlers.onNodeUpload(ctx.node!),
    },
    {
        id: "video-aspect-ratio",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => ctx.nodeMetadata?.freeResize ? l("锁定宽高比", "Lock Aspect Ratio") : l("解除宽高比锁定", "Unlock Aspect Ratio"),
        icon: (ctx) => ctx.nodeMetadata?.freeResize ? <Lock className="size-3.5" /> : <Unlock className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 141,
        nodeToolbar: {
            group: "more",
            order: 70,
            get section() { return l("节点管理", "Node Management"); },
        },
        applicable: isVideo,
        disabled: (ctx) => Boolean(ctx.nodeMetadata?.locked),
        run: (ctx) => ctx.handlers.onNodeToggleFreeResize(ctx.node!),
    },
    {
        id: "subtitles",
        workflow: { mode: "manual", reason: "字幕编辑需要人工确认，完成后可作为固定素材输入" },
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("编辑字幕", "Edit Subtitles"); },
        get displayLabel() { return l("字幕", "Subtitles"); },
        icon: <Captions className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 145,
        nodeToolbar: { group: "primary", order: 20 },
        applicable: (ctx) => hasVideo(ctx) || hasAudio(ctx),
        run: (ctx) => ctx.handlers.onNodeSubtitles(ctx.node!),
    },
    {
        id: "timeline",
        workflow: { mode: "manual", reason: "时间线是交互编辑器，可将导出结果作为输入，自动拼接使用视频合并" },
        toolbar: "node-hover",
        category: "node-state",
        get label() { return l("时间线编辑", "Timeline Editor"); },
        get displayLabel() { return l("剪辑", "Edit"); },
        icon: <Clapperboard className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 148,
        nodeToolbar: {
            group: "workspace",
            order: 30,
            get section() { return l("项目剪辑", "Project Edit"); },
            get description() { return l("打开项目时间线，定位到当前素材", "Open the project timeline focused on this clip"); },
        },
        applicable: (ctx) => hasVideo(ctx) || hasAudio(ctx),
        run: (ctx) => ctx.handlers.onNodeTimeline(ctx.node!),
    },
    {
        id: "uploadAudio",
        toolbar: "node-hover",
        category: "node-state",
        label: (ctx) => hasAudio(ctx) ? l("替换音频", "Replace Audio") : l("上传音频", "Upload Audio"),
        displayLabel: (ctx) => hasAudio(ctx) ? l("替换音频", "Replace Audio") : l("上传音频", "Upload Audio"),
        icon: <Music2 className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 150,
        nodeToolbar: {
            group: (ctx) => hasAudio(ctx) ? "more" : "primary",
            order: 45,
            get section() { return l("素材", "Assets"); },
        },
        applicable: isAudio,
        run: (ctx) => ctx.handlers.onNodeUpload(ctx.node!),
    },
    // 节点锁定——独立分类，自动插入前置分隔符
    {
        id: "node-lock",
        toolbar: "node-hover",
        category: "navigation",
        label: (ctx) => ctx.nodeMetadata?.locked ? l("解锁节点", "Unlock Node") : l("锁定位置和尺寸", "Lock Position & Size"),
        displayLabel: (ctx) => {
            if (!isImage(ctx) && !isVideo(ctx)) return l("锁定位置与尺寸", "Lock Position & Size");
            return ctx.nodeMetadata?.locked ? l("解锁尺寸和位置", "Unlock Size & Position") : l("锁定尺寸和位置", "Lock Size & Position");
        },
        icon: (ctx) => ctx.nodeMetadata?.locked ? <Unlock className="size-3.5" /> : <Lock className="size-3.5" />,
        defaultVisible: true,
        defaultOrder: 160,
        nodeToolbar: {
            group: "more",
            order: 900,
            get section() { return l("节点管理", "Node Management"); },
        },
        active: (ctx) => Boolean(ctx.nodeMetadata?.locked),
        run: (ctx) => ctx.handlers.onNodeToggleLocked(ctx.node!),
    },
];

registerToolbarTools(nodeHoverToolbarTools);
