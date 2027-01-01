import { getActiveLocale } from "@/i18n/store";

export const KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES: Readonly<Record<string, string>> = {
    // Chat / Assistant / VL
    "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
    "deepseek-v4-pro": "DeepSeek V4 Pro",
    "glm-5.4": "GLM-5.4",
    "glm-5.3-flash": "GLM-5.3 Flash",
    "kimi-k3.1-pro": "Kimi K3.1 Pro",
    "kimi-k3.2-flash": "Kimi K3.2 Flash",
    "minimax-m4": "MiniMax M4",
    "qwen3.8-omni-flash": "Qwen 3.8 Omni Flash",
    "coze-2-2-turbo": "Coze 2.2 Turbo",
    "coze-2-2-turbo-261215": "Coze 2.2 Turbo",
    "wand-vega-vl-1.0-flash": "WAND Vega VL 1.0 Flash",
    "wand-vega-vl-1.0-lite": "WAND Vega VL 1.0 Lite",
    "wand-vega-vl-1.0-pro": "WAND Vega VL 1.0 Pro",

    // Image
    "dola-seedream-5-5-261028": "Seedream 5.5",
    "dola-seedream-5-0-pro-260628": "Seedream 5.0 Pro",
    "dola-seedream-5-0-flash-260915": "Seedream 5.0 Flash",
    "seedream-5-0-260128": "Seedream 5.0 Lite",
    "seedream-4-5-251128": "Seedream 4.5",
    "seedream-4-0-250828": "Seedream 4.0",
    "gpt-image-2.6": "GPT Image 2.6",
    "gpt-image-2.6-flare": "GPT Image 2.6 Flare",
    "gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
    "gpt-image-2.5": "GPT Image 2.5",
    "gpt-image-2.5-flare": "GPT Image 2.5 Flare",
    "gpt-image-2.5-sunburst": "GPT Image 2.5 Sunburst",
    "nano-banana-3": "Nano Banana 3",
    "midjourney-v8.2": "Midjourney V8.2",
    "hy-image-v3": "混元生图 3.0",
    "kling-image-4.0": "Kling Image 4.0",
    "kling-long-image-4.0": "Kling Long Image 4.0",
    "qwen-image-3.5": "Qwen Image 3.5",

    // Video / 3D / Previs
    "minimax-h3": "MiniMax H3",
    "minimax-h3-beeftv": "MiniMax H3 BeefTV",
    "seedance-2.5": "Seedance 2.5",
    "seedance-2.5-flash": "Seedance 2.5 Flash",
    "dreamina-seedance-2-5-260628": "Seedance 2.5",
    "doubao-seedance-2-5-260628": "Seedance 2.5",
    "seedance-2.0": "Seedance 2.0",
    "dreamina-seedance-2-0-260128": "Seedance 2.0",
    "doubao-seedance-2-0-260128": "Seedance 2.0",
    "seedance-2.0-fast": "Seedance 2.0 Fast",
    "dreamina-seedance-2-0-fast-260128": "Seedance 2.0 Fast",
    "doubao-seedance-2-0-fast-260128": "Seedance 2.0 Fast",
    "seedance-2.0-mini": "Seedance 2.0 Mini",
    "dreamina-seedance-2-0-mini-260615": "Seedance 2.0 Mini",
    "doubao-seedance-2-0-mini-260615": "Seedance 2.0 Mini",
    "wan3.0-video": "Wan 3.0",
    "wan3.0-video-prime": "Wan 3.0 Prime",
    "kling-4.5-preview": "Kling 4.5 Preview",
    "happywan": "HappyWan",
    "happywan-prime": "HappyWan Prime",
    "magi-2": "MAGI-2",
    "pixverse-v7": "PixVerse V7",
    "hy-3d-3.6": "混元 3D 3.6",
    "hy-3d-3.6-flash": "混元 3D 3.6 Flash",
    "doubao-seed3d-3.0": "豆包 Seed3D 3.0",
    "wand-vega-previs-1.0-flash": "WAND-Vega-Previs 1.0 Flash",
    "wand-vega-previs-1.0-lite": "WAND-Vega-Previs 1.0 Lite",
    "wand-vega-previs-1.0-pro": "WAND-Vega-Previs 1.0 Pro",
    "wand-vega-video-1.0-lite": "WAND Vega Video 1.0 Lite",

    // Audio / Speech / ASR
    "seed-audio-1.5": "Seed Audio 1.5",
    "seed-audio-1.5-stem-separation": "Seed Audio 1.5 分轨",
    "seed-audio-1.5-video-dubbing": "Seed Audio 1.5 视频配音",
    "seed-audio-1.5-video-translation": "Seed Audio 1.5 视频译配",
    "seed-audio-1.0": "Seed Audio 1.0",
    "minimax-speech-2.8-hd": "MiniMax Speech 2.8 HD",
    "minimax-speech-2.8-turbo": "MiniMax Speech 2.8 Turbo",
    "minimax-music-v3.0": "MiniMax Music 3.0",
    "minimax-music-v2.6": "MiniMax Music 2.6",
    "mureka-music-v9.5": "Mureka Music V9.5",
    "mureka-music-v8": "Mureka Music V8",
    "qwen3-tts-beeftv": "Qwen3 TTS",
    "hy-asr-3.0-preview": "混元语音识别 3.0",

    // Tools / Enhancement
    "beeftv-web-search": "联网搜索",
    "beeftv-web-fetch": "网页读取",
    "birefnet-beeftv": "BiRefNet 图片抠图",
    "seedvr2-beeftv": "高清图片超分",
    "flashvsr-plus-beeftv": "短视频超分",
    "video-subtitle-erase": "视频去字幕（标准无痕）",
    "video-subtitle-erase-mega": "视频去字幕（大模型精擦）",
    "video-watermark-erase": "视频去水印",
    "video-privacy-protect": "隐私打码",
    "tencent-video-enhance-real": "长视频 · 实拍清晰",
    "tencent-video-enhance-anime": "长视频 · 动漫 / AI 清晰",
    "tencent-video-enhance-seedance2": "AI 生成视频增强",
    "tencent-video-restore": "老片画质修复",
    "video-depth-anything-small-beeftv": "Video Depth Anything Small",
};

const SORTED_MODEL_IDS_FOR_TITLE = Object.keys(KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES)
    .sort((a, b) => b.length - a.length);

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MODEL_ID_CHAR = /[A-Za-z0-9._-]/;

const MODEL_ID_TITLE_PATTERN = new RegExp(
    `(${SORTED_MODEL_IDS_FOR_TITLE.map(escapeRegExp).join("|")})`,
    "gi",
);

const KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES_EN: Readonly<Record<string, string>> = {
    "hy-asr-3.0-preview": "Hunyuan ASR 3.0",
    "hy-image-v3": "Hunyuan Image 3.0",
    "hy-3d-3.6": "Hunyuan 3D 3.6",
    "hy-3d-3.6-flash": "Hunyuan 3D 3.6 Flash",
    "doubao-seed3d-3.0": "Doubao Seed3D 3.0",
    "seed-audio-1.5-stem-separation": "Seed Audio 1.5 Stems",
    "seed-audio-1.5-video-dubbing": "Seed Audio 1.5 Dubbing",
    "seed-audio-1.5-video-translation": "Seed Audio 1.5 Translation",
};

export function knownOfficialModelDisplayName(modelId?: string): string {
    const key = (modelId || "").trim().toLowerCase();
    if (!key) return "";
    if (getActiveLocale() === "en" && KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES_EN[key]) {
        return KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES_EN[key];
    }
    return KNOWN_OFFICIAL_MODEL_DISPLAY_NAMES[key] || "";
}

export function replaceKnownModelIdsInTitle(text: string): string {
    if (!text) return text;
    return text.replace(MODEL_ID_TITLE_PATTERN, (match, _group, offset: number, source: string) => {
        const prev = offset > 0 ? source[offset - 1] : "";
        const next = source[offset + match.length] || "";
        if ((prev && MODEL_ID_CHAR.test(prev)) || (next && MODEL_ID_CHAR.test(next))) {
            return match;
        }
        return knownOfficialModelDisplayName(match) || match;
    });
}
