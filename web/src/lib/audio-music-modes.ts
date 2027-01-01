import { l } from "@/i18n";
import type { MediaCapability, MediaControlSpec } from "@/lib/media-capabilities";
import { isMediaControlRequired, sanitizeMediaCapabilities } from "@/lib/media-capabilities";
import { channelModelProfile, modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

export type CanvasMusicMode = "prompt" | "lyrics" | "instrumental" | "remix" | "soundtrack";

export type MusicModeCapabilities = {
    isMusicGenerate: boolean;
    availableModes: CanvasMusicMode[];
    lyricsControl?: MediaControlSpec;
    lyricsMaxChars: number;
    promptMaxChars?: number;
    supportsPrompt: boolean;
    supportsLyrics: boolean;
    supportsInstrumental: boolean;
    supportsGender: boolean;
    supportsDuration: boolean;
    supportsStyles: boolean;
    supportsAudioWindow: boolean;
    supportsAudioRef: boolean;
    supportsImageRef: boolean;
    supportsVideoRef: boolean;
};

export type MusicModeMeta = {
    mode: CanvasMusicMode;
    label: string;
    promptLabel: string;
    promptPlaceholder: string;
    promptRequired: boolean;
    lyricsVisible: boolean;
    lyricsLabel: string;
    lyricsRequired: boolean;
    lyricsPlaceholder: string;
    helperNote?: string;
    submitLabel: string;
    showGender: boolean;
    showDuration: boolean;
    showStyles: boolean;
    showAudioWindow: boolean;
    requiresRefKind?: "audio" | "visual";
};

export function musicModeLabel(mode: CanvasMusicMode): string {
    switch (mode) {
        case "prompt":
            return l("灵感写歌", "From prompt");
        case "lyrics":
            return l("歌词写歌", "From lyrics");
        case "instrumental":
            return l("纯音乐", "Instrumental");
        case "remix":
            return l("改词翻唱", "Remix lyrics");
        case "soundtrack":
            return l("画面配乐", "Soundtrack");
    }
}

export function resolveMusicModeCapabilities(declaredAudio?: MediaCapability): MusicModeCapabilities | null {
    if (!declaredAudio?.operations?.includes("generate") || declaredAudio.operations.includes("synthesize")) {
        return null;
    }
    const opts = new Set(declaredAudio.options ?? []);
    const controls = declaredAudio.controls ?? {};
    const refKinds = declaredAudio.referenceKinds ?? [];
    const lyricsControl = controls.lyrics;
    const supportsLyrics = Boolean(lyricsControl) || opts.has("lyrics");
    const supportsInstrumental = Boolean(controls.is_instrumental) || opts.has("is_instrumental");
    const supportsGender = Boolean(controls.gender?.enum?.length) || opts.has("gender");
    const supportsDuration = Boolean(controls.duration) || opts.has("duration");
    const supportsStyles = Boolean(controls.styles?.enum?.length) || opts.has("styles");
    const supportsAudioWindow = Boolean(controls.audio_start || controls.audio_end) || opts.has("audio_start") || opts.has("audio_end");
    const supportsAudioRef = refKinds.includes("audio");
    const supportsImageRef = refKinds.includes("image");
    const supportsVideoRef = refKinds.includes("video");
    const supportsPrompt = !lyricsControl?.required;

    const availableModes: CanvasMusicMode[] = [];
    if (supportsPrompt) availableModes.push("prompt");
    if (supportsLyrics) availableModes.push("lyrics");
    if (supportsInstrumental) availableModes.push("instrumental");
    if (supportsAudioRef) availableModes.push("remix");
    if (supportsImageRef || supportsVideoRef) availableModes.push("soundtrack");

    const lyricsMaxChars = typeof lyricsControl?.max_chars === "number" && lyricsControl.max_chars > 0 ? lyricsControl.max_chars : 5000;
    const promptMaxChars = typeof declaredAudio.promptMaxChars === "number" && declaredAudio.promptMaxChars > 0 ? declaredAudio.promptMaxChars : undefined;

    return {
        isMusicGenerate: true,
        availableModes,
        lyricsControl,
        lyricsMaxChars,
        promptMaxChars,
        supportsPrompt,
        supportsLyrics,
        supportsInstrumental,
        supportsGender,
        supportsDuration,
        supportsStyles,
        supportsAudioWindow,
        supportsAudioRef,
        supportsImageRef,
        supportsVideoRef,
    };
}

export function resolveEffectiveMusicMode({
    caps,
    explicitMode,
    isInstrumental,
    hasLyrics,
    audioCount,
    imageCount,
    videoCount,
}: {
    caps: MusicModeCapabilities;
    explicitMode?: CanvasMusicMode;
    isInstrumental?: boolean;
    hasLyrics?: boolean;
    audioCount: number;
    imageCount: number;
    videoCount: number;
}): CanvasMusicMode {
    if (audioCount > 0 && caps.supportsAudioRef) return "remix";
    if ((imageCount > 0 || videoCount > 0) && (caps.supportsImageRef || caps.supportsVideoRef)) return "soundtrack";
    if (explicitMode && caps.availableModes.includes(explicitMode)) return explicitMode;
    if (isInstrumental && caps.supportsInstrumental) return "instrumental";
    if (hasLyrics && caps.supportsLyrics) return "lyrics";
    if (caps.availableModes.includes("prompt")) return "prompt";
    return caps.availableModes[0] ?? "prompt";
}

export function musicModeDisabledReason(
    mode: CanvasMusicMode,
    input: { audioCount: number; imageCount: number; videoCount: number },
): string | undefined {
    if (input.audioCount > 0 && mode !== "remix") {
        return l("已连入参考音频，断开后可切换模式", "Disconnect reference audio to switch modes");
    }
    if ((input.imageCount > 0 || input.videoCount > 0) && mode !== "soundtrack") {
        return l("已连入画面素材，断开后可切换模式", "Disconnect visual media to switch modes");
    }
    return undefined;
}

export function resolveMusicModeMeta(
    mode: CanvasMusicMode,
    caps: MusicModeCapabilities,
    activeRefKind?: "audio" | "image" | "video" | "",
): MusicModeMeta {
    const resolvedRefKind =
        activeRefKind !== undefined
            ? activeRefKind
            : mode === "remix"
              ? "audio"
              : mode === "soundtrack"
                ? "image"
                : "";
    const lyricsRequired = isMediaControlRequired(caps.lyricsControl, {
        reference_kind: resolvedRefKind,
        is_instrumental: mode === "instrumental",
    });
    switch (mode) {
        case "remix":
            return {
                mode,
                label: musicModeLabel(mode),
                promptLabel: l("风格与人声（必填）", "Style & vocals (required)"),
                promptPlaceholder: l("描述曲风、情绪与人声（如：华语流行抒情，温暖男声，木吉他伴奏）", "Describe genre, mood, and vocals (e.g. warm male pop ballad, acoustic guitar)"),
                promptRequired: true,
                lyricsVisible: caps.supportsLyrics,
                lyricsLabel: lyricsRequired ? l("新歌词（必填）", "New lyrics (required)") : l("新歌词", "New lyrics"),
                lyricsRequired,
                lyricsPlaceholder: l("填入要重唱的完整新歌词（支持 [Verse] / [Chorus] 段落标记）", "Enter full new lyrics to re-sing ([Verse] / [Chorus] tags supported)"),
                helperNote: l(
                    "参考原曲风格重新编曲重唱（短旋律会扩编为整首，建议写足主/副歌并试听）；末尾约 3.9s 静音后带「当前内容由 AI 生成」播报（剪辑可裁尾约 5.7s）",
                    "Re-arranges and re-sings in the reference track's style (short melodies expand to a full song — write full verse/chorus and preview). Ends with ~3.9s silence plus an AI-generated voice tag (trim ~5.7s in editing).",
                ),
                submitLabel: l("开始改词", "Start remix"),
                showGender: false,
                showDuration: false,
                showStyles: false,
                showAudioWindow: false,
                requiresRefKind: "audio",
            };
        case "soundtrack":
            return {
                mode,
                label: musicModeLabel(mode),
                promptLabel: l("配乐描述（选填）", "Score description (optional)"),
                promptPlaceholder: l("描述画面配乐的情绪、乐器与节奏（可留空由画面自动生成）", "Describe mood, instruments, and tempo (optional — auto-scored from visuals)"),
                promptRequired: false,
                lyricsVisible: false,
                lyricsLabel: l("歌词", "Lyrics"),
                lyricsRequired: false,
                lyricsPlaceholder: "",
                submitLabel: l("生成配乐", "Generate score"),
                showGender: false,
                showDuration: false,
                showStyles: false,
                showAudioWindow: caps.supportsAudioWindow,
                requiresRefKind: "visual",
            };
        case "instrumental":
            return {
                mode,
                label: musicModeLabel(mode),
                promptLabel: l("曲风与配器（必填）", "Style & instrumentation (required)"),
                promptPlaceholder: l("描述曲风、乐器、节奏与场景氛围（如：温暖 Lo-Fi 钢琴，雨夜书房）", "Describe genre, instruments, tempo, and mood (e.g. warm lo-fi piano, rainy study)"),
                promptRequired: true,
                lyricsVisible: false,
                lyricsLabel: l("歌词", "Lyrics"),
                lyricsRequired: false,
                lyricsPlaceholder: "",
                submitLabel: l("生成纯音乐", "Generate instrumental"),
                showGender: false,
                showDuration: caps.supportsDuration,
                showStyles: false,
                showAudioWindow: false,
            };
        case "lyrics":
            return {
                mode,
                label: musicModeLabel(mode),
                promptLabel: l("风格与人声（选填）", "Style & vocals (optional)"),
                promptPlaceholder: l("描述曲风、情绪、乐器与人声（如：治愈系城市流行，木吉他）", "Describe genre, mood, instruments, and vocals (e.g. mellow city pop, acoustic guitar)"),
                promptRequired: false,
                lyricsVisible: caps.supportsLyrics,
                lyricsLabel: lyricsRequired ? l("歌词（必填）", "Lyrics (required)") : l("歌词", "Lyrics"),
                lyricsRequired,
                lyricsPlaceholder: l("填入完整歌词（支持 [Intro] / [Verse] / [Chorus] 段落标记）", "Enter full lyrics ([Intro] / [Verse] / [Chorus] tags supported)"),
                submitLabel: l("生成歌曲", "Generate song"),
                showGender: caps.supportsGender,
                showDuration: caps.supportsDuration,
                showStyles: false,
                showAudioWindow: false,
            };
        default:
            return {
                mode: "prompt",
                label: musicModeLabel("prompt"),
                promptLabel: l("音乐描述（必填）", "Music prompt (required)"),
                promptPlaceholder: l("描述曲风、主题与情绪，AI 自动作词作曲", "Describe genre, theme, and mood; AI writes lyrics and music"),
                promptRequired: true,
                lyricsVisible: false,
                lyricsLabel: l("歌词", "Lyrics"),
                lyricsRequired: false,
                lyricsPlaceholder: "",
                submitLabel: l("生成", "Generate"),
                showGender: false,
                showDuration: caps.supportsDuration,
                showStyles: caps.supportsStyles,
                showAudioWindow: false,
            };
    }
}

export function connectedTextNodesForNode(
    targetNodeId: string,
    nodes: ReadonlyArray<CanvasNodeData>,
    connections?: ReadonlyArray<CanvasConnection>,
): CanvasNodeData[] {
    if (!connections) {
        return nodes.filter((item) => item.id !== targetNodeId && item.type === CanvasNodeType.Text);
    }
    const connectedIds = new Set(
        connections
            .filter((edge) => edge.toNodeId === targetNodeId && edge.fromNodeId !== targetNodeId)
            .map((edge) => edge.fromNodeId),
    );
    return nodes.filter((item) => item.type === CanvasNodeType.Text && connectedIds.has(item.id));
}

export function musicTextNodeContent(node?: CanvasNodeData): string {
    if (!node || node.type !== CanvasNodeType.Text) return "";
    for (const candidate of [node.metadata?.content, node.metadata?.composerContent, node.metadata?.prompt]) {
        const text = typeof candidate === "string" ? candidate.trim() : candidate == null ? "" : String(candidate).trim();
        if (text) return text;
    }
    return "";
}

export function resolveEffectiveMusicLyrics(
    node: CanvasNodeData | undefined,
    referenceNodes: ReadonlyArray<CanvasNodeData>,
    fallbackInlineLyrics = "",
    referenceConnections?: ReadonlyArray<CanvasConnection>,
): {
    text: string;
    inlineText: string;
    boundNodeId?: string;
    boundNode?: CanvasNodeData;
    staleBoundNodeId?: string;
} {
    const rawBoundId = node?.metadata?.audioLyricsNodeId?.trim() || "";
    const candidateNodes = node
        ? connectedTextNodesForNode(node.id, referenceNodes, referenceConnections)
        : referenceNodes.filter((item) => item.type === CanvasNodeType.Text);
    const boundNode = rawBoundId ? candidateNodes.find((item) => item.id === rawBoundId) : undefined;
    const inlineText = String(node?.metadata?.audioLyrics ?? fallbackInlineLyrics ?? "").trim();
    if (boundNode) {
        return {
            text: musicTextNodeContent(boundNode),
            inlineText,
            boundNodeId: boundNode.id,
            boundNode,
        };
    }
    return {
        text: inlineText,
        inlineText,
        ...(rawBoundId ? { staleBoundNodeId: rawBoundId } : {}),
    };
}

export function buildAudioTaskMetadata({
    sourceNode,
    sourceNodeId,
    generationConfig,
    audioOperation,
    referenceCounts,
    snapshotNodes,
    snapshotConnections,
    resolvedCharacterVersions,
    resolvedCharacterVoiceKey,
    taskContext,
    styleMetadata,
    skillMetadata,
    retry,
}: {
    sourceNode?: CanvasNodeData;
    sourceNodeId: string;
    generationConfig: AiConfig;
    audioOperation?: "synthesize" | "generate" | "video_dubbing";
    referenceCounts: { audioCount: number; imageCount: number; videoCount: number };
    snapshotNodes: ReadonlyArray<CanvasNodeData>;
    snapshotConnections?: ReadonlyArray<CanvasConnection>;
    resolvedCharacterVersions?: unknown;
    resolvedCharacterVoiceKey?: string;
    taskContext?: Record<string, unknown>;
    styleMetadata?: Record<string, unknown>;
    skillMetadata?: Record<string, unknown>;
    retry?: boolean;
}): {
    metadata: Record<string, unknown>;
    resolvedLyrics: string;
    musicMode?: CanvasMusicMode;
    boundLyricsNodeId?: string;
} {
    const effectiveAudioChannel = resolveModelChannel(generationConfig, generationConfig.model);
    const effectiveAudioProfile = channelModelProfile(effectiveAudioChannel, modelOptionName(generationConfig.model));
    const declaredAudio = effectiveAudioProfile?.mediaCapabilitiesVersion?.trim()
        ? sanitizeMediaCapabilities(effectiveAudioProfile.mediaCapabilities)?.audio
        : undefined;
    const musicCaps = resolveMusicModeCapabilities(declaredAudio);
    const lyricsState = resolveEffectiveMusicLyrics(
        sourceNode,
        snapshotNodes,
        generationConfig.audioLyrics || "",
        snapshotConnections,
    );
    const resolvedLyrics = lyricsState.text;
    const activeRefKind: "audio" | "image" | "video" | "" =
        referenceCounts.audioCount > 0
            ? "audio"
            : referenceCounts.videoCount > 0
              ? "video"
              : referenceCounts.imageCount > 0
                ? "image"
                : "";
    const durationNum = generationConfig.audioDuration?.trim() ? Number(generationConfig.audioDuration) : NaN;
    const startNum = generationConfig.audioStart?.trim() ? Number(generationConfig.audioStart) : NaN;
    const endNum = generationConfig.audioEnd?.trim() ? Number(generationConfig.audioEnd) : NaN;
    const stylesList = generationConfig.audioStyles?.trim()
        ? generationConfig.audioStyles.split(",").map((s) => s.trim()).filter(Boolean)
        : [];

    const musicFields: Record<string, unknown> = {};
    let musicMode: CanvasMusicMode | undefined;
    if (musicCaps) {
        musicMode = resolveEffectiveMusicMode({
            caps: musicCaps,
            explicitMode: sourceNode?.metadata?.audioMusicMode,
            isInstrumental: generationConfig.audioIsInstrumental === "true",
            hasLyrics: Boolean(resolvedLyrics),
            audioCount: referenceCounts.audioCount,
            imageCount: referenceCounts.imageCount,
            videoCount: referenceCounts.videoCount,
        });
        const meta = resolveMusicModeMeta(musicMode, musicCaps, activeRefKind);
        musicFields.audioMusicMode = musicMode;
        if (musicMode === "instrumental") {
            musicFields.audioIsInstrumental = true;
        } else if (meta.lyricsVisible && resolvedLyrics) {
            musicFields.audioLyrics = resolvedLyrics;
        }
        if (meta.showGender && generationConfig.audioGender?.trim()) {
            musicFields.audioGender = generationConfig.audioGender.trim();
        }
        if (meta.showDuration && Number.isFinite(durationNum)) {
            musicFields.audioDuration = durationNum;
        }
        if (meta.showStyles && stylesList.length) {
            musicFields.audioStyles = stylesList;
        }
        if (meta.showAudioWindow) {
            if (Number.isFinite(startNum)) musicFields.audioStart = startNum;
            if (Number.isFinite(endNum)) musicFields.audioEnd = endNum;
        }
    } else {
        if (generationConfig.audioIsInstrumental === "true") {
            musicFields.audioIsInstrumental = true;
        } else {
            if (resolvedLyrics) musicFields.audioLyrics = resolvedLyrics;
            if (generationConfig.audioGender?.trim()) musicFields.audioGender = generationConfig.audioGender.trim();
            if (stylesList.length) musicFields.audioStyles = stylesList;
        }
        if (Number.isFinite(durationNum)) musicFields.audioDuration = durationNum;
        if (Number.isFinite(startNum)) musicFields.audioStart = startNum;
        if (Number.isFinite(endNum)) musicFields.audioEnd = endNum;
    }

    const baseMetadata: Record<string, unknown> = {
        ...(retry ? { retry: true } : {}),
        sourceNodeId,
        ...taskContext,
        ...(audioOperation ? { audioOperation } : {}),
        ...(generationConfig.audioSampleRate ? { audioSampleRate: generationConfig.audioSampleRate } : {}),
        ...musicFields,
        resolvedCharacterVersions,
        resolvedCharacterVoiceKey,
        ...(styleMetadata ? (retry ? styleMetadata : styleMetadata.boundEntityVersions ? { boundEntityVersions: styleMetadata.boundEntityVersions } : {}) : {}),
        ...skillMetadata,
    };
    return {
        metadata: baseMetadata,
        resolvedLyrics,
        musicMode,
        boundLyricsNodeId: lyricsState.boundNodeId,
    };
}
