import { getActiveLocale } from "@/i18n/store";
import type { AppLocale } from "@/i18n/types";
import type { CategoryCopy, GenerationErrorCategory } from "./generation-error-classifiers";

const DURATION_AT_MOST = /\bduration\s+(?:must|should)\s+be\s+at\s+most\s+(\d{1,6}(?:\.\d{1,6})?)\s*s\s*,\s*got\s+(\d{1,6}(?:\.\d{1,6})?)\s*s\b/i;
const DURATION_AT_LEAST = /\bduration\s+(?:must|should)\s+be\s+at\s+least\s+(\d{1,6}(?:\.\d{1,6})?)\s*s\s*,\s*got\s+(\d{1,6}(?:\.\d{1,6})?)\s*s\b/i;
const IMAGE_RES_AT_LEAST = /\bimage\s+resolution\s+(?:must|should)\s+be\s+at\s+least\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\s*,\s*got\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\b/i;
const IMAGE_RES_AT_MOST = /\bimage\s+resolution\s+(?:must|should)\s+be\s+at\s+most\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\s*,\s*got\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\b/i;
const PIXEL_AT_MOST = /expected\s+the\s+pixel\s+to\s+be\s+at\s+most\s+(\d{1,12})\s*px\s*,\s*but\s+received\s+a\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\s*px\s+image/i;
const PIXEL_AT_LEAST = /expected\s+the\s+pixel\s+to\s+be\s+at\s+least\s+(\d{1,12})\s*px\s*,\s*but\s+received\s+a\s+(\d{1,6})\s*[x×]\s*(\d{1,6})\s*px\s+image/i;
const INPUT_IMAGE_SIZE = /size\s+of\s+the\s+input\s+image\s*\(([0-9]{1,6}(?:\.[0-9]{1,3})?\s*(?:[KMGT]i?B|B|bytes?))\)\s+exceeds\s+the\s+limit\s*\(([0-9]{1,6}(?:\.[0-9]{1,3})?\s*(?:[KMGT]i?B|B|bytes?))\)/i;

function compactSeconds(raw: string): string {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 86400) return raw;
    const rounded = Math.round(n);
    if (Math.abs(n - rounded) < 0.005) return String(rounded);
    const fixed = n < 1 ? n.toFixed(2) : n.toFixed(1);
    return fixed.replace(/\.?0+$/, "");
}

export type ProviderConstraintMatch = CategoryCopy & {
    category: GenerationErrorCategory;
};

export function matchUpstreamProviderConstraint(message: string, locale: AppLocale = getActiveLocale()): ProviderConstraintMatch | undefined {
    const trimmed = message.trim();
    if (!trimmed) return undefined;
    const isEn = locale === "en";

    const durMax = trimmed.match(DURATION_AT_MOST);
    if (durMax) {
        const limit = compactSeconds(durMax[1]);
        const got = compactSeconds(durMax[2]);
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference asset duration exceeds the limit (currently ~${got}s, max ${limit}s)`
                : `参考素材时长超出上限（当前约 ${got} 秒，上限 ${limit} 秒）`,
            action: isEn
                ? `Please trim the reference audio or video to ${limit}s or shorter and try again`
                : `请将对应参考音频或视频裁剪到 ${limit} 秒以内后重试`,
        };
    }

    const durMin = trimmed.match(DURATION_AT_LEAST);
    if (durMin) {
        const limit = compactSeconds(durMin[1]);
        const got = compactSeconds(durMin[2]);
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference asset duration is too short (currently ~${got}s, min ${limit}s)`
                : `参考素材时长过短（当前约 ${got} 秒，至少需要 ${limit} 秒）`,
            action: isEn
                ? `Please replace or extend the asset to at least ${limit}s and try again`
                : `请更换或延长该素材至 ${limit} 秒以上后重试`,
        };
    }

    const resMin = trimmed.match(IMAGE_RES_AT_LEAST);
    if (resMin) {
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference image resolution is too low (got ${resMin[3]}×${resMin[4]}, min ${resMin[1]}×${resMin[2]})`
                : `参考图片分辨率过低（当前 ${resMin[3]}×${resMin[4]}，最低要求 ${resMin[1]}×${resMin[2]}）`,
            action: isEn ? "Please use a higher-resolution reference image and try again" : "请更换更高清的参考图片后重试",
        };
    }

    const resMax = trimmed.match(IMAGE_RES_AT_MOST);
    if (resMax) {
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference image resolution exceeds the limit (got ${resMax[3]}×${resMax[4]}, max ${resMax[1]}×${resMax[2]})`
                : `参考图片分辨率超出上限（当前 ${resMax[3]}×${resMax[4]}，上限 ${resMax[1]}×${resMax[2]}）`,
            action: isEn ? "Please resize the reference image smaller and try again" : "请缩小参考图片尺寸后重试",
        };
    }

    const pxMax = trimmed.match(PIXEL_AT_MOST);
    if (pxMax) {
        const limitFmt = Number(pxMax[1]).toLocaleString("en-US");
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference image has too many pixels (got ${pxMax[2]}×${pxMax[3]}, max ${limitFmt} total pixels)`
                : `参考图片总像素过高（当前 ${pxMax[2]}×${pxMax[3]}，上限 ${pxMax[1]} 像素）`,
            action: isEn ? "Please reduce the image resolution and try again" : "请缩小图片分辨率后重试",
        };
    }

    const pxMin = trimmed.match(PIXEL_AT_LEAST);
    if (pxMin) {
        const limitFmt = Number(pxMin[1]).toLocaleString("en-US");
        return {
            category: "invalid_params",
            reason: isEn
                ? `Reference image resolution is too low (got ${pxMin[2]}×${pxMin[3]}, min ${limitFmt} total pixels)`
                : `参考图片分辨率过低（当前 ${pxMin[2]}×${pxMin[3]}，最低要求 ${pxMin[1]} 像素）`,
            action: isEn ? "Please use a higher-resolution reference image and try again" : "请更换更高清的参考图片后重试",
        };
    }

    const imgSize = trimmed.match(INPUT_IMAGE_SIZE);
    if (imgSize) {
        return {
            category: "input_too_large",
            reason: isEn
                ? `Reference image file is too large (${imgSize[1].trim()}, max ${imgSize[2].trim()})`
                : `参考图片文件体积过大（当前 ${imgSize[1].trim()}，上限 ${imgSize[2].trim()}）`,
            action: isEn ? "Please compress the image and try again" : "请压缩图片后重试",
        };
    }

    const lower = trimmed.toLowerCase();
    if (lower.includes("transparent background requires a png") && lower.includes("transparent pixel")) {
        return {
            category: "invalid_params",
            reason: isEn ? "Transparent background generation requires a PNG reference with transparent pixels" : "透明背景生成要求 PNG 参考图包含透明区域",
            action: isEn ? "Please use a PNG image with transparent areas (alpha channel) and try again" : "请更换带透明通道的 PNG 图片后重试",
        };
    }
    if (lower.includes("transparent background requires a png")) {
        return {
            category: "invalid_params",
            reason: isEn ? "Transparent background generation only supports PNG reference images" : "透明背景生成仅支持 PNG 格式的参考图",
            action: isEn ? "Please convert the image to PNG and try again" : "请将图片转换为 PNG 格式后重试",
        };
    }
    if (lower.includes("could not be processed for layer decomposition")) {
        return {
            category: "invalid_params",
            reason: isEn ? "This reference image could not be processed for layer decomposition" : "当前参考图内容无法进行图层拆分",
            action: isEn ? "Please try a reference image with a clearer subject" : "请更换主体更清晰的参考图后重试",
        };
    }
    if (lower.includes("voice id not exist") || lower.includes("voice_id not exist")) {
        return {
            category: "invalid_params",
            reason: isEn ? "The selected voice does not exist or is no longer available" : "当前选择的音色不存在或已失效",
            action: isEn ? "Please select another voice and try again" : "请重新选择音色后重试",
        };
    }
    return undefined;
}
